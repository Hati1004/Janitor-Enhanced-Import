console.log("[JanitorAI-Enhanced-Importer] 🚀 로드 완료!");

// ⚠️ 예전에는 이 확장 패널 안에서 URL을 직접 입력해 캐릭터를 가져오는 기능이
// 있었지만, JanitorAI 쪽에서 해당 방식이 더 이상 동작하지 않습니다.
// 이제 캐릭터/로어북 가져오기는 janitor-bridge_user.js (Tampermonkey 스크립트)를
// 통해서만 지원합니다.
// 이 패널에는 "가져올 때 무엇을 넣고 뺄지" 고르는 체크박스가 있습니다.
// 체크 상태는 서버 플러그인(janitor)이 저장하고, 가져올 때마다 읽어서 적용합니다.

const JAI_SETTINGS_URL = '/api/plugins/janitor/settings';

// 체크박스 목록: [설정 키, 화면에 보이는 글자]
const JAI_OPTIONS = [
    ['onlySheet', '캐릭터 시트와 그리팅만 가져오기'],
];

async function jaiHeaders() {
    try {
        const h = window.SillyTavern?.getContext?.().getRequestHeaders?.();
        if (h) return h;
    } catch (e) { /* 아래 방법으로 */ }
    try {
        const r = await fetch('/csrf-token');
        const j = await r.json();
        return { 'Content-Type': 'application/json', 'X-CSRF-Token': j.token };
    } catch (e) {
        return { 'Content-Type': 'application/json' };
    }
}

function jaiStatus(msg, isError) {
    const el = document.getElementById('jai_opt_status');
    if (!el) return;
    el.textContent = msg;
    el.style.color = isError ? '#e57373' : '';
}

async function jaiLoadSettings() {
    try {
        const res = await fetch(JAI_SETTINGS_URL, { headers: await jaiHeaders() });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const { settings } = await res.json();
        for (const [key] of JAI_OPTIONS) {
            const box = document.getElementById('jai_opt_' + key);
            if (box) { box.checked = !!settings[key]; box.disabled = false; }
        }
        jaiStatus('');
    } catch (e) {
        jaiStatus('서버 플러그인(janitor)에 연결하지 못했습니다. 플러그인을 최신으로 설치하고 ST를 재시작했는지 확인하세요. (' + e.message + ')', true);
    }
}

async function jaiSaveSetting(key, value) {
    try {
        const res = await fetch(JAI_SETTINGS_URL, {
            method: 'POST',
            headers: await jaiHeaders(),
            body: JSON.stringify({ [key]: value }),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        jaiStatus('저장됨 ✓');
    } catch (e) {
        jaiStatus('저장 실패: ' + e.message, true);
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
};

function initUI() {
    if (document.getElementById('jai_panel_container')) return;
    const container = document.getElementById('extensions_settings');
    if (!container) { setTimeout(initUI, 500); return; }

    const optionsHtml = JAI_OPTIONS.map(([key, label]) => `
        <label class="checkbox_label" style="margin:6px 0;">
            <input type="checkbox" id="jai_opt_${key}" disabled />
            <span>${label}</span>
        </label>`).join('');

    container.insertAdjacentHTML('afterbegin', `
    <div class="inline-drawer" id="jai_panel_container">
        <div class="inline-drawer-toggle inline-drawer-header" onclick="window.toggleJaiDrawer();" style="cursor:pointer;">
            <b>🎭 JanitorAI → ST 자동 추출기</b>
            <div id="jai_toggle_icon" class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content" id="jai_content_wrap" style="display:none; padding:10px;">
            <p style="font-size:0.85em; opacity:0.85; margin:0 0 10px;">
                이 확장은 <b>Tampermonkey 브릿지 스크립트</b>와 함께 사용해야 합니다.
            </p>
            <div class="jai_notice">
                1. <a href="https://www.tampermonkey.net/" target="_blank" rel="noopener">Tampermonkey</a> 브라우저 확장을 설치하세요.<br>
                2. 이 저장소의 <code>janitor-bridge_user.js</code> 스크립트를 Tampermonkey에 등록하세요.<br>
                3. <a href="https://janitorai.com/" target="_blank" rel="noopener">janitorai.com</a>의 캐릭터 페이지 / Scripts(로어북) 페이지에서
                뜨는 <b>"📤 ST로 보내기"</b> 버튼을 사용하세요.
            </div>
            <div style="margin-top:12px;">
                ${optionsHtml}
                <div id="jai_opt_status" style="font-size:0.8em; margin-top:6px;"></div>
            </div>
        </div>
    </div>`);

    for (const [key] of JAI_OPTIONS) {
        document.getElementById('jai_opt_' + key)?.addEventListener('change', (ev) => jaiSaveSetting(key, ev.target.checked));
    }
    jaiLoadSettings();
}

export async function onEnable() { initUI(); }
export function onDisable() { document.getElementById('jai_panel_container')?.remove(); }
setTimeout(() => { if (!document.getElementById('jai_panel_container')) initUI(); }, 1500);
