// chat-guard.js — ST 1.19 "Chat integrity check failed" 대응 (프론트엔드)
//
// 하는 일 (모두 /api/chats/save 요청에만 관여한다):
//   1) 진단 로그: 채팅 저장 요청의 결과(상태코드/파일명/메시지 수/디스크 slug/탭 정보)를 최근 80건 기억한다.
//   2) 다른 탭 감지: 같은 브라우저의 다른 ST 탭/창이 같은 채팅을 열고 있으면 경고한다.
//      (두 탭이 같은 채팅 파일을 번갈아 저장하면 서로의 무결성 slug 가 달라 오류가 계속 난다)
//   3) 저장 직렬화: 채팅 저장 요청을 한 번에 하나씩만 서버로 보낸다.
//   4) 자동 복구: 서버가 'integrity' 로 저장을 거부했을 때 디스크의 그 채팅 파일을 읽어 본다.
//        - 디스크 slug 가 내 slug 와 **같은데** 거부된 경우(일시적 실패): 메시지 수와 상관없이 같은 요청을 그대로 재시도한다.
//        - 디스크 파일이 "인사말만 있는 새 채팅"(메시지 0~1개, 유저 메시지 아님)이면 잃을 대화가 없으므로,
//          강제로 덮어쓰지 않고 **디스크의 slug 에 클라이언트를 맞춘 뒤** 그대로 다시 저장한다.
//          (덮어쓰기는 상대 탭과 핑퐁이 되지만, slug 를 맞추면 양쪽이 같은 값으로 수렴한다)
//        - 같은 파일에서 짧은 시간에 여러 번 복구가 필요하면 멈추고 경고한다. (다른 쪽이 계속 쓰고 있다는 뜻)
//        - 실제 대화가 있는 파일은 아무것도 하지 않는다. → ST 가 원래대로 "OVERWRITE" 팝업을 띄운다.
//   5) 사전 확인(preflight): 서버 대신 먼저 플러그인으로 "디스크 slug == 내 slug" 를 확인하고, 같으면 서버의 불안정한
//      검사를 건너뛰는(force) 요청으로 보낸다. Windows 브라우저에서는 처음부터, 그 외에는 같은 값 거부가 한 번 확인된 뒤부터(기억함) 적용한다.
//      (서버가 하는 확인과 같은 내용을 우리가 대신 하는 것이라 안전성은 같고, 서버 콘솔의 오류 로그도 생기지 않는다)
//   6) 호출 경로 기록: 저장 요청을 만든 ST 쪽 호출 경로(함수명)를 로그에 남겨, 저장이 왜 반복되는지 추적할 수 있게 한다.
//   그 외 모든 요청은 그대로 통과시킨다.

const SAVE_URL_RE = /\/api\/chats\/save(?:\?|$)/;
const CHAR_EDIT_RE = /\/api\/characters\/(?:edit|edit-attribute|merge-attributes)(?:\?|$)/;
const HEAL_KEY = 'jai_autoheal_chat_integrity';
const MAX_LOG = 80;
const HEAL_LIMIT = 3;          // 같은 파일에서 이 횟수를 넘겨 복구가 필요하면 중단
const HEAL_WINDOW_MS = 60000;  // 위 횟수를 세는 시간 창
const TAB_ID = Math.random().toString(36).slice(2, 8);
const healTimes = new Map();   // file → [timestamps]

const log = [];

export function getLog() { return log; }

export function isHealEnabled() {
    try { return localStorage.getItem(HEAL_KEY) !== '0'; } catch (e) { return true; }
}
export function setHealEnabled(on) {
    try { localStorage.setItem(HEAL_KEY, on ? '1' : '0'); } catch (e) { /* 무시 */ }
}

function push(entry) {
    log.push({ t: new Date().toISOString(), ...entry });
    if (log.length > MAX_LOG) log.shift();
}

export function formatLog() {
    const head = `ST ${(globalThis.SillyTavern?.getContext?.().version) || ''} / ${navigator.userAgent}`;
    return [head, ...log.map(e => JSON.stringify(e))].join('\n');
}

function urlOf(input) {
    try { return typeof input === 'string' ? input : (input && input.url) || String(input); } catch (e) { return ''; }
}


// 이 탭이 지금 열고 있는 채팅 (avatar + 채팅 파일명)
function currentChatKey() {
    try {
        const ctx = globalThis.SillyTavern?.getContext?.();
        const ch = ctx?.characters?.[ctx?.characterId];
        if (ch) return `${ch.avatar}|${ch.chat}`;
    } catch (e) { /* 무시 */ }
    return null;
}

