// chat-guard.js — ST 1.19 "Chat integrity check failed" 대응 (프론트엔드)
//
// 하는 일 (두 가지, 둘 다 /api/chats/save 요청에만 관여한다):
//   1) 진단 로그: 채팅 저장 요청의 결과(상태코드/파일명/메시지 수)를 최근 60건 기억한다.
//      (오류가 났을 때 패널의 "저장 진단 로그 복사"로 그대로 붙여넣어 원인 분석에 쓴다)
//   2) 자동 복구: 서버가 'integrity' 오류로 저장을 거부했을 때, 디스크의 그 채팅 파일을 읽어 본다.
//        - 디스크 파일이 "인사말만 있는 새 채팅"(메시지 0~1개, 그것도 유저 메시지가 아님)이면
//          잃을 대화가 없으므로 force 로 한 번 더 저장해서 팝업/새로고침 없이 넘어간다.
//        - 그 밖의 경우(실제 대화가 있는 파일)는 아무것도 하지 않는다. → ST 가 원래대로
//          "OVERWRITE 를 입력하세요" 팝업을 띄운다. (데이터 보호 장치는 그대로 유지)
//   그 외 모든 요청은 그대로 통과시킨다.

const SAVE_URL_RE = /\/api\/chats\/save(?:\?|$)/;
const CHAR_EDIT_RE = /\/api\/characters\/(?:edit|edit-attribute|merge-attributes)(?:\?|$)/;
const HEAL_KEY = 'jai_autoheal_chat_integrity';
const MAX_LOG = 60;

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

// 디스크의 채팅이 "잃을 게 없는 새 채팅"인지 확인한다.
async function diskChatIsDisposable(rawFetch, body) {
    const r = await rawFetch('/api/chats/get', {
        method: 'POST',
        headers: stHeaders(),
        cache: 'no-cache',
        body: JSON.stringify({ ch_name: body.ch_name, file_name: body.file_name, avatar_url: body.avatar_url }),
    });
    if (!r.ok) return { ok: false, why: `chats/get HTTP ${r.status}` };
    const disk = await r.json();
    // [] 는 "파일 없음/비어 있음/읽을 수 없음"이 섞여 있어서 판단할 수 없다 → 복구하지 않음
    if (!Array.isArray(disk) || disk.length === 0) return { ok: false, why: 'disk 응답이 비어 있음' };
    const diskMsgs = disk.length - 1; // 첫 줄은 헤더
    if (diskMsgs > 1) return { ok: false, why: `디스크에 메시지 ${diskMsgs}개 (실제 대화로 판단)`, diskMsgs };
    if (diskMsgs === 1 && (disk[1]?.is_user === true)) return { ok: false, why: '디스크 메시지가 유저 메시지', diskMsgs };
    return { ok: true, diskMsgs };
}

export function installChatGuard() {
    if (globalThis.__jaiChatGuardInstalled) return;
    globalThis.__jaiChatGuardInstalled = true;

    const rawFetch = globalThis.fetch.bind(globalThis);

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

        const started = Date.now();
        const res = await rawFetch(input, init);
        if (res.status !== 400) {
            push({ kind: 'chat-save', status: res.status, ms: Date.now() - started });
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
        } : { note: '요청 본문을 읽지 못함' };

        if (!body || body.force || !isHealEnabled()) {
            push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: !body ? '본문 없음' : (body.force ? '이미 force' : '자동 복구 꺼짐'), ...info });
            return res;
        }

        try {
            const check = await diskChatIsDisposable(rawFetch, body);
            if (!check.ok) {
                push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: check.why, ...info });
                return res; // 실제 대화가 있을 수 있음 → ST 의 원래 팝업에 맡긴다
            }

            const headers = new Headers((init && init.headers) || {});
            headers.delete('Content-Encoding');
            headers.delete('Content-Length');
            const retry = await rawFetch(input, { ...init, headers, body: JSON.stringify({ ...body, force: true }) });
            push({ kind: 'chat-save', status: retry.status, error: 'integrity', healed: retry.ok, diskMsgs: check.diskMsgs, ...info });
            if (retry.ok) {
                try { globalThis.toastr?.info('빈 새 채팅의 무결성 충돌을 자동으로 복구했습니다.', 'JanitorAI Importer'); } catch (e) { /* 무시 */ }
                return retry;
            }
        } catch (e) {
            push({ kind: 'chat-save', status: 400, error: 'integrity', healed: false, why: `복구 중 오류: ${e.message}`, ...info });
        }
        return res;
    };

    console.log('[JanitorAI-Enhanced-Importer] 채팅 저장 가드 설치됨 (빈 새 채팅의 무결성 충돌만 자동 복구)');
}
