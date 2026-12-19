// 위치: SillyTavern/plugins/janitor.js  (PC 버전: 기존 janitor.js를 이 파일로 그대로 교체)
// 참고: sharp가 설치돼 있으면 sharp로, 없으면 SillyTavern 내장 jimp(WASM)로 아바타를 변환한다.
const fs   = require('fs');
const path = require('path');
const info = { id: 'janitor', name: 'JanitorAI Proxy', description: 'JannyAI 우회 추출 백엔드' };

// ── 설정 (SillyTavern 확장 패널에서 켜고 끈다) ─────────────────────────
// 패널이 /api/plugins/janitor/settings 로 저장하고, 가져올 때마다 여기서 읽는다.
const SETTINGS_FILE = path.join(__dirname, 'janitor-settings.json');
const DEFAULT_SETTINGS = {
    onlySheet: true,   // 사담 다 빼고 "그리팅 + 캐릭터 시트"만 가져오기
    precreateChat: true, // 가져올 때 첫 채팅 파일을 미리 만들어 둔다 (ST 1.19 '채팅 무결성 오류' 회피)
    verboseLog: false,   // 서버 콘솔에 상세 로그(DEBUG, 단계별 진행)를 모두 보여줄지. 기본은 가져오기 1건당 한 줄 요약만.
};
function loadSettings() {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch (e) { /* 기본값 */ }
    return {
        onlySheet: typeof saved.onlySheet === 'boolean' ? saved.onlySheet : DEFAULT_SETTINGS.onlySheet,
        precreateChat: typeof saved.precreateChat === 'boolean' ? saved.precreateChat : DEFAULT_SETTINGS.precreateChat,
        verboseLog: typeof saved.verboseLog === 'boolean' ? saved.verboseLog : DEFAULT_SETTINGS.verboseLog,
        // 아래 셋은 패널에서 고르지 않고 항상 켜져 있다.
        cleanName: true,
        pronounMacros: true,
        removeCredit: true,
    };
}
function saveSettings(patchObj) {
    const cur = loadSettings();
    const next = { onlySheet: cur.onlySheet, precreateChat: cur.precreateChat, verboseLog: cur.verboseLog };
    if (typeof patchObj?.verboseLog === 'boolean') next.verboseLog = patchObj.verboseLog;
    if (typeof patchObj?.onlySheet === 'boolean') next.onlySheet = patchObj.onlySheet;
    if (typeof patchObj?.precreateChat === 'boolean') next.precreateChat = patchObj.precreateChat;
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2));
    return loadSettings();
}

// 상세 로그: 패널의 '서버 로그 자세히 보기'를 켰거나 환경변수 JANITOR_VERBOSE=1 일 때만 출력한다.
function dlog(...args) {
    try { if (loadSettings().verboseLog || process.env.JANITOR_VERBOSE === '1') console.log(...args); } catch (e) { /* 무시 */ }
}

// ── 캐릭터 이름 읽어오기 ─────────────────────────────────────────
// 재니터 제목은 제작자 마음대로라서 제목보다 "캐릭터 시트에 적힌 이름"을 먼저 본다.
//   시트에 "Name: Rhodes Hale" 같은 줄이 있으면 그 이름
//   없으면 제목의 "이름 | 설정" 구분자(|, ||, ×, " - ") 앞 덩어리 (풀네임 유지)
//   그것도 없으면 짧은 제목 → 재니터 이름(chat_name) → 장식 기호(✰ ★ ♡ ...) 앞 덩어리 → 제목
// 이름은 풀네임이 아니라 첫 이름만 쓰고(Ares Darkh → Ares), "Rhodes" 처럼 첫 글자만 대문자로 맞춘다. (전부 대문자/전부 소문자인 단어만. McDonald 같은 건 그대로)
const NAME_SEP_STRONG = /\s*(?:\|+|｜+|×|✕)\s*|\s[-–—]\s/;
const NAME_SEP_DECOR  = /\s*[✰★☆✦✧♡♥❤❥☾☽✿❀♪♫]+\s*/u;

