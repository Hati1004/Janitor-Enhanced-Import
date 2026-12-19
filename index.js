console.log("[JanitorAI-Enhanced-Importer] 🚀 로드 완료!");

// ⚠️ 예전에는 이 확장 패널 안에서 URL을 직접 입력해 캐릭터를 가져오는 기능이
// 있었지만, JanitorAI 쪽에서 해당 방식이 더 이상 동작하지 않습니다.
// 이제 캐릭터/로어북 가져오기는 janitor-bridge_user.js (Tampermonkey 스크립트)를
// 통해서만 지원합니다.
// 이 패널에는 "가져올 때 무엇을 넣고 뺄지" 고르는 체크박스가 있습니다.
// 체크 상태는 서버 플러그인(janitor)이 저장하고, 가져올 때마다 읽어서 적용합니다.

const JAI_SETTINGS_URL = '/api/plugins/janitor/settings';

// 채팅 저장 가드(chat-guard.js): 빈 새 채팅의 'Chat integrity check failed' 자동 복구 + 저장 진단 로그.
// 별도 파일이라 불러오지 못해도 이 확장의 나머지 기능에는 영향이 없다.
let jaiGuard = null;
import('./chat-guard.js')
    .then((m) => { jaiGuard = m; m.installChatGuard(); })
    .catch((e) => console.warn('[JanitorAI-Enhanced-Importer] chat-guard.js 로드 실패:', e));

// 체크박스 목록: [설정 키, 화면에 보이는 글자]
const JAI_OPTIONS = [
    ['onlySheet', '캐릭터 시트와 그리팅만 가져오기'],
    ['precreateChat', '가져올 때 첫 채팅 파일 미리 만들기 (선택 · 오류 예방용)'],
    ['verboseLog', '서버 로그 자세히 보기 (문제 확인용 · 평소엔 꺼 두세요)'],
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
            <div style="margin-top:12px; padding-top:10px; border-top:1px solid var(--SmartThemeBorderColor, rgba(255,255,255,0.1));">
                <label class="checkbox_label" style="margin:6px 0;" title="'Chat integrity check failed' 덮어쓰기 창이 뜨는 문제를 자동으로 처리합니다. (1) 디스크와 내 값이 같은데 서버가 거부한 경우: 같은 저장을 다시 시도합니다 (대화가 쌓인 채팅도 안전). (2) 값이 달라서 거부됐고 디스크가 인사말뿐인 새 채팅인 경우: 디스크 값에 맞춰 저장합니다. (3) 값이 다르고 실제 대화가 있는 채팅: 건드리지 않고 ST의 원래 경고를 그대로 보여줍니다. 오류가 없으면 아무 일도 하지 않습니다.">
                    <input type="checkbox" id="jai_guard_heal" />
                    <span>채팅 저장 오류 자동 처리 (오류가 날 때만 동작 · 대화는 지우지 않음)</span>
                </label>
                <div style="font-size:0.78em; opacity:0.75; margin:2px 0 6px 24px;">'Chat integrity check failed' 덮어쓰기 창이 뜨는 환경(주로 Windows)에서 켜 두세요. 오류가 없다면 켜 둬도 무해합니다.</div>
                <div class="menu_button menu_button_icon" id="jai_guard_copy" style="margin-top:6px;">저장 진단 로그 복사</div>
                <div id="jai_guard_status" style="font-size:0.8em; margin-top:6px;"></div>
            </div>
        </div>
    </div>`);

    for (const [key] of JAI_OPTIONS) {
        document.getElementById('jai_opt_' + key)?.addEventListener('change', (ev) => jaiSaveSetting(key, ev.target.checked));
    }
    jaiLoadSettings();

    // 채팅 저장 가드 설정 (브라우저에만 저장되는 값)
    const guardStatus = (msg, bad) => {
        const el = document.getElementById('jai_guard_status');
        if (el) { el.textContent = msg; el.style.color = bad ? '#e57373' : ''; }
    };
    const heal = document.getElementById('jai_guard_heal');
    if (heal) {
        heal.checked = jaiGuard ? jaiGuard.isHealEnabled() : true;
        heal.addEventListener('change', (ev) => {
            if (!jaiGuard) return guardStatus('chat-guard.js 가 로드되지 않았습니다. 확장 파일을 모두 교체했는지 확인하세요.', true);
            jaiGuard.setHealEnabled(ev.target.checked);
            guardStatus('저장됨 ✓');
        });
    }
    document.getElementById('jai_guard_copy')?.addEventListener('click', async () => {
        if (!jaiGuard) return guardStatus('chat-guard.js 가 로드되지 않았습니다.', true);
        const text = jaiGuard.formatLog();
        try {
            await navigator.clipboard.writeText(text);
            guardStatus(`복사됨 ✓ (최근 ${jaiGuard.getLog().length}건)`);
        } catch (e) {
            window.prompt('복사해서 붙여넣어 주세요:', text);
        }
    });
}

export async function onEnable() { initUI(); }
export function onDisable() { document.getElementById('jai_panel_container')?.remove(); }
setTimeout(() => { if (!document.getElementById('jai_panel_container')) initUI(); }, 1500);
