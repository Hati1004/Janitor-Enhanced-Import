// ==UserScript==
// @name         JanitorAI → SillyTavern Bridge
// @namespace    jai-st-bridge
// @version      2.3.2
// @description  janitorai.com 캐릭터/로어북 페이지에서 데이터를 same-origin으로 가져와 로컬 SillyTavern 플러그인으로 바로 전송합니다. (토큰 자동 감지)
// @match        https://janitorai.com/*
// @match        https://jani.com/*
// @match        https://*.jani.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      127.0.0.1
// @connect      localhost
// ==/UserScript==

(function () {
    'use strict';

    const ST_ENDPOINT_KEY = 'jai_bridge_st_endpoint';
    const TOKEN_KEY        = 'jai_bridge_token';

    // @grant 를 쓰면 스크립트가 샌드박스에서 돌아서, 페이지 쪽 객체(monaco, 에디터 인스턴스)가
    // 안 보인다. 페이지 원본 window 가 필요할 때는 이걸 쓴다.
    const PAGE = (typeof unsafeWindow !== 'undefined' && (unsafeWindow.wrappedJSObject || unsafeWindow)) || window;

    function getUuid() {
        const m = location.pathname.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        return m ? m[0] : null;
    }

    function getStEndpoint() { return GM_getValue(ST_ENDPOINT_KEY, 'http://127.0.0.1:8000'); }
    function getToken()      { return GM_getValue(TOKEN_KEY, ''); }

    // ── 토큰 자동 감지 ────────────────────────────────────────────
    // 폰에는 개발자도구(F12)가 없으므로, 사이트가 스스로 API를 호출할 때 붙이는
    // "Authorization: Bearer ..." 헤더를 페이지 안에서 엿봐서 저장한다.
    // (JanitorAI에 로그인한 상태로 아무 페이지나 열어두면 자동으로 채워진다)
    function injectTokenSniffer() {
        const code = '(' + function () {
            const post = (auth, url) => {
                try {
                    const m = /^Bearer\s+(.+)$/i.exec(String(auth || '').trim());
                    if (m) window.postMessage({ __jaiEiToken: m[1], __url: String(url || '') }, '*');
                } catch (e) { /* 무시 */ }
            };
            // 로어북/스크립트/클론 관련 응답(또는 로어북처럼 생긴 응답)을 유저스크립트로 넘긴다.
            const fwd = (text, method, url) => {
                try {
                    if (typeof text !== 'string' || text.length < 2 || text.length > 20000000) return;
                    const u = String(url || '');
                    const interesting = /script|lorebook|clone|duplicate|fork|copy/i.test(u);
                    const loreLike = text.indexOf('"content"') !== -1 && /"(?:keys?|keywords)"/.test(text);
                    if (!interesting && !loreLike) return;
                    window.postMessage({ __jaiEiResp: { method: String(method || 'GET'), url: u, text } }, '*');
                } catch (e) { /* 무시 */ }
            };
            const _fetch = window.fetch;
            window.fetch = function (input, init) {
                try {
                    const url = typeof input === 'string' ? input : ((input && input.url) || String(input));
                    const h = (init && init.headers) || (input && typeof input === 'object' && input.headers);
                    let auth = null;
                    if (h) {
                        if (typeof h.get === 'function') auth = h.get('Authorization');
                        else if (Array.isArray(h)) { const p = h.find(x => /^authorization$/i.test(x[0])); auth = p && p[1]; }
                        else { for (const k in h) if (/^authorization$/i.test(k)) auth = h[k]; }
                    }
                    if (auth) post(auth, url);
                } catch (e) { /* 무시 */ }
                const __p = _fetch.apply(this, arguments);
                try {
                    const __u = typeof input === 'string' ? input : ((input && input.url) || String(input));
                    const __m = (init && init.method) || (input && typeof input === 'object' && input.method) || 'GET';
                    __p.then((r) => { try { r.clone().text().then((t) => fwd(t, __m, __u)); } catch (e) { /* 무시 */ } }).catch(() => {});
                } catch (e) { /* 무시 */ }
                return __p;
            };
            const _open = XMLHttpRequest.prototype.open;
            const _set  = XMLHttpRequest.prototype.setRequestHeader;
            XMLHttpRequest.prototype.open = function (m, u) {
                this.__jaiUrl = u; this.__jaiMethod = m;
                try { this.addEventListener('load', function () { try { fwd(this.responseText, this.__jaiMethod, this.__jaiUrl); } catch (e) { /* 무시 */ } }); } catch (e) { /* 무시 */ }
                return _open.apply(this, arguments);
            };
            XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
                if (/^authorization$/i.test(k)) post(v, this.__jaiUrl);
                return _set.apply(this, arguments);
            };
        }.toString() + ')();';
        try {
            const s = document.createElement('script');
            s.textContent = code;
            (document.head || document.documentElement).appendChild(s);
            s.remove();
        } catch (e) {
            console.log('[JAI-Bridge] 토큰 감지기 주입 실패(CSP 가능성):', e.message);
        }
    }
    injectTokenSniffer();

    window.addEventListener('message', (ev) => {
        const d = ev.data;
        if (ev.origin !== location.origin || !d || typeof d.__jaiEiToken !== 'string') return;
        let host = '';
        try { host = new URL(d.__url, location.href).hostname; } catch (e) { /* 무시 */ }
        if (!/(^|\.)(janitorai\.com|jani\.com)$/i.test(host)) return; // 다른 서비스 토큰은 무시
        const t = d.__jaiEiToken.trim();
        if (t && t !== GM_getValue(TOKEN_KEY, '')) {
            GM_setValue(TOKEN_KEY, t);
            console.log('[JAI-Bridge] 🔑 JanitorAI 토큰 자동 감지/갱신됨');
        }
    });

    // 보조 수단: 사이트가 localStorage/sessionStorage에 JWT를 보관하는 경우 후보로 수집.
    // (실제로 쓸 수 있는 토큰인지는 호출해 보고 판단하므로, 후보가 틀려도 무해함)
    function findTokensInStorage() {
        const found = new Set();
        const JWT = /eyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}/g;
        for (const store of [window.localStorage, window.sessionStorage]) {
            try {
                for (let i = 0; i < store.length; i++) {
                    const v = store.getItem(store.key(i));
                    if (v) (v.match(JWT) || []).forEach(t => found.add(t));
                }
            } catch (e) { /* 무시 */ }
        }
        return [...found];
    }

    // 저장된 토큰 → 자동 감지 토큰 → 스토리지 후보 → 수동 입력 순으로 시도
    async function fetchCharacterData(uuid) {
        const stored = getToken();
        const candidates = [];
        if (stored) candidates.push(stored);
        for (const t of findTokensInStorage()) if (!candidates.includes(t)) candidates.push(t);

        let lastStatus = null;
        for (const t of candidates.slice(0, 8)) {
            const res = await fetch(`/hampter/characters/${uuid}`, {
                headers: { 'Authorization': `Bearer ${t}`, 'Accept': 'application/json' }
            });
            if (res.ok) {
                if (t !== stored) GM_setValue(TOKEN_KEY, t);
                return await res.json();
            }
            lastStatus = res.status;
        }

        if (stored) GM_setValue(TOKEN_KEY, ''); // 저장돼 있던 토큰이 죽었으면 비움
        toast('🔑 토큰을 자동으로 못 찾았어요. 로그인 상태인지 확인하고, 새로고침 후 다시 눌러 보세요.', true);
        const entered = prompt('토큰을 자동으로 못 찾았습니다. 직접 입력하려면 Authorization 토큰(Bearer 뒤의 값만)을 붙여넣으세요:');
        if (!entered) throw new Error(lastStatus ? `HTTP ${lastStatus}` : '토큰 없음');
        const t = entered.trim();
        const res = await fetch(`/hampter/characters/${uuid}`, {
            headers: { 'Authorization': `Bearer ${t}`, 'Accept': 'application/json' }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} (입력한 토큰이 올바르지 않을 수 있음)`);
        GM_setValue(TOKEN_KEY, t);
        return await res.json();
    }


    // ── ST CSRF 토큰 가져오기 ─────────────────────────────────────
    // ST 서버는 POST 요청에 X-CSRF-Token 헤더를 요구한다(csurf 미들웨어).
    // 이 스크립트는 janitorai.com이라는 별도 오리진에서 실행되므로
    // ST 페이지처럼 자동으로 토큰이 붙지 않는다. 매 요청 전에 직접 받아와야 함.
    function getCsrfToken(endpoint) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method: 'GET',
                url: `${endpoint}/csrf-token`,
                onload: (resp) => {
                    try {
                        const json = JSON.parse(resp.responseText);
                        if (!json.token) throw new Error('토큰 필드 없음');
                        resolve(json.token);
                    } catch (e) {
                        reject(new Error(`CSRF 토큰 응답 파싱 실패: ${e.message}`));
                    }
                },
                onerror: () => reject(new Error('CSRF 토큰 요청 실패 (서버 연결 확인)'))
            });
        });
    }

    function toast(msg, isError, ms) {
        let el = document.getElementById('jai-bridge-toast');
        if (!el) {
            el = document.createElement('div');
            el.id = 'jai-bridge-toast';
            el.style.cssText = 'position:fixed;bottom:84px;right:8px;z-index:2147483647;padding:8px 10px;' +
                                'border-radius:8px;font:12px/1.4 sans-serif;max-width:min(320px,85vw);white-space:pre-line;color:#fff;' +
                                'box-shadow:0 2px 10px rgba(0,0,0,.35);white-space:pre-wrap;';
            el.onclick = () => { el.style.display = 'none'; };
            document.body.appendChild(el);
        }
        el.style.background = isError ? '#B23A48' : '#2E7D32';
        el.textContent = msg;
        el.style.display = 'block';
        clearTimeout(el._hideTimer);
        el._hideTimer = setTimeout(() => { el.style.display = 'none'; }, ms || (isError ? 12000 : 4000));
    }

    // ── 로어북(Scripts) 엔트리 캡처 ──────────────────────────────────
    // JanitorAI Scripts의 정확한 API 경로를 알 수 없으므로, 페이지가 실제로
    // 호출하는 모든 fetch/XHR 응답을 가로채서 "로어북 엔트리처럼 생긴 JSON"을
    // 휴리스틱으로 감지한다. 엔드포인트 이름이 바뀌어도 깨지지 않는 방식.
    let capturedEntries  = null;
    let capturedBookName = null;

    // 로어북 엔트리 전용 필드(댓글 등 다른 데이터에는 없는 필드들)가
    // 최소 2개 이상 있어야 진짜 엔트리로 인정한다. 'content'만으로는
    // 댓글 API 응답과 구분이 안 되어 예전 버전에서 오작동이 있었음.
    const LOREBOOK_MARKER_FIELDS = [
        'key', 'keys', 'activationMode', 'constant', 'case_sensitive',
        'groupWeight', 'insertion_order', 'keyMatchPriority', 'inclusionGroupRaw',
        'keysecondary', 'selective', 'selectiveLogic', 'excludeRecursion',
        'preventRecursion', 'vectorized', 'addMemo'
    ];

    function looksLikeLorebookEntry(x) {
        if (!x || typeof x !== 'object' || !('content' in x)) return false;
        return LOREBOOK_MARKER_FIELDS.some(f => f in x);
    }

    // 모든 엔트리에 content 가 있고, 그중 하나라도 로어북 전용 필드가 2개 이상이면 인정.
    // (예전엔 모든 엔트리가 마커 2개를 다 가져야 해서, 필드가 일부 빠진 엔트리가
    //  하나만 섞여 있어도 통째로 탈락했다.)
    function looksLikeLorebookEntries(arr) {
        if (!Array.isArray(arr) || arr.length === 0) return false;
        if (!arr.every(x => x && typeof x === 'object' && 'content' in x)) return false;
        return arr.some(x => LOREBOOK_MARKER_FIELDS.filter(f => f in x).length >= 2
            || (['keys', 'key', 'keywords', 'triggers'].some(f => f in x)
                && ['depth', 'priority', 'name', 'comment', 'title', 'enabled', 'active', 'disabled', 'order', 'position'].some(f => f in x)));
    }

    function tryCaptureLorebookBase(obj) {
        if (!obj || typeof obj !== 'object') return;

        // 엔트리 배열 자체가 최상위로 온 경우: 이름 정보가 같이 없으므로
        // 기존에 캡처된 이름이 있으면 그대로 두고 엔트리만 갱신한다.
        if (looksLikeLorebookEntries(obj)) {
            capturedEntries = obj;
            console.log('[JAI-Bridge] 로어북 엔트리 감지:', obj.length, '개');
            return;
        }

        // ⚠️ 이름은 반드시 "엔트리를 실제로 찾아낸 그 소스"에서만 같이 가져온다.
        // 페이지의 다른 API 응답(유저 정보, 사이트 메타데이터 등)에 우연히
        // name/title 필드가 있다는 이유만으로 로어북 이름을 덮어쓰던 것이
        // "janitor"로 저장되던 버그의 원인이었다.
        const sources = [
            { entries: obj.entries,               name: obj.name         ?? obj.title },
            { entries: obj.data?.entries,          name: obj.data?.name   ?? obj.data?.title },
            { entries: obj.script?.entries,        name: obj.script?.name ?? obj.script?.title },
            { entries: obj.data?.script?.entries,  name: obj.data?.script?.name ?? obj.data?.script?.title },
            { entries: obj.code,                   name: obj.name         ?? obj.title },
            { entries: obj.data?.code,              name: obj.data?.name   ?? obj.data?.title },
        ];

        for (const src of sources) {
            const parsed = typeof src.entries === 'string' ? safeJsonParse(src.entries) : src.entries;
            if (looksLikeLorebookEntries(parsed)) {
                capturedEntries = parsed;
                if (typeof src.name === 'string' && src.name.trim()) {
                    capturedBookName = src.name.trim();
                }
                console.log('[JAI-Bridge] 로어북 엔트리 감지:', parsed.length, '개', capturedBookName ? `(이름: ${capturedBookName})` : '(이름 없음)');
                break;
            }
        }
    }

    function safeJsonParse(s) { try { return JSON.parse(s); } catch (e) { return null; } }

    // ── JS 형식 로어북(Scripts 코드) 파서 ────────────────────────────
    // JanitorAI Scripts는 JSON 말고도
    //   const loreEntries = [ { keywords: [...], priority: 30, scenario: "..." }, ... ];
    // 같은 자바스크립트 코드 형태로 로어북을 쓰는 경우가 있다. 주석, 따옴표 없는 키,
    // 작은따옴표/백틱 문자열, 끝 쉼표 때문에 JSON.parse가 안 되므로 직접 파싱한다.
    // eval / new Function 은 사이트 CSP 에 막힐 수 있고 보안상도 좋지 않아 쓰지 않는다.
    let lastParseError = '';
    let lastTextInfo   = '';

    const LORE_HINT_RE = /"content"|keywords|triggers|\bscenario\b|\bkeys?\s*:|buildPrompt|\bconst\s+\w+\s*=\s*[\[`'"]/i;

    function parseJsLiteral(src, start, opts) {
        let i = start;
        const n = src.length;
        const idRe  = /[A-Za-z_$][\w$]*/y;
        const keyRe = /[\w$]+/y;
        const numRe = /[+-]?(?:0[xX][0-9a-fA-F]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/y;

        function fail(msg) { throw new Error(`${msg} (위치 ${i}, 근처: ${JSON.stringify(src.slice(Math.max(0, i - 20), i + 20))})`); }

        function skipWs() {
            for (;;) {
                const c = src[i];
                if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\ufeff' || c === '\u00a0') { i++; continue; }
                if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
                if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e === -1 ? n : e + 2; continue; }
                break;
            }
        }

        function parseString() {
            const q = src[i++];
            let out = '';
            while (i < n) {
                const c = src[i++];
                if (c === q) return out;
                if (c === '\\') {
                    const e = src[i++];
                    switch (e) {
                        case 'n': out += '\n'; break;
                        case 'r': out += '\r'; break;
                        case 't': out += '\t'; break;
                        case 'b': out += '\b'; break;
                        case 'f': out += '\f'; break;
                        case 'v': out += '\v'; break;
                        case '0': out += '\0'; break;
                        case 'x': out += String.fromCharCode(parseInt(src.slice(i, i + 2), 16)); i += 2; break;
                        case 'u':
                            if (src[i] === '{') {
                                const end = src.indexOf('}', i);
                                out += String.fromCodePoint(parseInt(src.slice(i + 1, end), 16));
                                i = end + 1;
                            } else {
                                out += String.fromCharCode(parseInt(src.slice(i, i + 4), 16));
                                i += 4;
                            }
                            break;
                        case '\r': if (src[i] === '\n') i++; break; // 줄 이어쓰기
                        case '\n': break;
                        default: out += e;
                    }
                } else if (q === '`' && c === '$' && src[i] === '{') {
                    if (!(opts && opts.lenientTemplate)) fail('템플릿 문자열의 ${...} 표현식은 지원하지 않습니다');
                    // 느슨한 모드: ${...} 는 계산하지 않고 원문 그대로 남긴다 (중첩 중괄호만 맞춘다)
                    let depth = 0, j = i;
                    for (; j < n; j++) {
                        if (src[j] === '{') depth++;
                        else if (src[j] === '}') { depth--; if (depth === 0) break; }
                    }
                    out += '$' + src.slice(i, j + 1);
                    i = j + 1;
                } else {
                    out += c;
                }
            }
            fail('문자열이 닫히지 않았습니다');
        }

        function parseValue() {
            skipWs();
            const c = src[i];
            if (c === '[') return parseArray();
            if (c === '{') return parseObject();
            if (c === '"' || c === "'" || c === '`') {
                let v = parseString();
                // "abc" + "def" 처럼 문자열을 이어 붙인 경우
                for (;;) {
                    const save = i;
                    skipWs();
                    if (src[i] === '+') {
                        i++; skipWs();
                        if (src[i] === '"' || src[i] === "'" || src[i] === '`') { v += parseString(); continue; }
                    }
                    i = save;
                    break;
                }
                return v;
            }
            if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) {
                numRe.lastIndex = i;
                const m = numRe.exec(src);
                if (!m) fail('숫자를 해석하지 못했습니다');
                i += m[0].length;
                return Number(m[0]);
            }
            idRe.lastIndex = i;
            const m = idRe.exec(src);
            if (!m) fail(`예상치 못한 문자 '${c}'`);
            i += m[0].length;
            switch (m[0]) {
                case 'true': return true;
                case 'false': return false;
                case 'null': case 'undefined': return null;
                case 'Infinity': return Infinity;
                default: fail(`지원하지 않는 식별자 '${m[0]}' (변수/함수 호출은 읽을 수 없습니다)`);
            }
        }

        function parseArray() {
            i++; // [
            const arr = [];
            for (;;) {
                skipWs();
                if (i >= n) fail('배열이 닫히지 않았습니다');
                if (src[i] === ']') { i++; return arr; }
                if (src[i] === ',') { i++; continue; } // 끝 쉼표 / 빈 칸 허용
                arr.push(parseValue());
                skipWs();
                if (src[i] === ',') i++;
                else if (src[i] !== ']') fail("배열에서 ',' 또는 ']' 가 필요합니다");
            }
        }

        function parseObject() {
            i++; // {
            const obj = {};
            for (;;) {
                skipWs();
                if (i >= n) fail('객체가 닫히지 않았습니다');
                if (src[i] === '}') { i++; return obj; }
                if (src[i] === ',') { i++; continue; }
                let key;
                const c = src[i];
                if (c === '"' || c === "'" || c === '`') key = parseString();
                else {
                    keyRe.lastIndex = i;
                    const m = keyRe.exec(src);
                    if (!m) fail(`객체 키를 읽지 못했습니다 ('${c}')`);
                    i += m[0].length;
                    key = m[0];
                }
                skipWs();
                if (src[i] !== ':') fail("키 뒤에 ':' 가 필요합니다");
                i++;
                obj[key] = parseValue();
                skipWs();
                if (src[i] === ',') i++;
                else if (src[i] !== '}') fail("객체에서 ',' 또는 '}' 가 필요합니다");
            }
        }

        const value = parseValue();
        return { value, end: i };
    }

    // JS 형식 엔트리 → ST World Info 형태(JSON 로어북과 같은 모양)로 변환
    const JS_KEY_FIELDS  = ['keywords', 'keys', 'key', 'triggers', 'trigger', 'keyword', 'triggerWords', 'trigger_words', 'triggerwords', 'aliases', 'alias'];
    const JS_BODY_FIELDS = ['content', 'scenario', 'personality', 'description', 'text', 'lore', 'info', 'prompt', 'details', 'detail', 'body', 'summary', 'entry'];

    // 마지막으로 읽은 JS 로어북의 통계 (건너뛴 엔트리를 조용히 버리지 않고 알려 주기 위함)
    let lastParseStats = null;

    // stats: { total, skipped, noKey } 를 채워 준다. (skipped = 본문이 없어서 건너뜀, noKey = 키 필드가 없어 상시 적용으로 넣음)
    function normalizeJsLoreEntries(arr, stats) {
        if (!Array.isArray(arr) || !arr.length) return null;
        if (!arr.every(e => e && typeof e === 'object' && !Array.isArray(e))) return null;
        const hasKeyField = (e) => JS_KEY_FIELDS.some(f => e[f] != null);
        // 키 필드가 하나도 없는 배열은 로어북이 아니라고 본다. (설정값 목록 등을 엔트리로 오인하지 않기 위해)
        if (!arr.some(hasKeyField)) return null;
        const out = [];
        for (const e of arr) {
            if (stats) stats.total++;
            let keys = null;
            for (const f of JS_KEY_FIELDS) { if (e[f] != null) { keys = e[f]; break; } }
            if (typeof keys === 'string') keys = keys.split(',');
            // 예전에는 키 필드가 없는 엔트리를 아무 말 없이 버렸다. 로어북 배열 안의 엔트리라면 상시 적용(키 없음)으로 살린다.
            if (!Array.isArray(keys)) { keys = []; if (stats) stats.noKey++; }
            const body = JS_BODY_FIELDS.map(f => e[f]).filter(v => typeof v === 'string' && v.trim()).join('\n\n');
            if (!body) { if (stats) stats.skipped++; continue; }
            keys = keys.map(k => String(k).trim()).filter(Boolean);

            const prioRaw = [e.priority, e.order, e.insertion_order].find(v => typeof v === 'number');
            const probRaw = [e.probability, e.chance].find(v => typeof v === 'number');
            const probPct = probRaw == null ? 100 : Math.max(0, Math.min(100, Math.round(probRaw <= 1 ? probRaw * 100 : probRaw)));

            out.push({
                uid: out.length,
                key: keys,
                keysecondary: [],
                comment: keys[0] || `Entry ${out.length + 1}`,
                content: body,
                constant: keys.length === 0,
                vectorized: false,
                selective: true,
                selectiveLogic: 0,
                addMemo: true,
                order: prioRaw ?? 100,
                position: 0,
                disable: false,
                ignoreBudget: false,
                excludeRecursion: false,
                preventRecursion: false,
                probability: probPct,
                useProbability: probPct < 100
            });
        }
        return out.length ? out : null;
    }

    function extractEntriesFromJsText(text) {
        const starts = [];
        const declRe = /(?:\b(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=|\bexport\s+default|\bmodule\.exports\s*=)\s*(?=\[)/g;
        let m;
        while ((m = declRe.exec(text)) !== null) starts.push(m.index + m[0].length);
        const first = text.search(/\S/);
        if (first !== -1 && text[first] === '[') starts.push(first);

        // 스크립트 안에 엔트리 배열이 여러 개면(NPC 목록, 장소 목록 …) 예전에는 가장 긴 하나만 쓰고 나머지를 버렸다.
        // 이제 로어북처럼 읽히는 배열을 모두 소스 순서대로 합친다.
        const stats = { arrays: 0, total: 0, skipped: 0, noKey: 0 };
        const found = [];
        const seenStart = new Set();
        for (const st of starts) {
            if (seenStart.has(st)) continue;
            seenStart.add(st);
            try {
                const { value } = parseJsLiteral(text, st);
                const entries = normalizeJsLoreEntries(value, stats);
                if (entries) { found.push({ at: st, entries }); stats.arrays++; }
            } catch (e) {
                lastParseError = e.message;
            }
        }
        if (!found.length) return null;
        found.sort((a, b) => a.at - b.at);
        const merged = [];
        for (const f of found) for (const e of f.entries) merged.push(e);
        merged.forEach((e, i) => { e.uid = i; });
        lastParseStats = { arrays: stats.arrays, total: stats.total, kept: merged.length, skipped: stats.skipped, noKey: stats.noKey };
        console.log(`[JAI-Bridge] JS 형식 로어북 감지: ${merged.length}개 엔트리 (배열 ${stats.arrays}개 합침, 본문 없어 건너뜀 ${stats.skipped}, 키 없음 ${stats.noKey})`);
        return merged;
    }


    // ── 스크립트형 로어북 (function buildPrompt(context) { ... } + 변수들) ──
    //   const janiceKeywords = ["janice", ...];
    //   const janiceEntry = `[Janice Thompson: ...]`;
    // 처럼 NPC마다 "이름Keywords" / "이름Entry" 변수를 따로 두고 함수 안에서 조건부로 붙이는 형태.
    // 코드를 실행하지 않고, 변수 선언만 읽어서 이름(앞부분)이 같은 것끼리 짝지어 엔트리로 만든다.
    function extractEntriesFromScriptText(text) {
        const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?=["'`\[])/g;
        const KEY_NAME_RE   = /^(.*?)(keywords?|keys?|triggers?|words)$/i;
        const ENTRY_NAME_RE = /^(.*?)(entry|entries|lore|info|description|desc|text|content|prompt|scenario|bio|profile)$/i;
        const norm = (x) => x.replace(/_/g, '').toLowerCase();
        const keyVars = [], entryVars = [];
        let m;
        while ((m = declRe.exec(text)) !== null) {
            const km = KEY_NAME_RE.exec(m[1]);
            const em = ENTRY_NAME_RE.exec(m[1]);
            if (!(km && km[1]) && !(em && em[1])) continue;
            let value;
            try { value = parseJsLiteral(text, m.index + m[0].length, { lenientTemplate: true }).value; }
            catch (e) { continue; }
            if (km && km[1] && Array.isArray(value) && value.length && value.every(v => typeof v === 'string')) {
                keyVars.push({ stem: norm(km[1]), keys: value.map(v => v.trim()).filter(Boolean), pos: m.index });
            } else if (em && em[1] && typeof value === 'string' && value.trim().length >= 20) {
                entryVars.push({ stem: norm(em[1]), content: value.trim(), used: false });
            }
        }
        const pairs = [];
        for (const kv of keyVars) {
            const ev = entryVars.find(e => e.stem === kv.stem && !e.used);
            if (!ev) continue;
            ev.used = true;
            pairs.push({ pos: kv.pos, keywords: kv.keys, content: ev.content });
        }
        pairs.sort((a, b) => a.pos - b.pos);
        const entries = normalizeJsLoreEntries(pairs);
        if (!entries) {
            if (keyVars.length || entryVars.length) {
                lastParseError = `스크립트형: 키워드 변수 ${keyVars.length}개, 내용 변수 ${entryVars.length}개를 찾았지만 이름이 같은 짝이 없습니다`;
            }
            return null;
        }
        lastParseError = '';
        console.log(`[JAI-Bridge] 스크립트형 로어북 감지: ${entries.length}개 엔트리 (키워드 변수 ${keyVars.length}, 내용 변수 ${entryVars.length})`);
        return entries;
    }

    // JSON 먼저, 안 되면 JS 형식으로 시도
    function parseLorebookText(text) {
        if (!text) return null;
        const j = extractJsonArrayFromText(text);
        if (looksLikeLorebookEntries(j)) return j;
        return extractEntriesFromJsText(text) || extractEntriesFromScriptText(text);
    }

    const _origFetch = window.fetch;
    window.fetch = async function (...args) {
        const res = await _origFetch.apply(this, args);
        try {
            const __r = args[0];
            const __u = typeof __r === 'string' ? __r : ((__r && __r.url) || '');
            const __m = (args[1] && args[1].method) || (__r && __r.method) || 'GET';
            const clone = res.clone();
            clone.json().then((j) => { noteNetwork(__m, __u, j); tryCaptureLorebook(j); }).catch(() => {});
        } catch (e) { /* 무시 */ }
        return res;
    };

    const _origXhrOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (...args) {
        const __xm = args[0], __xu = args[1];
        this.addEventListener('load', function () {
            try { const j = JSON.parse(this.responseText); noteNetwork(__xm, __xu, j); tryCaptureLorebook(j); } catch (e) { /* 무시 */ }
        });
        return _origXhrOpen.apply(this, args);
    };

    function isScriptPage() { return /\/(?:my[_-]?)?scripts?(?:\/|$)/i.test(location.pathname); }

    // ── 백업: 화면에 렌더링된 코드 블록에서 직접 추출 ──────────────
    // 대괄호 짝을 맞춰 JSON 배열 하나를 잘라내 파싱한다.
    function extractJsonArrayFromText(text) {
        const start = text.indexOf('[');
        if (start === -1) return null;
        let depth = 0, inStr = false, esc = false;
        for (let i = start; i < text.length; i++) {
            const ch = text[i];
            if (inStr) {
                if (esc) esc = false;
                else if (ch === '\\') esc = true;
                else if (ch === '"') inStr = false;
                continue;
            }
            if (ch === '"') { inStr = true; continue; }
            if (ch === '[') depth++;
            else if (ch === ']') {
                depth--;
                if (depth === 0) return safeJsonParse(text.slice(start, i + 1));
            }
        }
        return null;
    }

    function extractEntriesFromDom() {
        const candidates = document.querySelectorAll('pre, code, [class*="code"], [class*="editor"], [class*="Lorebook"], [class*="lorebook"]');
        console.log(`[JAI-Bridge][진단] DOM 스캔 후보 요소 ${candidates.length}개`);
        let best = null;
        let sawHint = 0;
        for (const el of candidates) {
            const cls = (el.className && el.className.toString()) || '';
            if (/gutter|line-?number/i.test(cls)) continue;
            const text = el.textContent;
            if (!text || text.length < 20 || !LORE_HINT_RE.test(text)) continue;
            sawHint++;
            const parsed = parseLorebookText(text);
            console.log(`[JAI-Bridge][진단] 로어북처럼 보이는 요소 발견 (길이 ${text.length}), 파싱 ${parsed ? '성공' : '실패'}, 미리보기: ${text.slice(0, 120)}`);
            if (parsed && (!best || parsed.length > best.length)) best = parsed;
        }
        if (sawHint === 0) console.log('[JAI-Bridge][진단] 로어북처럼 보이는 DOM 요소를 하나도 못 찾음 (가상 스크롤 에디터일 가능성)');
        return best;
    }

    // ── 백업 2: Monaco / CodeMirror 에디터 내부 API로 전체 텍스트 직접 획득 ──
    // 코드 뷰어가 가상 스크롤(보이는 줄만 DOM에 렌더링)이면 DOM 스크래핑으로는
    // 전체를 못 가져온다. 에디터 내부 문서 객체에서 통째로 꺼내는 게 가장 정확하다.
    // (예전 버전은 .cm-editor 에서 찾았는데 CM6 의 인스턴스는 .cm-content 에 붙어 있고,
    //  샌드박스에서는 페이지 쪽 프로퍼티가 안 보여서 항상 실패했다.)
    function getCmDocText(contentEl) {
        // 최신 CM6(@codemirror/view 6.3x~)는 cmView 대신 cmTile 을 쓰고,
        // Firefox 샌드박스에서는 expando 프로퍼티가 wrappedJSObject 쪽에만 보인다.
        const holders = [contentEl, contentEl.wrappedJSObject].filter(Boolean);
        const seen = new Set();
        const findDoc = (o, depth) => {
            if (!o || (typeof o !== 'object' && typeof o !== 'function') || seen.has(o) || depth > 3) return null;
            seen.add(o);
            try {
                const doc = o.state?.doc;
                if (doc && typeof doc.toString === 'function' && typeof doc.lines === 'number') return doc;
                for (const k of ['view', 'editorView', 'root', 'parent', 'docView', 'tile']) {
                    const r = findDoc(o[k], depth + 1);
                    if (r) return r;
                }
            } catch (e) { /* 접근 불가 프로퍼티 무시 */ }
            return null;
        };
        for (const h of holders) {
            for (const key of ['cmView', 'cmTile']) {
                const doc = findDoc(h[key], 0);
                if (doc) return doc.toString();
            }
        }
        return null;
    }

    function extractEntriesFromEditor(opts) {
        const visibleFallback = !opts || opts.visibleFallback !== false;
        // Monaco
        try {
            const monaco = PAGE.monaco;
            if (monaco?.editor) {
                const models = monaco.editor.getModels();
                console.log(`[JAI-Bridge][진단] Monaco 모델 ${models.length}개 발견`);
                for (const m of models) {
                    const parsed = parseLorebookText(m.getValue());
                    if (parsed) return parsed;
                }
            }
        } catch (e) { console.log('[JAI-Bridge][진단] Monaco 추출 실패:', e.message); }

        // CodeMirror 6: .cm-content.cmView.view.state.doc
        try {
            const pageDoc = PAGE.document || document;
            const nodes = pageDoc.querySelectorAll('.cm-content');
            console.log(`[JAI-Bridge][진단] CodeMirror 6 .cm-content ${nodes.length}개 발견`);
            for (const node of nodes) {
                const text = getCmDocText(node);
                if (!text) continue;
                console.log(`[JAI-Bridge][진단] CM6 문서 전체 텍스트 길이: ${text.length}`);
                lastTextInfo = `에디터 문서 ${text.length}자`;
                const parsed = parseLorebookText(text);
                if (parsed) return parsed;
            }
        } catch (e) { console.log('[JAI-Bridge][진단] CodeMirror 6 API 추출 실패:', e.message); }

        // CodeMirror 5
        try {
            const pageDoc = PAGE.document || document;
            for (const node of pageDoc.querySelectorAll('.CodeMirror')) {
                const text = node.CodeMirror?.getValue?.();
                if (!text) continue;
                const parsed = parseLorebookText(text);
                if (parsed) return parsed;
            }
        } catch (e) { console.log('[JAI-Bridge][진단] CodeMirror 5 API 추출 실패:', e.message); }

        // 지금 화면에 렌더링된 .cm-line (줄번호 제외)
        // ⚠️ 가상 스크롤 에디터에서는 화면에 보이는 줄만 읽혀서 일부 엔트리만 파싱될 수 있다. (visibleFallback:false 로 끌 수 있음)
        if (visibleFallback) try {
            const text = collectCmContentText();
            if (text && LORE_HINT_RE.test(text)) {
                console.log(`[JAI-Bridge][진단] .cm-line 기반 텍스트 추출 (길이 ${text.length})`);
                const parsed = parseLorebookText(text);
                if (parsed) return parsed;
            }
        } catch (e) { console.log('[JAI-Bridge][진단] .cm-line 추출 실패:', e.message); }

        return null;
    }

    function collectCmContentText() {
        const contentNodes = document.querySelectorAll('.cm-content');
        let best = '';
        for (const contentEl of contentNodes) {
            const lines = contentEl.querySelectorAll('.cm-line');
            const text = lines.length
                ? Array.from(lines).map(l => l.textContent).join('\n')
                : contentEl.textContent;
            if (text.length > best.length) best = text;
        }
        return best;
    }

    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

    // 실제로 스크롤되는 가장 가까운 바깥 요소 (없으면 문서 전체)
    function findScrollParent(el) {
        for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
            const oy = getComputedStyle(p).overflowY;
            if (/(auto|scroll|overlay)/.test(oy) && p.scrollHeight > p.clientHeight + 2) return p;
        }
        return document.scrollingElement || document.documentElement;
    }

    // ── 백업 3: 스크롤을 자동으로 움직이며 가려진 줄까지 전부 긁어모은다 ──
    // CM6 는 아직 렌더링 안 된 줄의 높이를 "추정"하다가 렌더링되면서 실제 값으로 바꾸기 때문에,
    // 예전처럼 offsetTop 으로 줄을 구분하면 같은 줄이 여러 번 들어가거나 순서가 꼬여서
    // 긴 로어북일수록 JSON 이 깨졌다. 줄번호(gutter)와 줄 요소를 1:1 로 짝지어서
    // "줄 번호" 기준으로 모으면 이 문제가 없다.
    async function extractEntriesFromEditorWithScroll() {
        const scrollers = document.querySelectorAll('.cm-scroller');
        console.log(`[JAI-Bridge][진단] .cm-scroller ${scrollers.length}개 발견`);
        for (const scroller of scrollers) {
            const contentEl = scroller.querySelector('.cm-content');
            if (!contentEl) continue;
            const editorEl = scroller.closest('.cm-editor') || scroller.parentElement;

            const byNumber = new Map(); // 줄 번호 → 텍스트
            const byTop    = new Map(); // 줄번호를 못 읽을 때만 쓰는 폴백
            const snapshot = () => {
                const lines = Array.from(contentEl.querySelectorAll('.cm-line'));
                const nums = Array.from(editorEl.querySelectorAll('.cm-lineNumbers .cm-gutterElement'))
                    .filter(el => el.style.visibility !== 'hidden' && /^\d+$/.test(el.textContent.trim()));
                if (lines.length && nums.length === lines.length) {
                    lines.forEach((l, k) => byNumber.set(parseInt(nums[k].textContent, 10), l.textContent));
                } else {
                    lines.forEach(l => byTop.set(l.offsetTop, l.textContent));
                }
            };

            // 에디터 자체가 스크롤되지 않고(높이 자동) 페이지가 스크롤되는 레이아웃이면,
            // CM6 는 "화면에 보이는 영역"만 그리므로 페이지 쪽을 스크롤해야 나머지 줄이 렌더링된다.
            const innerScrollable = scroller.scrollHeight > scroller.clientHeight + 2;
            const outer = findScrollParent(editorEl);
            const outerIsDoc = outer === document.scrollingElement || outer === document.documentElement || outer === document.body;
            const outerOrigTop = outer.scrollTop;
            const outerOrigBehavior = outer.style.scrollBehavior;
            const htmlOrigBehavior = document.documentElement.style.scrollBehavior;
            outer.style.scrollBehavior = 'auto';
            document.documentElement.style.scrollBehavior = 'auto';
            console.log(`[JAI-Bridge][진단] 에디터 내부 스크롤 ${innerScrollable ? '가능' : '불가(페이지 스크롤 사용)'}, 바깥 스크롤 요소: ${outerIsDoc ? 'document' : outer.tagName + '.' + outer.className}`);

            const originalScrollTop = scroller.scrollTop;
            const originalBehavior  = scroller.style.scrollBehavior;
            scroller.style.scrollBehavior = 'auto';

            const outerTopOnScreen = () => outerIsDoc ? 0 : outer.getBoundingClientRect().top;
            const outerViewH = () => outerIsDoc ? window.innerHeight : outer.clientHeight;
            const editorTopAbs = () => outer.scrollTop + editorEl.getBoundingClientRect().top - outerTopOnScreen();

            // 1단계: 바깥(페이지)을 에디터 맨 위부터 맨 아래까지 훑는다.
            {
                let y = Math.max(0, editorTopAbs());
                let bottomHits = 0;
                for (let guard = 0; guard < 6000; guard++) {
                    outer.scrollTop = y;
                    await sleep(120);
                    snapshot();
                    const bottomAbs = editorTopAbs() + editorEl.getBoundingClientRect().height;
                    if (outer.scrollTop + outerViewH() >= bottomAbs - 2) {
                        if (++bottomHits >= 3) break;
                        await sleep(200);
                        continue;
                    }
                    bottomHits = 0;
                    const next = y + Math.max(40, outerViewH() * 0.5);
                    if (next === y) break;
                    y = next;
                }
            }

            // 2단계: 에디터 내부가 스크롤되는 경우 내부도 훑는다. (바깥은 에디터가 보이는 위치로 맞춰 둔다)
            if (innerScrollable) {
                outer.scrollTop = Math.max(0, editorTopAbs());
                scroller.scrollTop = 0;
                await sleep(200);
                let lastTop = -1, stuck = 0, bottomHits = 0;
                for (let guard = 0; guard < 6000; guard++) {
                    snapshot();
                    const atBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
                    if (atBottom) {
                        // CM6 는 아직 안 그려진 줄 높이를 추정하다가 그리면서 scrollHeight 가 늘어난다.
                        if (++bottomHits >= 4) break;
                        await sleep(200);
                        continue;
                    }
                    bottomHits = 0;
                    scroller.scrollTop += Math.max(40, scroller.clientHeight * 0.5);
                    await sleep(80);
                    if (scroller.scrollTop === lastTop) { if (++stuck >= 8) break; await sleep(150); } else stuck = 0;
                    lastTop = scroller.scrollTop;
                }
            }
            await sleep(150);
            snapshot(); // 맨 아래 한 번 더
            scroller.scrollTop = originalScrollTop;
            scroller.style.scrollBehavior = originalBehavior;
            outer.scrollTop = outerOrigTop;
            outer.style.scrollBehavior = outerOrigBehavior;
            document.documentElement.style.scrollBehavior = htmlOrigBehavior;

            let text, info;
            if (byNumber.size) {
                const nums = [...byNumber.keys()].sort((a, b) => a - b);
                const maxNo = nums[nums.length - 1];
                const parts = [];
                for (let no = 1; no <= maxNo; no++) parts.push(byNumber.get(no) ?? '');
                text = parts.join('\n');
                info = `${byNumber.size}/${maxNo}줄 읽음, ${text.length}자`;
                if (byNumber.size < maxNo) console.warn(`[JAI-Bridge][진단] 빠진 줄이 있습니다: ${maxNo - byNumber.size}줄`);
            } else {
                text = [...byTop.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]).join('\n');
                info = `줄번호 없이 ${byTop.size}줄 읽음, ${text.length}자`;
            }
            lastTextInfo = info;
            console.log(`[JAI-Bridge][진단] 스크롤 캡처: ${info}`);
            if (LORE_HINT_RE.test(text)) {
                const parsed = parseLorebookText(text);
                if (parsed) return parsed;
            }
        }
        return null;
    }

    // 콘솔에서 수동으로 실행해 진단할 수 있는 헬퍼
    window.__jaiDebugLorebook = async function () {
        console.log('[JAI-Bridge] capturedEntries:', capturedEntries);
        console.log('[JAI-Bridge] editor 추출 시도:', extractEntriesFromEditor());
        console.log('[JAI-Bridge] DOM 추출 시도:', extractEntriesFromDom());
        console.log('[JAI-Bridge] 스크롤 캡처 시도:', await extractEntriesFromEditorWithScroll());
        console.log('[JAI-Bridge] 마지막 읽기 정보:', lastTextInfo, '| 마지막 파싱 오류:', lastParseError);
    };

    async function sendToSillyTavern() {
        const uuid = getUuid();
        if (!uuid) return toast('❌ 캐릭터 페이지에서만 사용할 수 있습니다.', true);

        toast('🔄 캐릭터 데이터 가져오는 중...');
        let apiData;
        try {
            // same-origin fetch: janitorai.com 페이지 안에서 실행되므로
            // Cloudflare 봇 감지도, CORS도 걸리지 않는다.
            apiData = await fetchCharacterData(uuid);
        } catch (e) {
            return toast(`❌ 캐릭터 데이터 가져오기 실패: ${e.message}`, true);
        }

        const endpoint = getStEndpoint();

        toast('🔑 CSRF 토큰 확인 중...');
        let csrfToken;
        try {
            csrfToken = await getCsrfToken(endpoint);
        } catch (e) {
            return toast(`❌ ${e.message}`, true);
        }

        toast('📤 SillyTavern으로 전송 중...');
        GM_xmlhttpRequest({
            method: 'POST',
            url: `${endpoint}/api/plugins/janitor/fetch-and-save`,
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
            data: JSON.stringify({ url: location.href, nativeApiData: apiData }),
            onload: (resp) => {
                try {
                    const json = JSON.parse(resp.responseText);
                    if (json.success) toast(`✅ "${json.charName}" ST에 저장 완료!`);
                    else toast(`❌ ST 저장 실패: ${json.error}`, true);
                } catch (e) {
                    toast('❌ ST 응답을 해석하지 못했습니다.', true);
                }
            },
            onerror: () => toast('❌ ST 서버 연결 실패 (주소/포트를 확인하세요)', true)
        });
    }

    function injectButton() {
        if (document.getElementById('jai-bridge-btn')) return;
        const btn = document.createElement('button');
        btn.id = 'jai-bridge-btn';
        btn.textContent = '📤 캐릭터만';
        btn.style.cssText = 'position:fixed;bottom:12px;left:8px;z-index:2147483647;padding:5px 9px;font:bold 11px/1.4 sans-serif;opacity:.85;' +
                             'border:none;border-radius:8px;background:#5865F2;color:#fff;font-weight:bold;' +
                             'cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.35);';
        btn.onclick = sendToSillyTavern;
        document.body.appendChild(btn);
    }

    // ── 로어북 → ST World Info 전송 ──────────────────────────────
    async function sendLorebookToSillyTavern() {
        lastParseError = '';
        lastTextInfo = '';
        if (!capturedEntries) {
            capturedEntries = extractEntriesFromEditor();
            if (capturedEntries) console.log('[JAI-Bridge] 에디터 API에서 로어북 엔트리 추출 성공:', capturedEntries.length, '개');
        }
        if (!capturedEntries) {
            capturedEntries = extractEntriesFromDom();
            if (capturedEntries) console.log('[JAI-Bridge] DOM에서 로어북 엔트리 추출 성공:', capturedEntries.length, '개');
        }
        if (!capturedEntries) {
            toast('🔍 전체 내용을 읽기 위해 코드 스크롤 중... 잠시만요');
            capturedEntries = await extractEntriesFromEditorWithScroll();
            if (capturedEntries) console.log('[JAI-Bridge] 스크롤 캡처로 로어북 엔트리 추출 성공:', capturedEntries.length, '개');
        }
        if (!capturedEntries && clickCodeViewToggle()) {
            toast('🔍 코드 보기로 전환해서 읽는 중...');
            await sleep(1200);
            capturedEntries = extractEntriesFromEditor() || await extractEntriesFromEditorWithScroll();
        }
        if (!capturedEntries) {
            return toast('❌ 로어북 데이터를 찾지 못했습니다.'
                + (lastTextInfo ? `\n읽은 내용: ${lastTextInfo}` : '')
                + (lastParseError ? `\n파싱 오류: ${lastParseError}` : '')
                + '\nF12 콘솔에서 __jaiDebugLorebook() 실행 결과를 확인해주세요.', true);
        }
        // capturedBookName은 네트워크 응답에서 엔트리와 "같이" 잡힌 경우에만 채워짐.
        // DOM/스크롤 백업 추출로 엔트리를 얻은 경우엔 이름 정보가 없으므로,
        // document.title(자주 부정확함, JanitorAI SPA가 갱신 안 함)에 기대는 대신
        // 사용자가 직접 확인/수정하도록 프롬프트를 띄운다.
        const guessedName = bookTitle(guessBookNameFromPage() || (capturedBookName && capturedBookName.trim()) || '');

        const bookName = await askBookName(guessedName);
        if (bookName === null) return toast('취소했어요.');

        toast('🔑 CSRF 토큰 확인 중...');
        const endpoint = getStEndpoint();
        let csrfToken;
        try {
            csrfToken = await getCsrfToken(endpoint);
        } catch (e) {
            return toast(`❌ ${e.message}`, true);
        }

        toast(`📤 로어북 전송 중... (엔트리 ${capturedEntries.length}개)`);
        GM_xmlhttpRequest({
            method: 'POST',
            url: `${endpoint}/api/plugins/janitor/save-worldbook`,
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
            data: JSON.stringify({ bookName, entries: capturedEntries }),
            onload: (resp) => {
                try {
                    const json = JSON.parse(resp.responseText);
                    if (json.success) toast(`✅ 로어북 "${json.fileName}" ST에 저장 완료! World Info 목록에서 캐릭터에 연결하세요.`);
                    else toast(`❌ 저장 실패: ${json.error}`, true);
                } catch (e) {
                    toast('❌ ST 응답을 해석하지 못했습니다.', true);
                }
            },
            onerror: () => toast('❌ ST 서버 연결 실패 (주소/포트를 확인하세요)', true)
        });
    }

    function injectLorebookButton() {
        if (!isScriptPage()) return;
        if (document.getElementById('jai-bridge-lore-btn')) return;
        const btn = document.createElement('button');
        btn.id = 'jai-bridge-lore-btn';
        btn.textContent = '📚 로어북 전송';
        btn.style.cssText = 'position:fixed;bottom:46px;left:8px;z-index:2147483647;padding:5px 9px;font:bold 11px/1.4 sans-serif;opacity:.85;' +
                             'border:none;border-radius:8px;background:#8B5CF6;color:#fff;font-weight:bold;' +
                             'cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.35);';
        btn.onclick = sendLorebookToSillyTavern;
        document.body.appendChild(btn);
    }


    // ═══════════════════════════════════════════════════════════════
    // v2: "Clone script" 버튼 연동 + 캐릭터·로어북 연결 전송
    // ═══════════════════════════════════════════════════════════════
    // 제작자가 로어북을 "클론만 허용"으로 열어두면 로어북 페이지로 직접 못 들어간다.
    // 그래서 캐릭터 페이지의 "Clone script" 버튼 옆에 "📚 ST로 보내기" 버튼을 달아서,
    //   (1) 대신 Clone script 를 눌러 주고  (2) 복제된 로어북 내용을 읽어서  (3) ST로 보내고
    //   (4) 원래 캐릭터 페이지로 돌아온다.  → 클릭 한 번.
    // "🧩 캐릭터+로어북 연결 전송"은 캐릭터와 고른 로어북들을 한 번에 보내고,
    // 로어북을 하나로 합쳐 ST 캐릭터의 "주 로어북"으로 연결해 둔다.
    let flowBusy      = false;   // 클론 작업 중에는 페이지 이동을 감지해도 캡처 내용을 지우지 않는다
    let lastClone     = null;    // 방금 클론 요청의 응답 { id, url, name }
    let watchingClone = false;
    const netLog      = [];      // 실패했을 때 알려줄 최근 요청 기록

    function noteNetwork(method, url, j) {
        try {
            const m = String(method || 'GET').toUpperCase();
            const u = String(url || '');
            netLog.push(`${m} ${u.replace(/^https?:\/\/[^/]+/, '').slice(0, 90)}`);
            if (netLog.length > 40) netLog.shift();
            if (m !== 'POST' && m !== 'PUT') return;
            const cloneLike = /clone|duplicate|fork|copy/i.test(u);
            if (!cloneLike && !watchingClone) return;
            const o = (j && typeof j === 'object') ? (j.script || j.data || j) : null;
            const id = o && (o.id || o.script_id || o.uuid);
            if (!id) return;
            if (lastClone && !cloneLike) return;
            lastClone = { id: String(id), url: u, name: o.name || o.title || '' };
            console.log('[JAI-Bridge][클론] 응답 감지:', lastClone);
        } catch (e) { /* 무시 */ }
    }

    // 페이지 쪽(unsafeWindow 밖)에서 가로챈 응답이 postMessage 로 넘어온다.
    // (@grant 가 있으면 이 스크립트의 window.fetch 훅은 페이지 요청을 못 본다)
    window.addEventListener('message', (ev) => {
        const d = ev.data;
        if (ev.origin !== location.origin || !d || !d.__jaiEiResp) return;
        let j;
        try { j = JSON.parse(d.__jaiEiResp.text); } catch (e) { return; }
        noteNetwork(d.__jaiEiResp.method, d.__jaiEiResp.url, j);
        tryCaptureLorebook(j);
    });

    // 응답 어딘가(깊은 곳, 또는 문자열로 감싼 JSON)에 로어북 엔트리 배열이 있으면 찾아낸다.
    function deepCapture(o, depth, nameHint) {
        if (!o || typeof o !== 'object' || depth > 4) return false;
        if (Array.isArray(o)) {
            if (looksLikeLorebookEntries(o)) {
                capturedEntries = o;
                if (nameHint) capturedBookName = nameHint;
                console.log('[JAI-Bridge] 로어북 엔트리 감지(깊은 탐색):', o.length, '개');
                return true;
            }
            for (const x of o.slice(0, 50)) if (deepCapture(x, depth + 1, nameHint)) return true;
            return false;
        }
        const nm = (typeof (o.name ?? o.title) === 'string' && String(o.name ?? o.title).trim()) || nameHint;
        for (const k of Object.keys(o)) {
            const v = o[k];
            if (typeof v === 'string') {
                if (v.length > 30 && (v[0] === '[' || v[0] === '{')) {
                    const p = safeJsonParse(v);
                    if (p && deepCapture(p, depth + 1, nm)) return true;
                }
            } else if (v && typeof v === 'object' && deepCapture(v, depth + 1, nm)) return true;
        }
        return false;
    }
    function tryCaptureLorebook(obj) {
        const before = capturedEntries;
        tryCaptureLorebookBase(obj);
        if (capturedEntries === before) deepCapture(obj, 0, null);
    }


    // 로어북 이름 입력 창 (브라우저 기본 prompt 는 막히는 환경이 있어 직접 그린다).
    // 기본값으로 원래 로어북 이름(예: Ares NPCs)이 미리 들어가 있다. 취소하면 null.
    function askBookName(defaultName) {
        return new Promise((resolve) => {
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;';
            const box = document.createElement('div');
            box.style.cssText = 'background:#1f1f23;color:#fff;border-radius:12px;padding:18px 20px;max-width:420px;width:90%;font:14px/1.5 sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);';
            const h = document.createElement('div');
            h.style.cssText = 'font-weight:bold;font-size:16px;margin-bottom:8px;';
            h.textContent = '📚 저장할 로어북 이름';
            const input = document.createElement('input');
            input.type = 'text';
            input.value = defaultName || '';
            input.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;border-radius:8px;border:1px solid #555;background:#2b2b31;color:#fff;font-size:14px;';
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:14px;';
            const done = (val) => { wrap.remove(); resolve(val); };
            const mk = (label, bg, fn) => {
                const b = document.createElement('button');
                b.type = 'button'; b.textContent = label;
                b.style.cssText = `padding:8px 14px;border:none;border-radius:8px;background:${bg};color:#fff;font-weight:bold;cursor:pointer;`;
                b.onclick = fn;
                return b;
            };
            row.append(mk('취소', '#555', () => done(null)),
                       mk('저장', '#8B5CF6', () => done((input.value || '').trim() || defaultName || 'JanitorLorebook')));
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') done((input.value || '').trim() || defaultName || 'JanitorLorebook');
                if (e.key === 'Escape') done(null);
            });
            box.append(h, input, row);
            wrap.append(box);
            document.body.appendChild(wrap);
            input.focus();
            input.select();
        });
    }

    function bookTitle(t) { return String(t || '').replace(/\s*\(clone\)\s*$/i, '').trim(); }

    // 로어북 페이지/에디터 화면에서 제목을 읽는다. ("Ares NPCs (clone)" → "Ares NPCs")
    function guessBookNameFromPage() {
        const bad = /^(?:janitor(?:\s*ai)?|jani|my scripts|scripts?|lorebook|about this script)$/i;
        const cands = [];
        document.querySelectorAll('h1, h2').forEach(el => cands.push((el.innerText || '').split('\n')[0]));
        cands.push(document.title.replace(/\s*[-·|].*$/, ''));
        for (const c of cands) {
            const t = bookTitle(c);
            if (t && t.length < 120 && !bad.test(t)) return t;
        }
        return '';
    }

    // 복제된 스크립트를 API로 직접 조회 (클론 응답에 엔트리가 없을 때)
    async function probeScriptApi(clone) {
        const token = getToken();
        const headers = { 'Accept': 'application/json' };
        if (token) headers['Authorization'] = `Bearer ${token}`;
        let base = '';
        try {
            const m = new URL(clone.url, location.href).pathname.match(/^(.*?\/scripts?)(?:\/|$)/i);
            if (m) base = m[1];
        } catch (e) { /* 무시 */ }
        const paths = [...new Set([
            base && `${base}/${clone.id}`, base && `${base}/${clone.id}/entries`,
            `/hampter/scripts/${clone.id}`, `/hampter/scripts/${clone.id}/entries`,
        ].filter(Boolean))];
        for (const p of paths) {
            try {
                const r = await fetch(p, { headers });
                console.log(`[JAI-Bridge][클론] 조회 ${p} → HTTP ${r.status}`);
                if (!r.ok) continue;
                tryCaptureLorebook(await r.json());
                if (capturedEntries) return true;
            } catch (e) { /* 다음 후보 */ }
        }
        return false;
    }

    // 에디터의 "<>" (코드 보기) 버튼을 눌러 준다. 카드 보기에서는 전체 텍스트를 못 읽기 때문.
    function clickCodeViewToggle() {
        try {
            const btns = Array.from(document.querySelectorAll('button'));
            const labeled = btns.find(b => /code|source|json|raw/i.test(`${b.getAttribute('aria-label') || ''} ${b.title || ''}`));
            if (labeled) { labeled.click(); return true; }
            const fb = btns.find(b => /filter by tag/i.test(b.textContent || ''));
            if (!fb) return false;
            const bar = (fb.parentElement && fb.parentElement.parentElement) || document;
            const icons = Array.from(bar.querySelectorAll('button'))
                .filter(b => !(b.textContent || '').trim() && (fb.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING));
            if (!icons.length) return false;
            icons[icons.length - 1].click();
            return true;
        } catch (e) { return false; }
    }

    // Clone script 를 눌러 주고 복제본의 엔트리를 읽어 온다.
    async function cloneAndCapture(btn, title) {
        capturedEntries = null; capturedBookName = null; lastClone = null; lastParseStats = null;
        watchingClone = true;
        const startPath = location.pathname;
        const t0 = Date.now();
        let probed = false, editorTried = false, partial = false;
        try {
            btn.click();
            while (Date.now() - t0 < 25000) {
                await sleep(500);
                if (capturedEntries) { await sleep(700); break; }
                const el = Date.now() - t0;
                if (lastClone && !probed && el > 2500) {
                    probed = true;
                    if (await probeScriptApi(lastClone)) break;
                }
                if (location.pathname !== startPath && el > 3500 && !editorTried) {
                    editorTried = true;
                    toast(`🔍 "${title}" 복제본에서 내용을 읽는 중...`, false, 30000);
                    await sleep(1200);
                    // 전체 문서를 확실히 읽는 방법부터: 에디터 내부 API → (코드 보기로 전환) → 스크롤 캡처.
                    // 화면에 보이는 줄만 읽는 방법(일부만 읽힐 수 있음)은 마지막 수단으로 미룬다.
                    let e = capturedEntries || extractEntriesFromEditor({ visibleFallback: false });
                    if (!e && clickCodeViewToggle()) {
                        await sleep(1200);
                        e = extractEntriesFromEditor({ visibleFallback: false }) || await extractEntriesFromEditorWithScroll();
                    }
                    if (!e) e = await extractEntriesFromEditorWithScroll();
                    if (!e) { e = extractEntriesFromEditor() || extractEntriesFromDom(); if (e) partial = true; }
                    if (e) { capturedEntries = e; break; }
                }
            }
        } finally { watchingClone = false; }
        const entries = capturedEntries;
        const stats = lastParseStats ? { ...lastParseStats } : null;
        capturedEntries = null; capturedBookName = null;
        return { entries, startPath, partial, stats };
    }

    async function goBackTo(p) {
        for (let k = 0; k < 3 && location.pathname !== p; k++) {
            history.back();
            for (let i = 0; i < 15 && location.pathname !== p; i++) await sleep(300);
        }
        await sleep(800);
    }

    function failMsg() {
        return '❌ 복제본에서 로어북 내용을 읽지 못했어요.\n최근 요청: ' + (netLog.slice(-4).join(' | ') || '(없음)')
            + '\nF12 콘솔의 [JAI-Bridge] 로그를 확인해 주세요.';
    }

    // 모바일 화면/브라우저 번역에서는 버튼 글자·태그·배치가 달라질 수 있어 넓게 찾는다.
    const CLONE_BTN_RE = /^(?:(?:clone|duplicate)(?: ?(?:this )?(?:script|lorebook))?|(?:스크립트|로어북|대본) ?(?:복제|복사|클론)(?:하기)?|(?:복제|클론) ?(?:스크립트|로어북|대본)?(?:하기)?)$/i;
    const CLICKABLE = 'button, a, [role="button"], [role="menuitem"]';
    const cleanLabel = (s) => String(s || '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

    function isCloneLabel(el) {
        const labels = [el.getAttribute('aria-label'), el.getAttribute('title')];
        if ((el.textContent || '').length <= 60) labels.push(el.textContent, el.innerText);
        return labels.some(s => s && CLONE_BTN_RE.test(cleanLabel(s)));
    }

    function findCloneButtons() {
        const found = new Set();
        const collect = (selector) => document.querySelectorAll(selector).forEach(el => {
            if (!el.closest('[data-jai-own]') && isCloneLabel(el)) found.add(el.closest(CLICKABLE) || el);
        });
        collect(CLICKABLE);
        if (!found.size) collect('div, span');   // <button>이 아닌 모양으로 그려진 경우
        const list = [...found];
        return list.filter(a => !list.some(b => a !== b && a.contains(b)));
    }

    // Clone 버튼이 속한 카드에서 스크립트 이름(첫 줄)을 읽는다.
    function cardTitleFor(btn) {
        const others = findCloneButtons().filter(b => b !== btn);
        const hasOther = (el) => others.some(b => el.contains(b));
        const linesOf = (el) => (el.innerText || '').split('\n').map(x => x.trim()).filter(x => x
            && !/^(lorebook|script|scripts|로어북|스크립트|public|private|view|open)$/i.test(x)
            && !CLONE_BTN_RE.test(cleanLabel(x)) && !/ST로 보내기/.test(x));
        // 1) 버튼(또는 상위 요소) 바로 앞 형제
        for (let el = btn, i = 0; i < 6 && el && el !== document.body && !hasOther(el); i++, el = el.parentElement) {
            const prev = el.previousElementSibling;
            if (!prev || hasOther(prev)) continue;
            const txt = (prev.innerText || '').trim();
            if (!txt || txt.length > 800) continue;
            const lines = linesOf(prev);
            if (lines.length && (/lorebook|로어북/i.test(txt) || i === 0)) return lines[0];
        }
        // 2) 버튼을 감싼 카드 자체 (모바일 배치)
        for (let el = btn.parentElement, i = 0; i < 6 && el && el !== document.body && !hasOther(el); i++, el = el.parentElement) {
            if ((el.innerText || '').length > 800) break;
            const lines = linesOf(el);
            if (lines.length) return lines[0];
        }
        return '';
    }

    // 이름을 못 읽어도 버튼은 버리지 않는다. 같은 이름은 번호로 구분.
    function listScripts() {
        const seen = new Map();
        return findCloneButtons().map((btn, i) => {
            let title = bookTitle(cardTitleFor(btn)) || `로어북 ${i + 1}`;
            const n = (seen.get(title) || 0) + 1;
            seen.set(title, n);
            if (n > 1) title = `${title} (${n})`;
            return { title, btn };
        });
    }

    // 모바일은 화면에 들어와야 그려지는 경우가 있어, 안 보이면 페이지를 훑어 내려가며 찾는다.
    async function revealCloneButtons() {
        if (findCloneButtons().length) return true;
        const y = window.scrollY;
        const step = Math.max(300, Math.floor(window.innerHeight * 0.7));
        for (let pos = 0; pos < Math.min(document.documentElement.scrollHeight, 40000); pos += step) {
            window.scrollTo(0, pos);
            await sleep(300);
            if (findCloneButtons().length) return true;
        }
        window.scrollTo(0, y);
        return false;
    }

    // 못 찾았을 때 원인 확인용: 화면에 있는 관련 버튼 글자 모음
    function cloneDiag() {
        const texts = Array.from(document.querySelectorAll(`${CLICKABLE}, [role="tab"]`))
            .filter(e => !e.closest('[data-jai-own]') && !/^jai/.test(e.id))
            .map(e => (e.innerText || e.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim())
            .filter(t => t && t.length < 40 && /clone|copy|duplicate|script|lore|복제|복사|클론|스크립트|로어/i.test(t));
        return [...new Set(texts)].slice(0, 8).join(' | ') || '(관련 버튼 없음)';
    }

    async function waitForCloneButton(title) {
        for (let i = 0; i < 30; i++) {
            const hit = listScripts().find(x => x.title === title);
            if (hit) return hit.btn;
            if (i === 5) await revealCloneButtons();
            await sleep(400);
        }
        return null;
    }

    function stPost(pathname, body) {
        return (async () => {
            const endpoint = getStEndpoint();
            const csrf = await getCsrfToken(endpoint);
            return await new Promise((resolve, reject) => {
                GM_xmlhttpRequest({
                    method: 'POST',
                    url: `${endpoint}${pathname}`,
                    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
                    data: JSON.stringify(body),
                    onload: (resp) => {
                        let json;
                        try { json = JSON.parse(resp.responseText); }
                        catch (e) { return reject(new Error('ST 응답을 해석하지 못했습니다.')); }
                        if (json.success) resolve(json);
                        else reject(new Error(`ST 저장 실패: ${json.error}`));
                    },
                    onerror: () => reject(new Error('ST 서버 연결 실패 (주소/포트를 확인하세요)'))
                });
            });
        })();
    }

    // Clone script 옆 버튼: 클론 → 읽기 → 로어북만 ST로
    async function sendOneLorebook(btn) {
        if (flowBusy) return toast('⏳ 이미 작업 중이에요. 잠시만요.', true);
        flowBusy = true;
        try {
            const name = bookTitle(cardTitleFor(btn));
            toast(`📋 "${name || '로어북'}" 복제하는 중...`, false, 30000);
            const r = await cloneAndCapture(btn, name);
            await goBackTo(r.startPath);
            if (!r.entries) return toast(failMsg(), true);
            const bookName = await askBookName(name);
            if (bookName === null) return toast('취소했어요. (복제본은 재니터 My scripts에 남아 있어요)', false, 6000);
            const json = await stPost('/api/plugins/janitor/save-worldbook', { bookName, entries: r.entries });
            const sk = (r.stats && r.stats.skipped) || 0;
            toast(`✅ 로어북 "${json.fileName}" ST에 저장 완료! (엔트리 ${json.count}개)`
                + (sk ? `\n⚠️ 본문이 없어 건너뛴 엔트리 ${sk}개` : '')
                + (r.partial ? '\n⚠️ 화면에 보이는 부분만 읽혔을 수 있어요' : ''), false, 6000);
        } catch (e) {
            toast(`❌ ${e.message}`, true);
        } finally { flowBusy = false; }
    }

    // 같이 보낼 로어북 고르는 창. 취소하면 null.
    function pickScripts(titles) {
        return new Promise((resolve) => {
            const wrap = document.createElement('div');
            wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,.6);display:flex;align-items:center;justify-content:center;';
            const box = document.createElement('div');
            box.style.cssText = 'background:#1f1f23;color:#fff;border-radius:12px;padding:18px 20px;max-width:420px;width:90%;font:14px/1.5 sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.5);';
            const h = document.createElement('div');
            h.style.cssText = 'font-weight:bold;font-size:16px;margin-bottom:6px;';
            h.textContent = '🧩 같이 보낼 로어북을 고르세요';
            const p = document.createElement('div');
            p.style.cssText = 'opacity:.75;font-size:12px;margin-bottom:10px;';
            p.textContent = '고른 로어북은 하나로 합쳐서 ST 캐릭터에 연결돼요. (재니터 계정에 복제본이 하나씩 생겨요)';
            box.append(h, p);
            const checks = titles.map((t) => {
                const l = document.createElement('label');
                l.style.cssText = 'display:flex;gap:8px;align-items:center;margin:6px 0;cursor:pointer;';
                const c = document.createElement('input');
                c.type = 'checkbox'; c.checked = true;
                const s = document.createElement('span');
                s.textContent = t;
                l.append(c, s);
                box.append(l);
                return { c, t };
            });
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;margin-top:14px;';
            const mkBtn = (label, bg, fn) => {
                const b = document.createElement('button');
                b.type = 'button'; b.textContent = label;
                b.style.cssText = `padding:8px 14px;border:none;border-radius:8px;background:${bg};color:#fff;font-weight:bold;cursor:pointer;`;
                b.onclick = () => { wrap.remove(); fn(); };
                return b;
            };
            row.append(
                mkBtn('취소', '#555', () => resolve(null)),
                mkBtn('보내기', '#5865F2', () => resolve(checks.filter(x => x.c.checked).map(x => x.t)))
            );
            box.append(row);
            wrap.append(box);
            document.body.appendChild(wrap);
        });
    }

    // 캐릭터 + 로어북(들)을 한 번에 보내고, 로어북은 합쳐서 캐릭터에 연결
    async function sendCharacterWithLorebooks() {
        if (flowBusy) return toast('⏳ 이미 작업 중이에요. 잠시만요.', true);
        const uuid = getUuid();
        if (!uuid || isScriptPage()) return toast('❌ 캐릭터 페이지에서만 사용할 수 있습니다.', true);
        flowBusy = true;
        const charPath = location.pathname, charHref = location.href;
        try {
            toast('🔄 캐릭터 데이터 가져오는 중...');
            const apiData = await fetchCharacterData(uuid);

            toast('🔍 로어북 복제 버튼 찾는 중...', false, 30000);
            await revealCloneButtons();
            const titles = listScripts().map(x => x.title);
            let chosen = [];
            if (titles.length) {
                chosen = await pickScripts(titles);
                if (chosen === null) return toast('취소했어요.');
            } else if (!confirm('Clone script(스크립트 복제) 버튼을 못 찾았어요.\n캐릭터만 보낼까요?\n\n화면의 관련 버튼: ' + cloneDiag())) {
                return toast('취소했어요.');
            }

            const entries = [], done = [], failed = [], sources = [];
            for (let i = 0; i < chosen.length; i++) {
                const title = chosen[i];
                toast(`📋 로어북 ${i + 1}/${chosen.length} "${title}" 복제하는 중...`, false, 40000);
                const btn = await waitForCloneButton(title);
                if (!btn) { failed.push(`${title}(버튼 못 찾음)`); continue; }
                const r = await cloneAndCapture(btn, title);
                await goBackTo(charPath);
                if (!r.entries) { failed.push(title); continue; }
                entries.push(...r.entries);
                const skipped = (r.stats && r.stats.skipped) || 0;
                sources.push({ title, count: r.entries.length, skipped, partial: !!r.partial });
                done.push(`${title} ${r.entries.length}개${skipped ? ` (본문 없는 ${skipped}개 건너뜀)` : ''}${r.partial ? ' ⚠일부만 읽혔을 수 있음' : ''}`);
            }

            toast('📤 SillyTavern으로 전송 중...', false, 30000);
            const body = { url: charHref, nativeApiData: apiData };
            if (entries.length) body.lorebook = { entries, sources };
            if (chosen.length) body.lorebookReport = { total: chosen.length, ok: sources.length, failed };
            const json = await stPost('/api/plugins/janitor/fetch-and-save', body);
            toast(`✅ "${json.charName}" ST에 저장 완료!`
                + (json.worldName ? `\n🔗 로어북 "${json.worldName}" (${json.worldCount}개) 연결됨\n   (${done.join(', ')})` : '')
                + (failed.length ? `\n⚠️ 읽지 못한 로어북 ${failed.length}/${chosen.length}권: ${failed.join(', ')}\n${failMsg().split('\n')[1] || ''}` : ''),
                !!failed.length && !entries.length, 10000);
        } catch (e) {
            toast(`❌ ${e.message}`, true);
        } finally { flowBusy = false; }
    }

    function scanCloneButtons() {
        if (isScriptPage() || flowBusy) return;
        for (const b of findCloneButtons()) {
            if (b.nextElementSibling && b.nextElementSibling.hasAttribute('data-jai-own')) continue;
            const mine = document.createElement('button');
            mine.setAttribute('data-jai-own', '1');
            mine.type = 'button';
            mine.textContent = '📚 ST로 보내기';
            mine.style.cssText = 'margin:4px 0 0 6px;padding:4px 8px;font-size:11px;border:none;border-radius:8px;background:#8B5CF6;color:#fff;font-weight:bold;cursor:pointer;';
            mine.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); sendOneLorebook(b); };
            b.insertAdjacentElement('afterend', mine);
        }
    }

    function injectLinkButton() {
        if (document.getElementById('jai-bridge-btn-link')) return;
        const btn = document.createElement('button');
        btn.id = 'jai-bridge-btn-link';
        btn.textContent = '🧩 캐릭터+로어북';
        btn.style.cssText = 'position:fixed;bottom:46px;left:8px;z-index:2147483647;padding:5px 9px;font:bold 11px/1.4 sans-serif;opacity:.85;' +
                             'border:none;border-radius:8px;background:#0EA5A4;color:#fff;font-weight:bold;' +
                             'cursor:pointer;box-shadow:0 2px 10px rgba(0,0,0,.35);';
        btn.onclick = sendCharacterWithLorebooks;
        document.body.appendChild(btn);
    }

    function ensureButtons() {
        if (!document.body) return;
        const script = isScriptPage();
        if (getUuid() && !script) { injectButton(); injectLinkButton(); }
        else { document.getElementById('jai-bridge-btn')?.remove(); document.getElementById('jai-bridge-btn-link')?.remove(); }
        if (script) injectLorebookButton();
        else document.getElementById('jai-bridge-lore-btn')?.remove();
        scanCloneButtons();
    }

    // SPA라 페이지 이동 시 새로고침이 안 되므로, 주기적으로 상태를 보고 버튼을 맞춘다.
    let lastPath = location.pathname;
    setInterval(() => {
        if (location.pathname !== lastPath) {
            lastPath = location.pathname;
            if (!flowBusy) { capturedEntries = null; capturedBookName = null; }
        }
        ensureButtons();
    }, 1500);

    GM_registerMenuCommand('⚙️ ST 서버 주소 설정', () => {
        const cur = getStEndpoint();
        const val = prompt('SillyTavern 서버 주소 (예: http://127.0.0.1:8000)', cur);
        if (val) GM_setValue(ST_ENDPOINT_KEY, val.trim());
    });
    // 토큰이 JWT면 종류(role/익명 여부)와 만료 시각만 읽어 보여준다. (개인정보/토큰 본문은 표시하지 않음)
    function describeToken(t) {
        try {
            const b64 = t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
            const p = JSON.parse(atob(b64 + '='.repeat((4 - b64.length % 4) % 4)));
            const exp = p.exp ? new Date(p.exp * 1000) : null;
            const expired = exp && exp.getTime() < Date.now();
            return `종류(role): ${p.role || '알 수 없음'}\n익명 여부: ${p.is_anonymous === undefined ? '알 수 없음' : p.is_anonymous}\n만료: ${exp ? exp.toLocaleString() : '알 수 없음'}${expired ? ' (⚠️ 이미 만료됨)' : ''}`;
        } catch (e) {
            return '(JWT 형식이 아니라 종류를 읽을 수 없음)';
        }
    }
    GM_registerMenuCommand('🔍 저장된 토큰 상태 확인', () => {
        const t = getToken();
        alert(t ? `저장된 토큰 있음 (길이 ${t.length})\n${describeToken(t)}\n\n※ role이 anon이거나 익명이면 로그인이 안 된 토큰입니다.` : '저장된 토큰 없음. janitorai.com에 로그인한 상태로 페이지를 새로고침/이동해 보세요.');
    });
    GM_registerMenuCommand('🔑 JanitorAI 토큰 재설정', () => {
        const val = prompt('JanitorAI Authorization 토큰 (Bearer 뒤에 오는 값만)');
        if (val) GM_setValue(TOKEN_KEY, val.trim());
    });
})();