function normalizeNameCase(s) {
    return String(s || '').trim().split(/(\s+)/).map((w) => {
        const letters = w.replace(/[^\p{L}]/gu, '');
        if (letters.length < 2) return w;                                   // "I", 기호, 공백
        if (w !== w.toUpperCase() && w !== w.toLowerCase()) return w;       // 섞여 있으면 그대로
        return w.toLowerCase().replace(/(^|['’-])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    }).join('');
}

// "new chapter RHODES" → "RHODES" : 맨 앞의 소문자 꾸밈말을 떼고 이름다운 부분만 남긴다.
function dropLeadingLowercaseWords(chunk) {
    const w = chunk.trim().split(/\s+/);
    while (w.length > 1 && /^\p{Ll}/u.test(w[0]) && w.slice(1).some(x => /^\p{Lu}/u.test(x))) w.shift();
    return w.join(' ');
}

// 풀네임이 아니라 이름만: "Ares Darkh" → "Ares". (다인캐 "Arthur & Gunnar" 는 finish() 에서 멤버별로 처리)
// (Dr. / Mr. / Lord 같은 호칭은 뒤 단어까지 붙여 둔다: "Dr. Strange")
const HONORIFIC_RE = /^(?:dr|mr|mrs|ms|miss|prof|sir|lord|lady|dame|capt|captain|det|detective|officer|coach)\.?$/i;
// 다인캐: "Arthur & Gunnar" 처럼 이름 여러 개가 & / + / and 로 묶여 있으면 하나의 이름으로 본다.
const MULTI_SPLIT = /\s*(?:&|＆|\+|\band\b|\bund\b)\s*/i;
function splitMulti(s) {
    const parts = String(s || '').split(MULTI_SPLIT).map(x => x.trim()).filter(Boolean);
    if (parts.length < 2 || parts.length > 4) return null;
    if (!parts.every(x => x.split(/\s+/).length <= 3 && /\p{L}/u.test(x))) return null;
    return parts;
}
// 제목 어딘가에 들어 있는 "Name & Name" 덩어리를 찾는다. (대문자로 시작하는 1~2단어 이름 두 개)
const MULTI_IN_TITLE = /(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)?)\s*(?:&|＆|\+)\s*(\p{Lu}[\p{L}'’-]*(?:\s+\p{Lu}[\p{L}'’-]*)?)/u;

function firstNameOnly(s) {
    const w = String(s || '').trim().split(/\s+/).filter(Boolean);
    if (!w.length) return '';
    let out = w[0];
    if (HONORIFIC_RE.test(out) && w[1]) out += ' ' + w[1];
    return out.replace(/[,;:&]+$/, '');
}

function nameFromSheet(text) {
    const head = String(text || '').slice(0, 6000);
    const m = head.match(/^[ \t>#*_\-\[<]*(?:full[ \t]*name|character[ \t]*name|name|이름)[ \t*_\]>]*[:：=\-–—][ \t*_]*([^\n,(（\[\]/|;{}]{2,40})/im);
    if (!m) return '';
    const v = m[1].replace(/["“][^"”]*["”]/g, ' ').replace(/[*_"“”]+/g, '').replace(/[.。]+$/, '').replace(/\s+/g, ' ').trim();
    if (!v || v.includes('{{') || v.split(/\s+/).length > 5) return '';
    return v;
}

function resolveCharName(title, chatName, sheetText) {
    const t = String(title || '').trim();
    if (!t || !loadSettings().cleanName) return t;
    const c = String(chatName || '').trim();
    const words = (s) => s.split(/\s+/).filter(Boolean).length;
    // 다인캐("Arthur & Gunnar")는 멤버마다 첫 이름만 남기고 " & "로 이어 붙인다. 한 명이면 첫 이름만.
    const finish = (s) => {
        const multi = splitMulti(s);
        if (multi) return multi.map(x => firstNameOnly(normalizeNameCase(x))).filter(Boolean).join(' & ') || t;
        return firstNameOnly(normalizeNameCase(s)) || t;
    };

    const sheetName = nameFromSheet(sheetText);
    // ⓪ 다인캐: 재니터 채팅 이름이 이미 "A & B" 이거나, (| 같은 강한 구분자가 없는) 제목 안에 "A & B" 가 있고
    //    시트/채팅 이름이 그 멤버 중 하나면 합쳐서 유지한다. (예: "Not Your Birthday Party ✰ Arthur & Gunnar" → "Arthur & Gunnar")
    if (splitMulti(c)) return finish(c);
    if (!NAME_SEP_STRONG.test(t)) {
        const m = t.match(MULTI_IN_TITLE);
        if (m) {
            const hint = (sheetName || c || '').split(/\s+/)[0].toLowerCase();
            if (!hint || `${m[1]} ${m[2]}`.toLowerCase().includes(hint)) return finish(`${m[1]} & ${m[2]}`);
        }
    }
    // ① 시트의 Name: 줄
    if (sheetName) return finish(sheetName);
    // ② 제목의 이름 | 설정 구분자
    if (NAME_SEP_STRONG.test(t)) {
        const first = dropLeadingLowercaseWords(t.split(NAME_SEP_STRONG)[0]);
        if (first) return finish(first);
    }
    // ③ 짧고 평범한 제목
    if (words(t) <= 3 && !NAME_SEP_DECOR.test(t)) return finish(t);
    // ④ 재니터 이름(chat_name)
    if (c) return finish(c);
    // ⑤ 장식 기호 앞 덩어리
    if (NAME_SEP_DECOR.test(t)) {
        const first = t.split(NAME_SEP_DECOR)[0].trim();
        if (first) return finish(first);
    }
    return finish(t);
}

// ── "사담 빼고 그리팅 + 캐릭터 시트만" ───────────────────────────
// 체크하면 ST 고급 정의의 제작자 / 제작자의 메모 / 캐릭터 버전 / 포함할 태그를 비우고,
// 재니터 공개 소개글(ST에서 "성격 요약" 칸에 들어가던 것)도 비운다.
// 남는 것: 캐릭터 설명(시트), 첫 인사말·대체 인사말, 시나리오, 예시 대화.
function stripToSheet(card, { blankPersonality = false } = {}) {
    const d = card && card.data;
    if (!d || !loadSettings().onlySheet) return;
    const blank = (v) => typeof v !== 'string' || !v.trim();
    d.creator = '';
    d.character_version = '';
    d.tags = [];
    // 정의가 비공개인 캐릭터는 공개 소개글이 제작자 메모에만 들어 있다. 그때는 지우면 남는 게 없으니 둔다.
    const definitionEmpty = blank(d.description) && blank(d.first_mes);
    if (!definitionEmpty) d.creator_notes = '';
    if (blankPersonality && !definitionEmpty) d.personality = '';
    dlog('[Janitor] 사담 제거: 제작자·메모·버전·태그' + (blankPersonality && !definitionEmpty ? '·성격 요약' : '') + ' 비움');
}

// ST 가 카드를 직접 가져올 때 넣어 주는 값. 카드에 고정해 두면 첫 채팅 파일 이름이 매번 바뀌지 않는다.
function humanizedDateTime(ts = Date.now()) {
    const d = new Date(ts);
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}@${p(d.getHours())}h${p(d.getMinutes())}m${p(d.getSeconds())}s${p(d.getMilliseconds(), 3)}ms`;
}

// ── CRC32 ────────────────────────────────────────────────────────
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = (c >>> 8) ^ CRC_TABLE[(c ^ buf[i]) & 0xFF];
    return (c ^ 0xFFFFFFFF) >>> 0;
}

// ── PNG tEXt 청크 생성 ───────────────────────────────────────────
function makeTEXtChunk(keyword, text) {
    const typeTag = Buffer.from('tEXt');
    const data    = Buffer.concat([Buffer.from(keyword, 'latin1'), Buffer.from([0x00]), Buffer.from(text, 'latin1')]);
    const lenBuf  = Buffer.alloc(4); lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf  = Buffer.alloc(4); crcBuf.writeUInt32BE(crc32(Buffer.concat([typeTag, data])), 0);
    return Buffer.concat([lenBuf, typeTag, data, crcBuf]);
}

// ── PNG 청크 읽기 ────────────────────────────────────────────────
function readAllChunks(pngBuf) {
    const result = [];
    let offset = 8;
    while (offset + 12 <= pngBuf.length) {
        const len  = pngBuf.readUInt32BE(offset);
        const type = pngBuf.slice(offset + 4, offset + 8).toString('ascii');
        const data = pngBuf.slice(offset + 8, offset + 8 + len);
        result.push({ type, len, data, offset });
        if (type === 'IEND') break;
        offset += 12 + len;
    }
    return result;
}

// ── PNG 재조립: 기존 tEXt 청크 교체 + IEND 직전 삽입 ────────────
function rebuildPng(pngBuf, textChunks) {
    const chunks = readAllChunks(pngBuf);
    const replaceKeys = new Set(Object.keys(textChunks));
    const parts = [pngBuf.slice(0, 8)]; // PNG 시그니처

    for (const chunk of chunks) {
        if (chunk.type === 'IEND') {
            // 새 tEXt 청크들을 IEND 직전에 삽입
            for (const [kw, val] of Object.entries(textChunks)) {
                parts.push(makeTEXtChunk(kw, val));
            }
            parts.push(pngBuf.slice(chunk.offset)); // IEND 포함 나머지
            break;
        }
        // 교체 대상 tEXt 청크는 건너뜀
        if (chunk.type === 'tEXt') {
            const nullIdx = chunk.data.indexOf(0x00);
            if (nullIdx !== -1) {
                const kw = chunk.data.slice(0, nullIdx).toString('latin1');
                if (replaceKeys.has(kw)) continue;
            }
        }
        parts.push(pngBuf.slice(chunk.offset, chunk.offset + 12 + chunk.len));
    }
    return Buffer.concat(parts);
}

// ── PNG에서 chara 카드 JSON 읽기 ─────────────────────────────────
// ccv3와 chara 둘 다 읽어서, alternate_greetings가 더 많이 들어있는
// (=더 완전한) 쪽을 우선 사용한다. v3 스펙은 chara에 V2 호환용 축약본을
// 넣고 ccv3에 멀티그리팅 등 전체 데이터를 넣는 경우가 흔하다.
function readCharaCard(pngBuf) {
    const chunks = readAllChunks(pngBuf);
    let charaCard = null;
    let ccv3Card  = null;

    for (const chunk of chunks) {
        if (chunk.type !== 'tEXt') continue;
        const nullIdx = chunk.data.indexOf(0x00);
        if (nullIdx === -1) continue;
        const kw = chunk.data.slice(0, nullIdx).toString('latin1');
        if (kw !== 'chara' && kw !== 'ccv3') continue;
        try {
            const val = chunk.data.slice(nullIdx + 1).toString('latin1');
            const parsed = JSON.parse(Buffer.from(val, 'base64').toString('utf8'));
            if (kw === 'chara') charaCard = parsed;
            else ccv3Card = parsed;
        } catch(e) { /* 해당 청크 건너뜀 */ }
    }

    const agCount = (c) => {
        const ag = c?.data?.alternate_greetings || c?.alternate_greetings || [];
        return Array.isArray(ag) ? ag.length : 0;
    };

    if (ccv3Card && agCount(ccv3Card) >= agCount(charaCard)) {
        dlog(`[Janitor][DEBUG] ccv3 청크 사용 (alternate_greetings ${agCount(ccv3Card)}개, chara청크는 ${agCount(charaCard)}개)`);
        return ccv3Card;
    }
    if (charaCard) {
        dlog(`[Janitor][DEBUG] chara 청크 사용 (alternate_greetings ${agCount(charaCard)}개)`);
        return charaCard;
    }
    return null;
}

// ── V3 카드 → V2 카드 변환 (ST 1.18 호환) ───────────────────────
// ST의 /api/characters/import는 spec_version 2.0만 받음.
// JannyAI/datacat이 V3 스펙이나 camelCase 변형 필드를 줄 수 있어 항상 정규화한다.
function toV2Card(card) {
    if (!card) return null;
    // 표준 chara_card_v2이면서 snake_case data 필드가 실제로 존재할 때만 그대로 반환
    if ((card.spec === 'chara_card_v2' || card.spec_version === '2.0') && card.data && 'first_mes' in card.data) {
        return card;
    }

    const d = card.data || {};
    const pick = (...vals) => {
        for (const v of vals) if (v !== undefined && v !== null) return v;
        return undefined;
    };

    const v2 = {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: {
            name:                       pick(d.name, card.name, d.characterName, card.characterName)               || '',
            description:                pick(d.description, card.description, d.rawDescription, card.rawDescription) || '',
            personality:                pick(d.personality, card.personality)                                       || '',
            scenario:                   pick(d.scenario, card.scenario)                                             || '',
            first_mes:                  pick(d.first_mes, card.first_mes, d.firstMessage, card.firstMessage)        || '',
            mes_example:                pick(d.mes_example, card.mes_example, d.exampleDialogs, card.exampleDialogs) || '',
            creator_notes:              pick(d.creator_notes, card.creatorcomment, d.creatorNotes, card.creatorNotes) || '',
            system_prompt:              pick(d.system_prompt, card.systemPrompt)                                     || '',
            post_history_instructions:  pick(d.post_history_instructions, card.postHistoryInstructions)             || '',
            tags:                       pick(d.tags, card.tags, d.customTags, card.customTags)                      || [],
            creator:                    pick(d.creator, card.creator, d.creatorName, card.creatorName)              || '',
            character_version:         pick(d.character_version, card.characterVersion)                            || '',
            alternate_greetings:        pick(d.alternate_greetings, card.alternate_greetings, d.altGreetings, card.altGreetings) || [],
            character_book:             pick(d.character_book, card.character_book)                                 || null,
            extensions:                 pick(d.extensions, card.extensions)                                         || {},
        }
    };
    // null인 character_book은 제거
    if (!v2.data.character_book) delete v2.data.character_book;
    return v2;
}

// ── 공통 브라우저 헤더 ───────────────────────────────────────────
const BROWSER_HEADERS = {
    'User-Agent':         'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    'Accept':             'application/json, text/plain, */*',
    'Accept-Language':    'en-US,en;q=0.9',
    'Origin':             'https://janitorai.com',
    'Referer':            'https://janitorai.com/',
    'sec-ch-ua':          '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
    'sec-ch-ua-mobile':   '?0',
    'sec-ch-ua-platform': '"Windows"',
    'Sec-Fetch-Dest':     'empty',
    'Sec-Fetch-Mode':     'cors',
    'Sec-Fetch-Site':     'same-site',
};

// ── HTML 태그 제거 (description/personality 등에 <p> 등이 섞여 옴) ──
function stripHtml(s) {
    return String(s || '').replace(/<[^>]*>/g, '').trim();
}

// ── JanitorAI 자동 크레딧 문구 제거 ───────────────────────────────
// 재니터가 캐릭터 텍스트 끝에 붙이는 "created by 제작자 2026© on janitorai.com" 줄을
// 설명/성격/시나리오/첫 인사말/대체 인사말에서 지운다. (제작자 이름은 제작자 메모에
// "JanitorAI 원작자: 이름" 으로 따로 남기므로 정보는 사라지지 않는다.)
// 지우고 싶지 않으면 아래 값을 false 로 바꾸면 된다.
const STRIP_JANITOR_CREDIT = true;
const CREDIT_TEST_RE = /created\s+by\b[^\n]{0,80}?\bon\s+(?:janitorai|jani)\.com/i;
const CREDIT_RE      = /[ \t]*created\s+by\b[^\n]{0,80}?\bon\s+(?:janitorai|jani)\.com\.?[ \t]*/gi;

function cleanCredit(s) {
    if (typeof s !== 'string' || !CREDIT_TEST_RE.test(s)) return { text: s, n: 0 };
    let n = 0;
    const text = s.replace(CREDIT_RE, () => { n++; return ''; })
        .replace(/[ \t]+$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { text, n };
}

function stripJanitorCredit(card) {
    if (!STRIP_JANITOR_CREDIT || !loadSettings().removeCredit || !card || !card.data) return;
    const d = card.data;
    let total = 0;
    const where = [];
    for (const k of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions']) {
        const r = cleanCredit(d[k]);
        if (r.n) { d[k] = r.text; total += r.n; where.push(`${k}×${r.n}`); }
    }
    if (Array.isArray(d.alternate_greetings)) {
        d.alternate_greetings = d.alternate_greetings.map((g, i) => {
            const r = cleanCredit(g);
            if (r.n) { total += r.n; where.push(`alternate_greetings[${i}]×${r.n}`); }
            return r.text;
        });
    }
    if (total) dlog(`[Janitor] 재니터 크레딧 문구 ${total}곳 제거 (${where.join(', ')})`);
}

// ── 첫 인사말(first_mes) 중복 제거 ───────────────────────────────────
// JanitorAI/외부 저장본(datacat·JannyAI)은 대체 인사말 배열에 첫 인사말을 또 넣어 주는 경우가 있다.
// 그대로 ST에 넣으면 첫 인사말이 스와이프 첫 칸과 두 번째 칸에 똑같이 두 번 나온다.
// first_mes와 같은 내용, 그리고 대체 인사말끼리 겹치는 항목을 제거한다. (공백/줄바꿈 차이는 무시)
const DEDUPE_GREETINGS = true;
const normGreeting = (s) => String(s ?? '').replace(/\r\n?/g, '\n').replace(/\s+/g, ' ').trim();

function dedupeGreetings(card) {
    if (!DEDUPE_GREETINGS || !card || !card.data || !Array.isArray(card.data.alternate_greetings)) return;
    const d = card.data;
    const seen = new Set();
    const first = normGreeting(d.first_mes);
    if (first) seen.add(first);
    const before = d.alternate_greetings.length;
    d.alternate_greetings = d.alternate_greetings.filter((g) => {
        const k = normGreeting(g);
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
    const removed = before - d.alternate_greetings.length;
    if (removed) dlog(`[Janitor] 중복/빈 인사말 ${removed}개 제거 (대체 인사말 ${before} → ${d.alternate_greetings.length}개)`);
}

// ── {{obj}} / {{sub}} / {{poss}} → {{user}} 치환 ─────────────────────
// 재니터 카드에는 유저 대명사 매크로({{sub}} {{obj}} {{poss}})가 들어 있는 경우가 있는데,
// ST에는 이 매크로가 없어 그대로 글자로 노출된다. 가져올 때 {{sub}} {{obj}}는 {{user}}로,
// 소유격인 {{poss}}는 {{user}}'s 로 바꾼다. (대소문자/공백 변형 {{ Obj }} {{SUB}} 도 처리)
// 카드의 모든 텍스트 칸과 로어북 엔트리 내용에 적용된다. 확장 패널에서 끌 수 있다.
const PRONOUN_MACRO_TEST_RE = /\{\{\s*(?:obj|sub|poss)\s*\}\}/i;
const PRONOUN_MACRO_RE      = /\{\{\s*(?:obj|sub|poss)\s*\}\}/gi;

function replacePronounMacrosIn(s) {
    if (typeof s !== 'string' || !PRONOUN_MACRO_TEST_RE.test(s)) return { text: s, n: 0 };
    let n = 0;
    const text = s.replace(PRONOUN_MACRO_RE, (m) => {
        n++;
        return /poss/i.test(m) ? "{{user}}'s" : '{{user}}';
    });
    return { text, n };
}

function replacePronounMacros(card) {
    if (!loadSettings().pronounMacros || !card || !card.data) return;
    const d = card.data;
    let total = 0;
    const where = [];
    for (const k of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'system_prompt', 'post_history_instructions']) {
        const r = replacePronounMacrosIn(d[k]);
        if (r.n) { d[k] = r.text; total += r.n; where.push(`${k}×${r.n}`); }
    }
    if (Array.isArray(d.alternate_greetings)) {
        d.alternate_greetings = d.alternate_greetings.map((g, i) => {
            const r = replacePronounMacrosIn(g);
            if (r.n) { total += r.n; where.push(`alternate_greetings[${i}]×${r.n}`); }
            return r.text;
        });
    }
    if (total) dlog(`[Janitor] {{obj}}/{{sub}}→{{user}}, {{poss}}→{{user}}'s 치환 ${total}곳 (${where.join(', ')})`);
}

// ── 첫 채팅 파일 미리 만들기 ─────────────────────────────────────────
// ST 1.19 는 캐릭터를 처음 열 때 채팅 파일이 없으면 클라이언트에서 "새 채팅"을 즉석에서 만들고
// (무결성 slug 를 새로 발급해 저장) 그 사이에 저장이 겹치면 "Chat integrity check failed" 가 날 수 있다.
// 가져올 때 첫 채팅 파일(인사말 1개 + 대체 인사말은 스와이프)을 우리가 먼저 만들어 두면
// ST 는 "이미 있는 채팅"을 불러오기만 하므로 그 경쟁 구간이 사라진다.
// 파일 형식은 ST 1.19 의 getFirstMessage()/saveChat() 이 만드는 것과 같게 맞췄다. (이미 있는 파일은 건드리지 않는다)
function buildFirstChatLines(card) {
    const d = card && card.data;
    if (!d) return null;
    const name = d.name || 'Character';
    const firstMes = typeof d.first_mes === 'string' ? d.first_mes : '';
    const alts = Array.isArray(d.alternate_greetings) ? d.alternate_greetings.filter(g => typeof g === 'string') : [];
    const now = new Date().toISOString();

    const message = { name, is_user: false, is_system: false, send_date: now, mes: firstMes, extra: {} };
    if (alts.length > 0) {
        const swipes = [message.mes, ...alts];
        if (!message.mes) { swipes.shift(); message.mes = swipes[0]; }
        message.swipe_id = 0;
        message.swipes = swipes;
        message.swipe_info = swipes.map(() => ({ send_date: now, gen_started: undefined, gen_finished: undefined, extra: {} }));
    }
    if (!message.mes) return null; // 인사말이 하나도 없으면 ST 가 빈 채팅으로 시작하므로 만들 게 없다

    const header = {
        chat_metadata: { integrity: require('crypto').randomUUID() },
        user_name: 'unused',
        character_name: 'unused',
    };
    return [header, message].map(o => JSON.stringify(o)).join('\n');
}

function precreateChatFile(req, card, avatarFileName) {
    const chatsDir = req.user?.directories?.chats;
    if (!chatsDir) throw new Error('chats 폴더 경로를 찾을 수 없음');
    if (!card || !card.chat) throw new Error('카드에 chat 이름이 없음');
    const body = buildFirstChatLines(card);
    if (!body) return null;
    const dir = path.join(chatsDir, String(avatarFileName).replace(/\.png$/i, ''));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    // ST 서버는 chat 파일명을 sanitize-filename 으로 거른다(save/get 모두). 같은 결과가 되도록 같은 모듈을 쓰고,
    // 모듈을 못 찾으면 금지 문자를 지우는 방식으로 근사한다.
    let safeChat;
    try { safeChat = require('sanitize-filename')(String(card.chat)); }
    catch (e) { safeChat = String(card.chat).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').replace(/[. ]+$/, '').slice(0, 200); }
    if (!safeChat) return null;
    const file = path.join(dir, `${safeChat}.jsonl`);
    if (fs.existsSync(file)) return null; // 이미 있으면 그대로 둔다
    fs.writeFileSync(file, body, { encoding: 'utf8', flag: 'wx' });
    return path.basename(file);
}

function init(router) {
    console.log("[Janitor] 🟢 플러그인 로드 완료");

    // 0-A. 네이티브 JanitorAI 캐릭터 데이터 → V2 카드 변환
    // 주의: 이 API(hampter/characters/{uuid})는 Cloudflare 봇 감지가 걸려 있어
    // 서버(Node fetch)에서 직접 호출하면 토큰이 맞아도 403이 뜬다. 그래서 이 데이터는
    // 프론트엔드(index.js, 실제 브라우저)에서 이미 fetch해온 것을 그대로 받아 변환만 한다.
    // 대부분의 제작자가 비워두므로 기본값(빈 문자열/배열)만 채운다.
    // ── 네이티브 응답을 읽기 위한 도우미 ─────────────────────────
    // JanitorAI 응답의 필드명이 바뀌거나 한 겹 감싸져 와도 최대한 찾아낸다.
    const isBlank = (v) => v === undefined || v === null
        || (typeof v === 'string' && !v.trim())
        || (Array.isArray(v) && v.length === 0)
        || (typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0);

    function firstText(obj, names) {
        for (const n of names) {
            const v = obj?.[n];
            if (typeof v === 'string' && v.trim()) return v;
        }
        return '';
    }

    function unwrapNative(apiData) {
        if (apiData && (apiData.name || apiData.chat_name)) return apiData;
        for (const k of ['character', 'data', 'bot', 'result']) {
            const inner = apiData?.[k];
            if (inner && typeof inner === 'object' && (inner.name || inner.chat_name)) return inner;
        }
        return apiData || {};
    }

    function pickGreetings(src) {
        for (const n of ['alternate_greetings', 'alt_greetings', 'alternateGreetings', 'first_messages', 'greetings']) {
            const v = src?.[n];
            if (!Array.isArray(v)) continue;
            const out = v.map(x => typeof x === 'string' ? x : (x?.text ?? x?.message ?? x?.content ?? ''))
                         .map(stripHtml).filter(Boolean);
            if (out.length) return out;
        }
        return [];
    }

    function nativeToV2Card(apiData) {
        const src = unwrapNative(apiData);

        // 진단용: 실제로 어떤 필드가 얼마나 채워져 왔는지 Termux 콘솔에 남긴다.
        const lens = {};
        for (const k of Object.keys(src)) {
            const v = src[k];
            lens[k] = typeof v === 'string' ? v.length : (Array.isArray(v) ? `[${v.length}]` : typeof v);
        }
        dlog('[Janitor][DEBUG] 네이티브 응답 필드(길이):', JSON.stringify(lens));

        // 주의: JanitorAI 네이티브 API는 description/personality 필드의 내용물이
        // ST가 기대하는 것과 반대로 들어있다(description에 실제 성격/서사가,
        // personality에 세팅 문구가 들어있는 경우가 확인됨). 그래서 교차 매핑한다.
        // 단, personality 쪽이 비어 있으면 description을 ST 설명칸에 넣어 설명칸이 비지 않게 한다.
        const jPersonality = stripHtml(firstText(src, ['personality']));
        const jDescription = stripHtml(firstText(src, ['description']));
        const jScenario    = stripHtml(firstText(src, ['scenario']));
        const jFirst       = stripHtml(firstText(src, ['first_message', 'firstMessage', 'first_mes', 'greeting', 'initial_message']));
        const jExample     = stripHtml(firstText(src, ['example_dialogs', 'exampleDialogs', 'mes_example', 'example_dialogues']));

        // 정의 비공개(character definition is hidden) 판별:
        // 성격/시나리오/첫 인사말/예시 대화가 전부 비어 있고 공개 설명(description)만 있는 경우.
        // 이때 description은 "정의"가 아니라 작가가 공개 페이지에 쓴 소개글(제작자 메모)이므로,
        // ST의 캐릭터 설명칸이 아니라 제작자 메모(creator_notes)로 보낸다.
        // (설명칸을 비워 둬야 아래 외부 저장본(datacat/JannyAI) 보충도 정상 발동한다.)
        const definitionHidden = !jPersonality && !jScenario && !jFirst && !jExample;

        // 비어 있는 이유를 가려내기 위한 진단: 사이트가 보내준 공개/제한 플래그의 실제 값을 남긴다.
        dlog('[Janitor][DEBUG] 플래그:', ['showdefinition', 'showDefinitionOverride', 'is_nsfw', 'is_explicit_for_anon', 'is_public'].map(k => `${k}=${src[k]}`).join(', '));
        if (definitionHidden) {
            console.log(src.showdefinition === false
                ? '[Janitor] 판정: showdefinition=false → 작가가 정의 공개를 꺼 둔 캐릭터로 보입니다. 사이트가 정의를 내려주지 않아 가져올 수 없습니다.'
                : '[Janitor] 판정: 정의가 비어 있는데 비공개 설정(showdefinition=false)은 아닙니다 → JanitorAI 로그인/토큰 상태를 확인하세요. (로그인한 상태에서 토큰을 새로 복사)');
        }

        const creatorName = src.creator_name || src.creatorName || '';
        const creatorLine = creatorName ? `JanitorAI 원작자: ${creatorName}` : '';
        const creatorNotes = (definitionHidden && jDescription)
            ? [creatorLine, jDescription].filter(Boolean).join('\n\n')
            : creatorLine;
        return {
            spec: 'chara_card_v2',
            spec_version: '2.0',
            data: {
                name:                       src.name || src.chat_name || '',
                description:                definitionHidden ? '' : (jPersonality || jDescription),
                personality:                (!definitionHidden && jPersonality) ? jDescription : '',
                scenario:                   jScenario,
                first_mes:                  jFirst,
                mes_example:                jExample,
                creator_notes:              creatorNotes,
                system_prompt:              '',
                post_history_instructions:  '',
                tags:                       src.custom_tags || src.tags || [],
                creator:                    creatorName,
                character_version:          '',
                alternate_greetings:        pickGreetings(src),
                character_book:             null,
                extensions:                 {},
            }
        };
    }

    // ── 이미지 → PNG 변환 ─────────────────────────────────────────
    // 1순위: sharp (깔려 있으면 빠름. 단, Termux/안드로이드에선 설치가 거의 안 됨)
    // 2순위: ST가 이미 갖고 있는 jimp(WASM). 순수 JS/WASM이라 폰(Termux)에서도 추가 설치 없이 동작.
    const PNG_SIG = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    let _jimpPromise = null;
    function getJimp() {
        if (!_jimpPromise) {
            _jimpPromise = (async () => {
                const { createJimp } = await import('@jimp/core');
                const formats = [
                    (await import('@jimp/wasm-webp')).default,
                    (await import('@jimp/wasm-png')).default,
                ];
                try { formats.push((await import('@jimp/wasm-jpeg')).default); } catch (e) { /* jpeg 없으면 생략 */ }
                return createJimp({ formats });
            })();
            _jimpPromise.catch(() => { _jimpPromise = null; });
        }
        return _jimpPromise;
    }

    async function toPngBuffer(inputBuf) {
        // 이미 PNG면 변환 불필요
        if (inputBuf.length > 8 && inputBuf.subarray(0, 8).equals(PNG_SIG)) return inputBuf;

        try {
            const sharp = require('sharp');
            return await sharp(inputBuf).png().toBuffer();
        } catch (e) {
            console.log(`[Janitor] sharp 사용 불가(${e.code || e.message}) → ST 내장 jimp(WASM)로 변환합니다.`);
        }

        try {
            const Jimp = await getJimp();
            const img  = await Jimp.read(inputBuf);
            return await img.getBuffer('image/png');
        } catch (e) {
            throw new Error(`이미지를 PNG로 변환하지 못했습니다 (${e.message}). 움직이는 webp 아바타이거나 ST 버전이 너무 낮을 수 있습니다(1.13+ 권장).`);
        }
    }

    async function fetchAvatarAsPng(avatarFileName) {
        if (!avatarFileName) throw new Error('네이티브 API 응답에 avatar 파일명이 없습니다.');
        const avatarUrl = `https://ella.janitorai.com/bot-avatars/${avatarFileName}?width=1200`;
        const res = await fetch(avatarUrl, { headers: BROWSER_HEADERS });
        if (!res.ok) throw new Error(`아바타 다운로드 실패 HTTP ${res.status}`);
        const inputBuf = Buffer.from(await res.arrayBuffer());
        return await toPngBuffer(inputBuf);
    }

    // A. JannyAI API → PNG downloadUrl
    async function tryJannyApi(uuid) {
        const res = await fetch('https://api.jannyai.com/api/v1/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...BROWSER_HEADERS },
            body: JSON.stringify({ characterId: uuid })
        });
        if (!res.ok) throw new Error(`JannyAI HTTP ${res.status}`);
        const data = await res.json();
        dlog('[Janitor][DEBUG] JannyAI 원본 응답 전체:', JSON.stringify(data));
        if (data.status !== 'ok' || !data.downloadUrl) throw new Error('downloadUrl 없음');
        return { downloadUrl: data.downloadUrl, raw: data };
    }

    // B. datacat 익명 다운로드 경로
    async function tryDatacat(uuid) {
        const res = await fetch(`https://datacat.run/retrieve?uuid=${uuid}`, {
            headers: { ...BROWSER_HEADERS, 'Accept': 'application/json' }
        });
        if (!res.ok) throw new Error(`datacat HTTP ${res.status}`);
        // 진단용: JSON 파싱 전에 원본 텍스트를 먼저 확보해서 실패 시 그대로 로그로 남긴다.
        const rawText = await res.text();
        let data;
        try {
            data = JSON.parse(rawText);
        } catch (parseErr) {
            dlog(`[Janitor][DEBUG] datacat 응답이 JSON이 아님. 앞부분 300자: ${rawText.slice(0, 300)}`);
            throw parseErr;
        }
        dlog('[Janitor][DEBUG] datacat 원본 응답 전체:', JSON.stringify(data));
        const dlUrl = data.downloadUrl || data.url || data.download_url;
        if (!dlUrl) throw new Error('datacat URL 없음');
        return { downloadUrl: dlUrl, raw: data };
    }

    // 네이티브 응답에 정의(설명/첫 인사말)가 비어 있을 때, datacat → JannyAI 순으로
    // 저장된 카드 PNG를 받아 거기 임베드된 카드 데이터를 읽어온다.
    async function fetchExternalCard(uuid) {
        const sources = [['datacat', tryDatacat], ['JannyAI', tryJannyApi]];
        for (const [label, getUrl] of sources) {
            try {
                const { downloadUrl } = await getUrl(uuid);
                const r = await fetch(downloadUrl, { headers: BROWSER_HEADERS });
                if (!r.ok) throw new Error(`PNG 다운로드 HTTP ${r.status}`);
                const card = toV2Card(readCharaCard(Buffer.from(await r.arrayBuffer())));
                if (card && (!isBlank(card.data.description) || !isBlank(card.data.first_mes))) {
                    dlog(`[Janitor] ✅ ${label}에서 정의 데이터 확보`);
                    return { card, source: label };
                }
                dlog(`[Janitor] ${label} 카드에도 정의가 비어 있음`);
            } catch (e) {
                console.log(`[Janitor] ${label} 실패: ${e.message}`);
            }
        }
        return null;
    }

    // E. 메인: PNG 추출
    // 참고: JanitorAI의 로어북(Scripts)과 datacat의 'core' 추출 경로는 모두
    // 로그인 세션(Cloudflare 포함) 인증이 필요해 서버 단독으로는 접근할 수 없는 것이
    // 실측으로 확인되어, 이 기능은 PNG(대체 인사말 포함) 추출에 집중한다.
    async function buildFinalPng(uuid, characterPageUrl, nativeApiData, opts = {}) {
        let avatarPngBuf = null;
        let source = 'unknown';
        let nativeCard = null;
        const warnings = [];

        // 0. 프론트엔드가 이미 브라우저에서 fetch해온 네이티브 캐릭터 데이터가 있으면 그걸 사용.
        // (서버에서 직접 호출하면 Cloudflare 봇 감지에 막히므로, 반드시 브라우저 쪽에서 받아와야 함)
        if (nativeApiData) {
            try {
                const nativeSrc = unwrapNative(nativeApiData);
                if (!nativeSrc.id) throw new Error('전달받은 데이터에 캐릭터 id가 없습니다.');
                nativeCard = nativeToV2Card(nativeApiData);
                avatarPngBuf = await fetchAvatarAsPng(nativeSrc.avatar);
                source = 'native';
                dlog('[Janitor] ✅ 네이티브(브라우저 fetch) 데이터로 카드+아바타 확보 완료');
            } catch (e0) {
                console.log(`[Janitor] 네이티브 데이터 처리 실패(${e0.message}), datacat/JannyAI로 폴백...`);
            }
        }

        // 네이티브 응답에 설명/첫 인사말이 모두 비어 있으면 외부 저장본으로 빈칸을 채운다.
        // (로그인 상태가 아니거나, 작가가 정의를 비공개로 해둔 경우 이런 응답이 올 수 있음)
        if (nativeCard && isBlank(nativeCard.data.description) && isBlank(nativeCard.data.first_mes)) {
            console.log('[Janitor] ⚠️ 네이티브 응답에 설명/첫 인사말이 비어 있음 → 외부 저장본으로 보충 시도');
            const ext = await fetchExternalCard(uuid);
            if (ext) {
                for (const k of Object.keys(ext.card.data)) {
                    if (isBlank(nativeCard.data[k]) && !isBlank(ext.card.data[k])) nativeCard.data[k] = ext.card.data[k];
                }
                source = `native+${ext.source}`;
            }
            if (isBlank(nativeCard.data.description) && isBlank(nativeCard.data.first_mes)) {
                warnings.push('캐릭터 정의가 비공개인 것으로 보여 설명/첫 인사말이 비어 있습니다. 공개 소개글은 제작자 메모(Creator\'s Notes)에 넣어 두었습니다. 로그인 상태도 확인해 보세요.');
            }
        }

        // PNG 베이스 이미지 확보(네이티브가 실패했을 때만): datacat(익명) → JannyAI 순으로 시도.
        // 둘 다 캐시 데이터의 완전성이 캐릭터마다 달라, 실패한 쪽으로 자동 폴백한다.
        let downloadUrl = null;
        if (!avatarPngBuf) try {
            const r = await tryDatacat(uuid);
            downloadUrl = r.downloadUrl;
            source = 'datacat';
            dlog('[Janitor] ✅ datacat PNG URL 획득');
        } catch (e1) {
            console.log(`[Janitor] datacat 실패(${e1.message}), JannyAI 시도...`);
            try {
                const r = await tryJannyApi(uuid);
                downloadUrl = r.downloadUrl;
                source = 'janny';
                dlog('[Janitor] ✅ JannyAI PNG URL 획득');
            } catch (e2) {
                console.log(`[Janitor] JannyAI도 실패(${e2.message})`);
            }
        }

        if (downloadUrl) {
            const pngRes = await fetch(downloadUrl, { headers: BROWSER_HEADERS });
            if (pngRes.ok) {
                avatarPngBuf = Buffer.from(await pngRes.arrayBuffer());
                dlog(`[Janitor] ✅ 아바타 PNG ${avatarPngBuf.length} bytes (소스: ${source})`);
            } else {
                console.log(`[Janitor] 아바타 PNG 다운로드 실패 HTTP ${pngRes.status}`);
            }
        }

        if (!avatarPngBuf) {
            throw new Error('PNG 베이스 이미지를 어떤 소스에서도 가져오지 못했습니다.');
        }

        // 네이티브 API로 이미 카드를 만들었으면 그걸 그대로 쓴다.
        // (변환된 아바타 PNG엔 원래 chara/ccv3 청크가 없으므로 다시 읽을 필요가 없음)
        let card;
        if (nativeCard) {
            card = nativeCard;
        } else {
            // PNG에 임베드된 카드 읽기 (chara/ccv3 중 더 완전한 쪽 자동 선택)
            card = readCharaCard(avatarPngBuf);
            if (card) {
                const rawAg = card.data?.alternate_greetings || card.alternate_greetings || [];
                dlog(`[Janitor][DEBUG] PNG 임베드 카드의 alternate_greetings 개수: ${rawAg.length}`);
            } else {
                dlog('[Janitor][DEBUG] PNG에 chara/ccv3 텍스트 청크 자체가 없음');
            }
            card = toV2Card(card);
            if (!card) {
                card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: uuid } };
            }
        }
        dlog(`[Janitor] 카드 변환: spec=${card.spec} v=${card.spec_version} (소스: ${source})`);
        stripJanitorCredit(card);
        dedupeGreetings(card);
        replacePronounMacros(card);

        // 이름 정리 ("Ares | stalker × stalker" → "Ares")
        const rawName = card.data.name;
        let nativeSrc0 = {};
        try { nativeSrc0 = unwrapNative(nativeApiData) || {}; } catch (e) { /* 네이티브 데이터 없음 */ }
        card.data.name = resolveCharName(rawName, nativeSrc0.chat_name, `${card.data.description || ''}\n${card.data.personality || ''}`);

        // 사담 제거 (ST 패널 체크박스)
        stripToSheet(card, { blankPersonality: !!nativeCard });
        if (!card.create_date) card.create_date = new Date().toISOString();
        if (!card.chat) card.chat = `${card.data.name || uuid} - ${humanizedDateTime()}`;

        // 로어북이 같이 왔으면 World Info 로 저장하고 캐릭터의 "주 로어북"으로 연결한다.
        let worldName = null;
        if (typeof opts.worldSaver === 'function') {
            worldName = opts.worldSaver(card.data.name || uuid);
            card.data.extensions = { ...(card.data.extensions || {}), world: worldName };
            dlog(`[Janitor] 🔗 로어북 "${worldName}" 을(를) 캐릭터에 연결`);
        }

        // V2 카드를 PNG에 다시 임베드 (chara + ccv3 둘 다 교체하여 충돌 방지)
        const newB64 = Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
        const pngBuf = rebuildPng(avatarPngBuf, { chara: newB64, ccv3: newB64 });

        return {
            pngBuf,
            charName: card.data.name || uuid,
            worldName,
            rawName,
            card,
            warnings
        };
    }

    // ── H. JanitorAI 로어북 엔트리 → ST World Info 변환 ────────────
    // JanitorAI Scripts의 정확한 필드명이 문서화돼 있지 않아, 여러 후보
    // 필드명을 순서대로 확인하는 방어적 매핑을 사용한다.
    function janitorEntriesToWorldInfo(entries) {
        const wiEntries = {};
        entries.forEach((e, idx) => {
            const rawKeys = e.keys ?? e.key ?? e.keywords ?? e.triggers ?? e.trigger_words ?? e.primary_keys ?? [];
            const key = Array.isArray(rawKeys)
                ? rawKeys
                : String(rawKeys || '').split(',').map(s => s.trim()).filter(Boolean);

            wiEntries[String(idx)] = {
                uid: idx,
                key,
                keysecondary: [],
                comment: e.comment || e.name || e.entry_name || '',
                content: loadSettings().pronounMacros ? replacePronounMacrosIn(stripHtml(e.content || '')).text : stripHtml(e.content || ''),
                constant: !!e.constant,
                selective: true,
                selectiveLogic: 0,
                addMemo: true,
                order: 100,
                position: 0,
                disable: e.enabled === false || e.disabled === true,
                excludeRecursion: false,
                preventRecursion: false,
                delayUntilRecursion: false,
                probability: 100,
                useProbability: true,
                depth: typeof e.depth === 'number' ? e.depth : 4,
                group: e.category || '',
                groupOverride: false,
                groupWeight: typeof e.groupWeight === 'number' ? e.groupWeight : 100,
                scanDepth: null,
                caseSensitive: typeof e.case_sensitive === 'boolean' ? e.case_sensitive : null,
                matchWholeWords: null,
                useGroupScoring: null,
                automationId: '',
                role: null,
                vectorized: false,
                sticky: 0,
                cooldown: 0,
                delay: 0,
                displayIndex: idx
            };
        });
        return { entries: wiEntries };
    }

    // ── F. 안전한 파일명 생성 ────────────────────────────────────
    function sanitizeFileName(name) {
        const cleaned = String(name || 'character')
            .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
            .trim()
            .slice(0, 100);
        return cleaned || 'character';
    }

    // ── G. 중복 없는 파일 경로 찾기 ──────────────────────────────
    function getUniquePath(dir, baseName) {
        let candidate = path.join(dir, `${baseName}.png`);
        let n = 1;
        while (fs.existsSync(candidate)) {
            candidate = path.join(dir, `${baseName}_${n}.png`);
            n++;
        }
        return candidate;
    }

    // ── 로어북(World Info) 파일 저장 (두 라우트가 같이 쓴다) ─────────
    function saveWorldFile(req, bookName, entries) {
        if (!Array.isArray(entries) || entries.length === 0) throw new Error('엔트리 데이터가 없습니다.');
        // (v2.6.3) 엔트리 중복 제거는 하지 않는다: 키/내용이 같아 보여도 의도된 엔트리일 수 있고, 제거 때문에 일부가 빠지는 문제가 있었다.
        // ST 1.12+ 멀티유저 구조: req.user.directories.worlds
        const worldsDir = req.user?.directories?.worlds;
        if (!worldsDir) {
            console.error('[Janitor] req.user.directories.worlds 를 찾을 수 없음.');
            throw new Error('worlds 디렉토리를 찾을 수 없습니다 (req.user.directories.worlds 없음). ST 버전을 확인하세요.');
        }
        if (!fs.existsSync(worldsDir)) fs.mkdirSync(worldsDir, { recursive: true });

        const safeName = sanitizeFileName(bookName || 'JanitorLorebook');
        let candidate  = path.join(worldsDir, `${safeName}.json`);
        let n = 1;
        while (fs.existsSync(candidate)) {
            candidate = path.join(worldsDir, `${safeName}_${n}.json`);
            n++;
        }
        fs.writeFileSync(candidate, JSON.stringify(janitorEntriesToWorldInfo(entries), null, 2));
        console.log(`[Janitor] ✅ 로어북 저장 완료: ${candidate} (엔트리 ${entries.length}개)`);
        return { fileName: path.basename(candidate, '.json'), count: entries.length };
    }

    // ── 설정 읽기/쓰기 (ST 확장 패널용) ───────────────────────────
    // ── 진단: 서버가 보는 채팅 파일 상태 (확장 패널의 '저장 진단 로그'가 오류 시 자동으로 호출) ──
    //   크기 / 첫 줄 파싱 여부 / 헤더 slug / BOM·CRLF / 같은 폴더의 채팅 파일 목록(개수)
    router.get('/chat-diag', (req, res) => {
        try {
            const chatsDir = req.user?.directories?.chats;
            if (!chatsDir) return res.status(500).json({ error: 'chats 폴더를 찾을 수 없음' });
            const avatar = String(req.query.avatar || '').replace(/\.png$/i, '');
            const fileName = String(req.query.file || '');
            let safe;
            try { safe = require('sanitize-filename')(`${fileName}.jsonl`); }
            catch (e) { safe = `${fileName}.jsonl`.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ''); }
            const dir = path.join(chatsDir, avatar);
            const full = path.join(dir, safe);
            const root = path.resolve(chatsDir) + path.sep;
            if (!path.resolve(full).startsWith(root)) return res.status(400).json({ error: 'bad path' });

            // light=1: 저장 직전 사전 확인용. 첫 줄(헤더)만 읽어서 slug 만 돌려준다. (긴 채팅에서도 가볍게)
            if (String(req.query.light || '') === '1') {
                if (!fs.existsSync(full)) return res.json({ exists: false });
                const size = fs.statSync(full).size;
                if (size === 0) return res.json({ exists: true, size, firstLineOk: false, headerIntegrity: null });
                const CH = 65536;
                const fd = fs.openSync(full, 'r');
                let head;
                try {
                    const b = Buffer.alloc(Math.min(CH, size));
                    const n = fs.readSync(fd, b, 0, b.length, 0);
                    head = b.slice(0, n).toString('utf8');
                } finally { fs.closeSync(fd); }
                let nl = head.indexOf('\n');
                if (nl < 0 && size > CH) { head = fs.readFileSync(full, 'utf8'); nl = head.indexOf('\n'); }
                const line = (nl < 0 ? head : head.slice(0, nl)).replace(/^\uFEFF/, '').replace(/\r$/, '');
                let obj = null;
                try { obj = JSON.parse(line); } catch (e) { /* 파싱 실패 */ }
                return res.json({
                    exists: true, size,
                    firstLineOk: !!obj && typeof obj === 'object' && !Array.isArray(obj),
                    headerIntegrity: (obj && obj.chat_metadata && obj.chat_metadata.integrity) || null,
                });
            }

            const dirFiles = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')) : null;
            if (!fs.existsSync(full)) return res.json({ exists: false, dirCount: dirFiles ? dirFiles.length : null, dirFiles: dirFiles ? dirFiles.slice(-10) : null });

            const st = fs.statSync(full);
            const buf = fs.readFileSync(full);
            const text = buf.toString('utf8');
            const nl = text.indexOf('\n');
            const first = (nl < 0 ? text : text.slice(0, nl)).replace(/^\uFEFF/, '').replace(/\r$/, '');
            let parsed = null;
            try { parsed = JSON.parse(first); } catch (e) { /* 파싱 실패 */ }
            res.json({
                exists: true,
                size: st.size,
                mtime: st.mtime.toISOString(),
                lines: text.split('\n').length,
                bom: text.charCodeAt(0) === 0xFEFF,
                crlf: /\r\n/.test(text.slice(0, 4000)),
                firstLineOk: !!parsed && typeof parsed === 'object' && !Array.isArray(parsed),
                headerIntegrity: (parsed && parsed.chat_metadata && parsed.chat_metadata.integrity) || null,
                headHex: buf.slice(0, 16).toString('hex'),
                dirCount: dirFiles ? dirFiles.length : null,
                dirFiles: dirFiles ? dirFiles.slice(-10) : null,
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    router.get('/settings', (req, res) => res.json({ success: true, settings: loadSettings() }));
    router.post('/settings', (req, res) => {
        try {
            res.json({ success: true, settings: saveSettings(req.body || {}) });
        } catch (err) {
            console.error('[Janitor 플러그인 에러]', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // ── 메인 라우트: 추출 + ST characters 폴더에 직접 저장 ─────────
    // ST의 /api/characters/import 를 거치지 않고 파일을 직접 써서
    // "Unsupported format: undefined" 문제를 원천적으로 회피한다.
    // body.lorebook = { entries, bookName? } 가 같이 오면 로어북을 저장하고 캐릭터에 연결한다.
    router.post('/fetch-and-save', async (req, res) => {
        try {
            const { url, nativeApiData, lorebook } = req.body;
            if (!url) return res.status(400).json({ success: false, error: 'URL이 필요합니다.' });

            const m = url.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
            if (!m) return res.status(400).json({ success: false, error: 'URL에서 UUID를 찾을 수 없습니다.' });
            const uuid = m[0];

            const charactersDir = req.user?.directories?.characters;
            if (!charactersDir) {
                console.error('[Janitor] req.user.directories.characters 를 찾을 수 없음. ST 버전이 너무 오래되었거나 미들웨어 순서 문제일 수 있음.');
                return res.status(500).json({
                    success: false,
                    error: '캐릭터 폴더 경로를 찾을 수 없습니다 (req.user.directories.characters 없음). ST 버전을 확인하세요.'
                });
            }

            let worldCount = 0;
            const worldSaver = (Array.isArray(lorebook?.entries) && lorebook.entries.length)
                ? (charName) => {
                    const r = saveWorldFile(req, (lorebook.bookName || '').trim() || charName, lorebook.entries);
                    worldCount = r.count;
                    return r.fileName;
                }
                : null;

            const { pngBuf, charName, worldName, rawName, card: finalCard, warnings } = await buildFinalPng(uuid, url, nativeApiData, { worldSaver });

            if (!fs.existsSync(charactersDir)) {
                fs.mkdirSync(charactersDir, { recursive: true });
            }

            const safeName  = sanitizeFileName(charName);
            const finalPath = getUniquePath(charactersDir, safeName);

            fs.writeFileSync(finalPath, pngBuf);

            // 첫 채팅 파일 미리 만들기 (실패해도 가져오기 자체는 성공으로 둔다)
            let chatFile = null;
            if (loadSettings().precreateChat) {
                try {
                    chatFile = precreateChatFile(req, finalCard, path.basename(finalPath));
                    if (chatFile) dlog(`[Janitor] 💬 첫 채팅 파일 미리 생성: ${chatFile}`);
                } catch (e) {
                    console.log(`[Janitor] 첫 채팅 파일 미리 생성 건너뜀: ${e.message}`);
                }
            }

            // 가져오기 1건당 한 줄 요약 (자세한 단계는 '서버 로그 자세히 보기'를 켜면 보인다)
            {
                const bits = [];
                if (rawName && rawName !== charName) bits.push(`이름 "${rawName}" → "${charName}"`);
                if (worldName) bits.push(`로어북 "${worldName}"`);
                if (chatFile) bits.push('첫 채팅 파일 생성');
                console.log(`[Janitor] ✅ "${charName}" 가져오기 완료 → ${path.basename(finalPath)}${bits.length ? ' (' + bits.join(' · ') + ')' : ''}`);
            }

            res.json({
                success:  true,
                charName: charName,
                fileName: path.basename(finalPath),
                worldName,
                worldCount,
                chatFile,
                warnings: warnings || []
            });

        } catch (err) {
            console.error('[Janitor 플러그인 에러]', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });

    // ── 메인 라우트: 로어북(Scripts) 엔트리 → ST World Info로 저장 ──
    router.post('/save-worldbook', async (req, res) => {
        try {
            const { bookName, entries } = req.body;
            if (!Array.isArray(entries) || entries.length === 0) {
                return res.status(400).json({ success: false, error: '엔트리 데이터가 없습니다.' });
            }
            const r = saveWorldFile(req, bookName, entries);
            res.json({ success: true, fileName: r.fileName, count: r.count });
        } catch (err) {
            console.error('[Janitor 플러그인 에러]', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });
}

module.exports = { init, info, _test: { buildFirstChatLines, precreateChatFile, loadSettings, saveSettings, resolveCharName } };