// 같은 브라우저의 다른 ST 탭 감지 (BroadcastChannel). 지원 안 하면 조용히 건너뛴다.
const peers = new Map(); // tabId → { key, seen }
let warnedPeer = false;
function startPresence() {
    if (typeof BroadcastChannel === 'undefined') return;
    let ch;
    try { ch = new BroadcastChannel('jai-st-presence'); } catch (e) { return; }
    const announce = () => { try { ch.postMessage({ id: TAB_ID, key: currentChatKey(), hidden: document.hidden }); } catch (e) { /* 무시 */ } };
    ch.onmessage = (ev) => {
        const d = ev.data;
        if (!d || d.id === TAB_ID) return;
        const first = !peers.has(d.id);
        peers.set(d.id, { key: d.key, hidden: !!d.hidden, seen: Date.now() });
        if (first) announce(); // 새로 들어온 탭에게 내 존재를 바로 알린다
        const mine = currentChatKey();
        if (!warnedPeer && mine && d.key === mine) {
            warnedPeer = true;
            push({ kind: 'peer', note: '다른 탭/창이 같은 채팅을 열고 있음', peer: d.id, key: d.key });
            try { globalThis.toastr?.warning('같은 채팅이 다른 SillyTavern 탭/창에서도 열려 있습니다. 한 곳만 남기고 닫아주세요. (저장 충돌의 원인이 됩니다)', 'JanitorAI Importer', { timeOut: 15000 }); } catch (e) { /* 무시 */ }
        }
    };
    setInterval(announce, 3000);
    announce();
}
function peerSummary() {
    const now = Date.now();
    for (const [id, p] of peers) if (now - p.seen > 9000) peers.delete(id);
    const mine = currentChatKey();
    return { peers: peers.size, peersOnSameChat: [...peers.values()].filter(p => mine && p.key === mine).length };
}

// 최근 복구 횟수 (같은 파일)
function healAllowed(file) {
    const now = Date.now();
    const arr = (healTimes.get(file) || []).filter(t => now - t < HEAL_WINDOW_MS);
    healTimes.set(file, arr);
    return arr.length < HEAL_LIMIT;
}
function noteHeal(file) { const arr = healTimes.get(file) || []; arr.push(Date.now()); healTimes.set(file, arr); }

function stHeaders() {
    try {
        const h = globalThis.SillyTavern?.getContext?.().getRequestHeaders?.();
        if (h) return h;
    } catch (e) { /* 아래 */ }
    return { 'Content-Type': 'application/json' };
}

// 저장 요청 본문(JSON, 필요하면 gzip 해제)을 객체로 되돌린다. 읽을 수 없으면 null.
async function decodeBody(init) {
    const b = init && init.body;
    if (b == null) return null;
    if (typeof b === 'string') return JSON.parse(b);

    let buf;
    if (typeof Blob !== 'undefined' && b instanceof Blob) buf = await b.arrayBuffer();
    else if (b instanceof ArrayBuffer) buf = b;
    else if (ArrayBuffer.isView(b)) buf = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
    else return null; // 스트림 등은 이미 소비됐을 수 있어 건드리지 않는다

    const enc = new Headers((init && init.headers) || {}).get('Content-Encoding') || '';
    let text;
    if (/gzip/i.test(enc)) {
        const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
        text = await new Response(stream).text();
    } else {
        text = new TextDecoder().decode(buf);
    }
    return JSON.parse(text);
}

// 디스크의 채팅 파일을 읽어 요약한다. (서버가 저장 때 검사하는 바로 그 파일: avatar_url 폴더 + file_name)
async function probeDisk(rawFetch, body) {
    const r = await rawFetch('/api/chats/get', {
        method: 'POST',
        headers: stHeaders(),
        cache: 'no-cache',
        body: JSON.stringify({ ch_name: body.ch_name, file_name: body.file_name, avatar_url: body.avatar_url }),
    });
    if (!r.ok) return { ok: false, why: `chats/get HTTP ${r.status}` };
    const disk = await r.json();
    // [] 는 "파일 없음/비어 있음/읽을 수 없음"이 섞여 있어서 판단할 수 없다
    if (!Array.isArray(disk) || disk.length === 0) return { ok: false, why: 'disk 응답이 비어 있음' };
    return {
        ok: true,
        disk,
        diskMsgs: disk.length - 1, // 첫 줄은 헤더
        diskIntegrity: disk[0]?.chat_metadata?.integrity,
    };
}

