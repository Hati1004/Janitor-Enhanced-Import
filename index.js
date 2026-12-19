console.log("[JanitorAI-Enhanced-Importer] 🚀 로드 완료!");

// JanitorAI 쪽에서 URL 직접 입력 방식이 막혀서, 가져오기 자체는 janitor-bridge_user.js
// (Tampermonkey) + 서버 플러그인(janitor.js)이 처리합니다.
// 이 패널은 "무엇을 가져올지" 고르는 체크박스를 제공합니다. 설정은 서버 플러그인에 저장되고
// 캐릭터를 가져올 때마다 적용됩니다.

const API = '/api/plugins/janitor/settings';

// 체크박스 정의: [키, 라벨, 설명]
const FIELD_ROWS = [
    ['description',               '캐릭터 시트',        'ST 설명(Description)칸 — 캐릭터 본문'],
    ['first_mes',                 '첫 인사말',          'First message'],
    ['alternate_greetings',       '대체 인사말',        'Alternate greetings (스와이프)'],
    ['scenario',                  '시나리오',           'Scenario'],
    ['mes_example',               '예시 대화',          'Example messages'],
    ['personality',               '성격 요약',          'Personality summary (재니터의 공개 소개글이 들어가는 칸)'],
    ['creator_notes',             '제작자 메모',        "Creator's notes (원작자 표기 포함)"],
    ['tags',                      '태그',               'Tags'],
    ['system_prompt',             '시스템 프롬프트',    'System prompt'],
    ['post_history_instructions', '후처리 지침',        'Post-history instructions'],
];
const SIMPLE_ON  = ['description', 'first_mes', 'alternate_greetings'];

let current = null;
let saveTimer = null;

async function stHeaders() {
    try {
        const mod = await import('../../../../script.js');
        if (typeof mod.getRequestHeaders === 'function') return mod.getRequestHeaders();
    } catch (e) { /* 아래 폴백 */ }
    const t = await (await fetch('/csrf-token')).json();
    return { 'Content-Type': 'application/json', 'X-CSRF-Token': t.token };
}

async function loadSettings() {
    const res = await fetch(API, { headers: await stHeaders() });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    return j.settings;
}

function setStatus(text, bad) {
    const el = document.getElementById('jai_status');
    if (!el) return;
    el.textContent = text;
    el.style.color = bad ? 'var(--warning, #e5a000)' : '';
}

function readUi() {
    const fields = {};
    for (const [k] of FIELD_ROWS) fields[k] = !!document.getElementById(`jai_f_${k}`)?.checked;
    return {
        fields,
        replacePronouns: !!document.getElementById('jai_pronouns')?.checked,
        linkLorebook:    !!document.getElementById('jai_linklore')?.checked,
    };
}

function writeUi(s) {
    for (const [k] of FIELD_ROWS) { const el = document.getElementById(`jai_f_${k}`); if (el) el.checked = !!s.fields[k]; }
    const p = document.getElementById('jai_pronouns'); if (p) p.checked = !!s.replacePronouns;
    const l = document.getElementById('jai_linklore'); if (l) l.checked = !!s.linkLorebook;
}

async function save() {
    try {
        const res = await fetch(API, { method: 'POST', headers: await stHeaders(), body: JSON.stringify({ settings: readUi() }) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        current = (await res.json()).settings;
        setStatus('✓ 저장됨');
    } catch (e) {
        setStatus(`저장 실패: ${e.message} (서버 플러그인 janitor.js 를 새 버전으로 교체했는지 확인)`, true);
    }
}
function saveSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(save, 250); }

async function refresh() {
    try {
        current = await loadSettings();
        writeUi(current);
        setStatus('✓ 서버 플러그인 연결됨');
    } catch (e) {
        setStatus(`서버 플러그인에 연결하지 못했습니다 (${e.message}). plugins/janitor.js 를 새 버전으로 교체하고 ST를 재시작하세요.`, true);
    }
}

window.toggleJaiDrawer = function() {
    if (window.event) window.event.stopPropagation();
    const c = document.getElementById('jai_content_wrap');
    const i = document.getElementById('jai_toggle_icon');
    if (!c || !i) return;
    const h = c.style.display === 'none';
    c.style.display = h ? 'block' : 'none';
    i.className = h ? 'inline-drawer-icon fa-solid fa-circle-chevron-up up'
                    : 'inline-drawer-icon fa-solid fa-circle-chevron-down down';
    if (h) refresh();
};

function rowHtml(id, label, desc) {
    return `<label class="checkbox_label jai_row" for="${id}" title="${desc}">
        <input type="checkbox" id="${id}" />
        <span>${label}</span><small class="jai_desc">${desc}</small>
    </label>`;
}

function initUI() {
    if (document.getElementById('jai_panel_container')) return;
    const container = document.getElementById('extensions_settings');
    if (!container) { setTimeout(initUI, 500); return; }

    container.insertAdjacentHTML('afterbegin', `
    <div class="inline-drawer" id="jai_panel_container">
        <div class="inline-drawer-toggle inline-drawer-header" onclick="window.toggleJaiDrawer();" style="cursor:pointer;">
            <b>🎭 JanitorAI → ST 가져오기 설정</b>
            <div id="jai_toggle_icon" class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content" id="jai_content_wrap" style="display:none; padding:10px;">
            <div class="jai_notice" style="margin-bottom:10px;">
                체크한 항목만 ST 캐릭터 카드에 들어갑니다. 가져오기 버튼은 janitorai.com 의
                <b>"📤 ST로 보내기"</b>(Tampermonkey 브릿지 스크립트)를 사용하세요.
            </div>

            <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
                <div class="menu_button menu_button_icon" id="jai_preset_simple">시트 + 그리팅만</div>
                <div class="menu_button menu_button_icon" id="jai_preset_all">전부 가져오기</div>
            </div>

            <div class="jai_group">
                ${FIELD_ROWS.map(([k, label, desc]) => rowHtml(`jai_f_${k}`, label, desc)).join('')}
            </div>

            <hr style="opacity:.2; margin:10px 0;">
            ${rowHtml('jai_pronouns', '대명사 매크로 치환', '{{sub}} {{obj}} → {{user}}, {{poss}} → {{user}}\'s (캐릭터·로어북 전부)')}
            ${rowHtml('jai_linklore', '연결된 로어북 같이 가져오기', '캐릭터에 붙은 스크립트를 읽어 하나의 월드로 합치고 주 로어북으로 연결')}

            <div id="jai_status" style="font-size:0.8em; margin-top:8px; opacity:.9;"></div>
        </div>
    </div>`);

    const wrap = document.getElementById('jai_content_wrap');
    wrap.addEventListener('change', (e) => { if (e.target && e.target.matches('input[type=checkbox]')) saveSoon(); });
    document.getElementById('jai_preset_simple').addEventListener('click', () => {
        for (const [k] of FIELD_ROWS) document.getElementById(`jai_f_${k}`).checked = SIMPLE_ON.includes(k);
        saveSoon();
    });
    document.getElementById('jai_preset_all').addEventListener('click', () => {
        for (const [k] of FIELD_ROWS) document.getElementById(`jai_f_${k}`).checked = true;
        saveSoon();
    });
}

export async function onEnable() { initUI(); }
export function onDisable() { document.getElementById('jai_panel_container')?.remove(); }
setTimeout(() => { if (!document.getElementById('jai_panel_container')) initUI(); }, 1500);