// 디스크의 채팅이 "잃을 게 없는 새 채팅"인지 확인한다.
function isDisposable(probe) {
    if (!probe.ok) return { ok: false, why: probe.why };
    if (probe.diskMsgs > 1) return { ok: false, why: `디스크에 메시지 ${probe.diskMsgs}개 (실제 대화로 판단)` };
    if (probe.diskMsgs === 1 && probe.disk[1]?.is_user === true) return { ok: false, why: '디스크 메시지가 유저 메시지' };
    return { ok: true };
}

// 서버 플러그인(janitor.js)의 /chat-diag: 서버가 보는 채팅 파일 상태(크기/첫 줄 파싱 여부/폴더 내 파일 수)를 받아 로그에 남긴다.
async function fetchServerDiag(rawFetch, body) {
    try {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), 2500) : null;
        const q = `avatar=${encodeURIComponent(body.avatar_url || '')}&file=${encodeURIComponent(body.file_name || '')}`;
        const r = await rawFetch(`/api/plugins/janitor/chat-diag?${q}`, { headers: stHeaders(), cache: 'no-cache', signal: ctl ? ctl.signal : undefined });
        if (timer) clearTimeout(timer);
        return r.ok ? await r.json() : { error: `HTTP ${r.status}` };
    } catch (e) { return { error: e.message }; }
}


// 이 저장 요청을 만든 ST 쪽 호출 경로 (함수명@파일:줄). chat-guard 자신은 제외한다.
function captureStack() {
    try {
        const out = [];
        for (const line of String(new Error().stack || '').split('\n').slice(1)) {
            if (/chat-guard\.js/.test(line)) continue;
            let m = line.match(/at (?:async )?(.+?) \((.+?)\)\s*$/);
            let fn, loc;
            if (m) { fn = m[1]; loc = m[2]; }
            else { m = line.match(/at (?:async )?(.+?)\s*$/); if (!m) continue; fn = '(anonymous)'; loc = m[1]; }
            const file = String(loc).split('/').pop().replace(/\?.*?(?=:\d+:\d+$)/, '');
            out.push(`${fn}@${file}`);
            if (out.length >= 7) break;
        }
        return out;
    } catch (e) { return []; }
}

// 같은 값인데 거부된 적이 있는 채팅 파일들
const flaky = new Set();
const FLAKY_KEY = 'jai_chatsave_flaky';
// 사전 확인을 쓸지: Windows(이 현상이 확인된 환경)이거나, 같은 값 거부를 한 번이라도 겪어 기억해 둔 경우
function preflightEnv() {
    try { if (localStorage.getItem(FLAKY_KEY) === '1') return true; } catch (e) { /* 무시 */ }
    if (flaky.size > 0) return true;
    try { return /Windows/i.test(navigator.userAgent || ''); } catch (e) { return false; }
}
function rememberFlaky(file) {
    flaky.add(file);
    try { localStorage.setItem(FLAKY_KEY, '1'); } catch (e) { /* 무시 */ }
}

// 저장 본문을 새로 만들어 보낼 때: ST 가 하듯 gzip 으로 압축해서 보낸다. (긴 채팅에서 업로드가 커지지 않게)
async function buildRequest(init, obj) {
    const headers = new Headers((init && init.headers) || {});
    headers.delete('Content-Length');
    const json = JSON.stringify(obj);
    if (typeof CompressionStream !== 'undefined') {
        try {
            const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
            const buf = new Uint8Array(await new Response(stream).arrayBuffer());
            headers.set('Content-Encoding', 'gzip');
            return { ...init, headers, body: buf };
        } catch (e) { /* 아래 폴백 */ }
    }
    headers.delete('Content-Encoding');
    return { ...init, headers, body: json };
}

// 로그용: 채팅 메타데이터에 어떤 키/변수가 들어 있는지 (이름만, 값은 기록하지 않는다)
function metaSummary(body) {
    try {
        const md = body?.chat?.[0]?.chat_metadata || {};
        const out = { metaKeys: Object.keys(md).filter(k => k !== 'integrity').slice(0, 20) };
        if (md.variables && typeof md.variables === 'object') out.varNames = Object.keys(md.variables).slice(0, 20);
        return out;
    } catch (e) { return {}; }
}


// 플러그인의 /chat-diag?light=1 : 디스크 헤더의 slug 만 가볍게 확인한다. 플러그인이 없거나 실패하면 null.
async function lightDiag(rawFetch, body) {
    try {
        const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctl ? setTimeout(() => ctl.abort(), 2500) : null;
        const q = `light=1&avatar=${encodeURIComponent(body.avatar_url || '')}&file=${encodeURIComponent(body.file_name || '')}`;
        const r = await rawFetch(`/api/plugins/janitor/chat-diag?${q}`, { headers: stHeaders(), cache: 'no-cache', signal: ctl ? ctl.signal : undefined });
        if (timer) clearTimeout(timer);
        return r.ok ? await r.json() : null;
    } catch (e) { return null; }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// 저장 요청은 한 줄로 세운다: 한 번에 하나만 서버로 나가게 해서, 서버 쪽 "읽기 ↔ 원자적 교체" 겹침을 만들지 않는다.
let saveChain = Promise.resolve();
function enqueue(fn) {
    const run = saveChain.then(fn, fn);
    saveChain = run.catch(() => {});
    return run;
}

export function installChatGuard() {
    if (globalThis.__jaiChatGuardInstalled) return;
    globalThis.__jaiChatGuardInstalled = true;

    const rawFetch = globalThis.fetch.bind(globalThis);

    async function handleSave(input, init, stack) {
        const from = stack.slice(0, 5);

        // 사전 확인: 서버의 불안정한 검사 대신, 같은 내용(디스크 slug == 내 slug)을 우리가 먼저 확인한다.
        if (isHealEnabled() && preflightEnv()) {
            try {
                const pre = await decodeBody(init);
                if (pre && !pre.force) {
                    const d = await lightDiag(rawFetch, pre);
                    const mine = pre.chat?.[0]?.chat_metadata?.integrity;
                    if (d && d.exists && d.firstLineOk && d.headerIntegrity && d.headerIntegrity === mine) {
                        const t0 = Date.now();
                        const r = await rawFetch(input, await buildRequest(init, { ...pre, force: true }));
                        push({ kind: 'chat-save', status: r.status, ms: Date.now() - t0, mode: 'preflight-same-slug', tab: TAB_ID, ...peerSummary(), msgs: Array.isArray(pre.chat) ? pre.chat.length - 1 : undefined, ...metaSummary(pre), from });
                        return r;
                    }
                }
            } catch (e) { /* 사전 확인 실패 → 평소처럼 보낸다 */ }
        }

        const started = Date.now();
        const res = await rawFetch(input, init);
        if (res.status !== 400) {
            push({ kind: 'chat-save', status: res.status, ms: Date.now() - started, tab: TAB_ID, ...peerSummary(), from });
            return res;
        }

        // 400 이면 integrity 오류인지 확인 (원본 응답은 그대로 돌려줄 수 있게 clone 으로 읽는다)
        let isIntegrity = false;
        try { isIntegrity = (await res.clone().json())?.error === 'integrity'; } catch (e) { /* 무시 */ }
        if (!isIntegrity) { push({ kind: 'chat-save', status: 400 }); return res; }

        let body = null;
        try { body = await decodeBody(init); } catch (e) { /* 아래에서 처리 */ }
        const info = body ? {
            file: body.file_name,
            avatar: body.avatar_url,
            clientMsgs: Array.isArray(body.chat) ? body.chat.length - 1 : undefined,
            clientIntegrity: body.chat?.[0]?.chat_metadata?.integrity,
            force: !!body.force,
            ...metaSummary(body),
        } : { note: '요청 본문을 읽지 못함' };
        const where = { tab: TAB_ID, ...peerSummary(), from };

        if (!body || body.force || !isHealEnabled()) {
            push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: !body ? '본문 없음' : (body.force ? '이미 force' : '자동 복구 꺼짐'), ...where, ...info });
            return res;
        }

        try {
            const probe = await probeDisk(rawFetch, body);
            const serverDiag = await fetchServerDiag(rawFetch, body);

            // ① 디스크의 slug 가 내 slug 와 같은데 거부된 경우 = 일시적 실패.
            //    잃을 데이터가 없으니(같은 채팅 identity) 메시지 수와 상관없이 같은 요청을 그대로 다시 보낸다.
            if (probe.ok && probe.diskIntegrity && probe.diskIntegrity === info.clientIntegrity) {
                let last = null;
                for (const [i, wait] of [150, 600, 1500].entries()) {
                    await sleep(wait);
                    last = await rawFetch(input, init);
                    if (last.ok) {
                        rememberFlaky(body.file_name); // 이 환경에서는 이후 사전 확인을 한다(다음 새로고침 후에도 기억)
                        push({ kind: 'chat-save', status: last.status, error: 'integrity', healed: true, mode: 'retry-same-request', attempts: i + 1, diskMsgs: probe.diskMsgs, diskIntegrity: probe.diskIntegrity, serverDiag, ...where, ...info });
                        return last;
                    }
                    if (last.status !== 400) break;
                }
                push({ kind: 'chat-save', status: last ? last.status : 400, error: 'integrity', healed: false, why: '값이 같은데 재시도해도 거부됨', diskMsgs: probe.diskMsgs, diskIntegrity: probe.diskIntegrity, serverDiag, ...where, ...info });
                return res;
            }

            // ② 값이 다른 경우: 같은 파일에서 짧은 시간에 반복되면 "다른 쪽이 계속 쓰는 중"으로 보고 멈춘다.
            if (!healAllowed(body.file_name)) {
                push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: `최근 ${HEAL_WINDOW_MS / 1000}초 안에 ${HEAL_LIMIT}회 복구함 → 다른 쪽이 같은 파일을 계속 쓰고 있다고 판단하고 중단`, diskIntegrity: probe.diskIntegrity, serverDiag, ...where, ...info });
                try { globalThis.toastr?.error('같은 채팅 파일을 다른 곳(다른 탭/창/기기)에서도 계속 저장하고 있습니다. 한 곳만 남기고 닫은 뒤 새로고침하세요.', 'JanitorAI Importer', { timeOut: 20000 }); } catch (e) { /* 무시 */ }
                return res;
            }

            const check = isDisposable(probe);
            if (!check.ok) {
                push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: check.why, diskIntegrity: probe.diskIntegrity, serverDiag, ...where, ...info });
                return res; // 실제 대화가 있을 수 있음 → ST 의 원래 팝업에 맡긴다
            }

            // 강제 덮어쓰기 대신 "디스크 slug 에 맞춰서" 저장한다 → 상대가 있어도 같은 값으로 수렴한다.
            const adopt = typeof probe.diskIntegrity === 'string' && probe.diskIntegrity.length > 0;
            const newBody = JSON.parse(JSON.stringify(body));
            if (adopt) {
                if (!newBody.chat?.[0]) throw new Error('저장 본문에 헤더가 없음');
                newBody.chat[0].chat_metadata = { ...(newBody.chat[0].chat_metadata || {}), integrity: probe.diskIntegrity };
            } else {
                newBody.force = true; // 디스크에 slug 가 없으면 맞출 대상이 없으므로 강제 저장
            }

            const retry = await rawFetch(input, await buildRequest(init, newBody));
            noteHeal(body.file_name);
            push({ kind: 'chat-save', status: retry.status, error: 'integrity', healed: retry.ok, mode: adopt ? 'adopt-disk-slug' : 'force', diskMsgs: probe.diskMsgs, diskIntegrity: probe.diskIntegrity, serverDiag, ...where, ...info });
            if (retry.ok) {
                if (adopt) {
                    // 이 탭의 메모리 속 slug 도 맞춘다. (안 맞추면 다음 저장에서 또 같은 오류가 난다)
                    try {
                        const md = globalThis.SillyTavern?.getContext?.().chatMetadata;
                        if (md) md.integrity = probe.diskIntegrity;
                    } catch (e) { /* 무시 */ }
                }
                try { globalThis.toastr?.info('빈 새 채팅의 무결성 충돌을 자동으로 복구했습니다.', 'JanitorAI Importer'); } catch (e) { /* 무시 */ }
                return retry;
            }
        } catch (e) {
            push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: `복구 중 오류: ${e.message}`, ...where, ...info });
        }
        return res;
    }

    globalThis.fetch = async function (input, init) {
        const url = urlOf(input);
        const method = String((init && init.method) || (input && input.method) || 'GET').toUpperCase();

        // 캐릭터 카드 쓰기 결과도 기록한다 (ST 이슈 #6176: Windows 에서 카드 쓰기 실패가 200 으로 오는 경우 대비)
        if (method === 'POST' && CHAR_EDIT_RE.test(url)) {
            const started = Date.now();
            const res = await rawFetch(input, init);
            push({ kind: 'char-edit', url: url.split('?')[0], status: res.status, ms: Date.now() - started });
            return res;
        }

        if (method !== 'POST' || !SAVE_URL_RE.test(url)) return rawFetch(input, init);
        const stack = captureStack(); // 동기 구간에서 잡아야 ST 쪽 호출 경로가 남는다
        return enqueue(() => handleSave(input, init, stack));
    };

    startPresence();
    console.log('[JanitorAI-Enhanced-Importer] 채팅 저장 가드 설치됨 (저장 직렬화 + 무결성 오류 자동 복구)');
}
