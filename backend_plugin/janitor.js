// 위치: SillyTavern/plugins/janitor.js  (PC 버전: 기존 janitor.js를 이 파일로 그대로 교체)
// 참고: sharp가 설치돼 있으면 sharp로, 없으면 SillyTavern 내장 jimp(WASM)로 아바타를 변환한다.
const fs   = require('fs');
const path = require('path');
const info = { id: 'janitor', name: 'JanitorAI Proxy', description: 'JannyAI 우회 추출 백엔드' };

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
        console.log(`[Janitor][DEBUG] ccv3 청크 사용 (alternate_greetings ${agCount(ccv3Card)}개, chara청크는 ${agCount(charaCard)}개)`);
        return ccv3Card;
    }
    if (charaCard) {
        console.log(`[Janitor][DEBUG] chara 청크 사용 (alternate_greetings ${agCount(charaCard)}개)`);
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
    if (!STRIP_JANITOR_CREDIT || !card || !card.data) return;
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
    if (total) console.log(`[Janitor] 재니터 크레딧 문구 ${total}곳 제거 (${where.join(', ')})`);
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
    if (removed) console.log(`[Janitor] 중복/빈 인사말 ${removed}개 제거 (대체 인사말 ${before} → ${d.alternate_greetings.length}개)`);
}


// ══════════════════════════════════════════════════════════════════
//  v2.1 추가 기능
//   1) 캐릭터 이름 정리   2) 대명사 매크로({{obj}} 등) 치환
//   3) ST 확장 패널의 체크박스 설정   4) 로어북 합치기/연결
// ══════════════════════════════════════════════════════════════════

// ── 1) 캐릭터 이름 정리 ───────────────────────────────────────────
// 제작자가 이름칸에 "KOA | THE VAULT", "✦ Ares ✦ | Marvel", "Coven ₍ᐢᐢ₎ Cézar & Nikolas" 처럼
// 마음대로 꾸며 쓰기 때문에 "고정된 한 부분만 읽는" 방식은 쓰지 않는다.
//   ① JanitorAI의 chat_name(채팅에서 쓰는 이름)이 있으면 그걸 먼저 쓰고
//   ② 없거나 비면 이름칸을 정리한다: 장식 기호/이모지 제거, 구분자(| • : - 등)와
//      괄호 장식으로 나뉜 조각 중 하나 선택(다인캐 표시 &, +, and 가 있는 조각을 우선), 전부 대문자면 Title Case.
const NAME_LETTER_RE = /[\p{scx=Latin}\p{scx=Hangul}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Han}\p{scx=Cyrillic}\p{scx=Greek}]/u;
const NAME_KEEP_RE   = /[\p{scx=Latin}\p{scx=Hangul}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Han}\p{scx=Cyrillic}\p{scx=Greek}\p{N}\p{M}\s&'’.,\-+]/u;
const NAME_BRACKET_RE = /\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}|<[^<>]*>|【[^【】]*】|「[^「」]*」|『[^『』]*』|《[^《》]*》|〈[^〈〉]*〉|〔[^〔〕]*〕/g;
const NAME_SEP_RE = /[\u0001|｜•·・〢∙●◆◇▪▶▷►▸⟡✦✧★☆♡♥♢❖※~〜:：\/\\]+|\s[-–—―]+\s/;
const NAME_MULTI_RE = /[&+×]|\b(?:and|und|et)\b/i;

function smartCaseName(s) {
    const letters = s.replace(/[^\p{L}]/gu, '');
    if (letters.length >= 3 && s === s.toUpperCase() && s !== s.toLowerCase()) {
        return s.toLowerCase().replace(/(^|[\s\-'’.&+])(\p{L})/gu, (m, a, b) => a + b.toUpperCase());
    }
    return s;
}

function tidyNameSegment(seg) {
    let out = '';
    for (const ch of Array.from(seg)) if (NAME_KEEP_RE.test(ch)) out += ch;
    out = out.replace(/\s+/g, ' ').replace(/^[\s&'’.,\-+]+|[\s&'’.,\-+]+$/g, '').trim();
    return NAME_LETTER_RE.test(out) ? out : '';
}

function cleanCharName(raw) {
    let s = String(raw ?? '').normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s) return '';
    const pick = (text) => {
        const segs = text.split(NAME_SEP_RE).map(tidyNameSegment).filter(Boolean);
        if (!segs.length) return '';
        return segs.find(x => NAME_MULTI_RE.test(x)) || segs[0];
    };
    // 괄호 묶음은 "조각 구분자"로 취급 (Koa (The Vault) → Koa / Coven (ᐢᐢ) Cézar & Nikolas → 두 조각)
    let name = pick(s.replace(NAME_BRACKET_RE, '\u0001'));
    // 괄호만 있는 이름이면 괄호를 벗겨서 다시 시도
    if (!name) name = pick(s.replace(/[()\[\]{}<>【】「」『』《》〈〉〔〕]/g, ' '));
    return name ? smartCaseName(name) : '';
}

function pickCharName(...candidates) {
    for (const c of candidates) {
        const n = cleanCharName(c);
        if (n) return n;
    }
    return '';
}

// 로어북 이름은 자르지 않고 장식만 걷어낸다 (스크립트 제목은 그대로 살리는 편이 낫다)
function cleanBookName(raw) {
    const s = String(raw ?? '').normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, ' ');
    let out = '';
    for (const ch of Array.from(s)) if (NAME_KEEP_RE.test(ch) || /[|()\[\]]/.test(ch)) out += ch;
    out = out.replace(/\s+/g, ' ').trim();
    return NAME_LETTER_RE.test(out) ? out : '';
}

// ── 2) 대명사 매크로 치환 ─────────────────────────────────────────
// JanitorAI의 {{sub}} {{obj}} {{poss}} 같은 사용자 대명사 매크로는 ST에서 해석되지 않으므로
// {{user}} 로 바꾼다. 소유격({{poss}}, {{poss_p}})은 {{user}}'s 로 바꾼다.
const POSSESSIVE_MACROS = new Set(['poss', 'poss_p', 'possp', 'poss_pron', 'possessive', 'possessive_pronoun']);
const PRONOUN_MACRO_RE = /\{\{\s*(sub|subj|subject|obj|object|poss|poss_p|possp|poss_pron|possessive|possessive_pronoun|ref|refl|reflexive)\s*\}\}/gi;
let _pronounCount = 0;

function replacePronounMacros(s) {
    if (typeof s !== 'string' || !s.includes('{{')) return s;
    return s.replace(PRONOUN_MACRO_RE, (m, k) => {
        _pronounCount++;
        return POSSESSIVE_MACROS.has(k.toLowerCase()) ? "{{user}}'s" : '{{user}}';
    });
}

function replacePronounsInCard(card) {
    if (!card || !card.data) return 0;
    _pronounCount = 0;
    const d = card.data;
    for (const k of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions']) {
        d[k] = replacePronounMacros(d[k]);
    }
    if (Array.isArray(d.alternate_greetings)) d.alternate_greetings = d.alternate_greetings.map(replacePronounMacros);
    return _pronounCount;
}

// ── 3) 가져오기 설정 (ST 확장 패널의 체크박스) ─────────────────────
// ST 확장 패널이 /api/plugins/janitor/settings 로 저장하고, 가져올 때마다 여기서 읽는다.
const DEFAULT_SETTINGS = {
    fields: {
        description: true,            // 캐릭터 시트 (ST 설명칸)
        first_mes: true,              // 첫 인사말
        alternate_greetings: true,    // 대체 인사말
        scenario: true,               // 시나리오
        mes_example: true,            // 예시 대화
        personality: false,           // 성격 요약 (ST의 Personality summary)
        creator_notes: false,         // 제작자 메모
        tags: false,                  // 태그
        system_prompt: false,         // 시스템 프롬프트
        post_history_instructions: false, // 후처리 지침
    },
    replacePronouns: true,            // {{obj}} 등 → {{user}} 치환
    linkLorebook: true,               // 캐릭터에 연결된 로어북도 같이 가져와 주 로어북으로 연결
};

function mergeSettings(saved) {
    const out = {
        fields: { ...DEFAULT_SETTINGS.fields },
        replacePronouns: DEFAULT_SETTINGS.replacePronouns,
        linkLorebook: DEFAULT_SETTINGS.linkLorebook,
    };
    if (saved && typeof saved === 'object') {
        if (saved.fields && typeof saved.fields === 'object') {
            for (const k of Object.keys(out.fields)) if (typeof saved.fields[k] === 'boolean') out.fields[k] = saved.fields[k];
        }
        if (typeof saved.replacePronouns === 'boolean') out.replacePronouns = saved.replacePronouns;
        if (typeof saved.linkLorebook === 'boolean') out.linkLorebook = saved.linkLorebook;
    }
    return out;
}

function settingsFilePath(req) {
    const dirs = req.user?.directories;
    const root = dirs?.root || (dirs?.characters ? path.dirname(dirs.characters) : null) || __dirname;
    return path.join(root, 'janitor-import-settings.json');
}

function loadSettings(req) {
    try {
        const f = settingsFilePath(req);
        if (fs.existsSync(f)) return mergeSettings(JSON.parse(fs.readFileSync(f, 'utf8')));
    } catch (e) {
        console.log(`[Janitor] 설정 파일 읽기 실패(${e.message}) → 기본값 사용`);
    }
    return mergeSettings(null);
}

function saveSettings(req, incoming) {
    const merged = mergeSettings(incoming);
    fs.writeFileSync(settingsFilePath(req), JSON.stringify(merged, null, 2));
    return merged;
}

// 체크 해제된 항목은 비워서 카드에 들어가지 않게 한다.
function applyFieldFilter(card, fields) {
    if (!card || !card.data || !fields) return [];
    const d = card.data;
    const dropped = [];
    for (const k of ['description', 'personality', 'scenario', 'first_mes', 'mes_example', 'creator_notes', 'system_prompt', 'post_history_instructions']) {
        if (fields[k] === false) { if (!isBlankText(d[k])) dropped.push(k); d[k] = ''; }
    }
    if (fields.alternate_greetings === false) { if (Array.isArray(d.alternate_greetings) && d.alternate_greetings.length) dropped.push('alternate_greetings'); d.alternate_greetings = []; }
    if (fields.tags === false) { if (Array.isArray(d.tags) && d.tags.length) dropped.push('tags'); d.tags = []; }
    return dropped;
}
function isBlankText(v) { return typeof v !== 'string' || !v.trim(); }

// ── 4) 로어북 → ST World Info (여러 개면 하나로 합침) ──────────────
function worldEntryFromAny(e, idx, replace) {
    const rawKeys = e.keys ?? e.key ?? e.keywords ?? e.triggers ?? e.trigger_words ?? e.primary_keys ?? [];
    const key = Array.isArray(rawKeys)
        ? rawKeys.map(String)
        : String(rawKeys || '').split(',').map(x => x.trim()).filter(Boolean);
    const sec = e.keysecondary ?? e.secondary_keys ?? [];
    const keysecondary = Array.isArray(sec) ? sec.map(String) : [];
    const num = (...vals) => vals.find(v => typeof v === 'number' && Number.isFinite(v));
    const fix = replace ? replacePronounMacros : (x) => x;
    const probability = num(e.probability) ?? 100;
    return {
        uid: idx,
        key,
        keysecondary,
        comment: fix(e.comment || e.name || e.entry_name || ''),
        content: fix(stripHtml(e.content || '')),
        constant: !!e.constant,
        selective: true,
        selectiveLogic: 0,
        addMemo: true,
        order: num(e.order, e.insertion_order) ?? 100,
        position: 0,
        disable: e.enabled === false || e.disabled === true || e.disable === true,
        excludeRecursion: false,
        preventRecursion: false,
        delayUntilRecursion: false,
        probability,
        useProbability: true,
        depth: typeof e.depth === 'number' ? e.depth : 4,
        group: e.category || e.group || '',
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
}

// books: [{ name, entries:[...] }, ...]  →  { entries: {0:{...},1:{...}} }
// 책이 2개 이상이면 각 항목 메모(comment) 앞에 원래 스크립트 이름을 붙여서 구분한다.
function buildWorldInfo(books, replace) {
    const wiEntries = {};
    let idx = 0;
    const multi = books.length > 1;
    for (const b of books) {
        for (const e of (b.entries || [])) {
            if (!e || typeof e !== 'object') continue;
            const item = worldEntryFromAny(e, idx, replace);
            if (multi && b.name) item.comment = `[${b.name}] ${item.comment}`.trim();
            wiEntries[String(idx)] = item;
            idx++;
        }
    }
    return { entries: wiEntries, count: idx };
}

function sanitizeName(name, fallback) {
    const cleaned = String(name || fallback || 'item')
        .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
        .trim()
        .slice(0, 100);
    return cleaned || fallback || 'item';
}

// worlds 폴더에 <이름>.json 으로 저장하고, 실제로 쓰인 월드 이름(확장자 제외)을 돌려준다.
function writeWorldFile(worldsDir, wantedName, wiData) {
    if (!fs.existsSync(worldsDir)) fs.mkdirSync(worldsDir, { recursive: true });
    const base = sanitizeName(wantedName, 'JanitorLorebook');
    let candidate = path.join(worldsDir, `${base}.json`);
    let n = 1;
    while (fs.existsSync(candidate)) {
        candidate = path.join(worldsDir, `${base}_${n}.json`);
        n++;
    }
    fs.writeFileSync(candidate, JSON.stringify({ entries: wiData.entries }, null, 2));
    return path.basename(candidate, '.json');
}

function init(router) {
    console.log("================================================");
    console.log("[Janitor 플러그인] 🟢 백엔드 서버 완벽 로드 완료!");
    console.log("================================================");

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
        console.log('[Janitor][DEBUG] 네이티브 응답 필드(길이):', JSON.stringify(lens));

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
        console.log('[Janitor][DEBUG] 플래그:', ['showdefinition', 'showDefinitionOverride', 'is_nsfw', 'is_explicit_for_anon', 'is_public'].map(k => `${k}=${src[k]}`).join(', '));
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
                name:                       pickCharName(src.chat_name, src.name) || src.name || src.chat_name || '',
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
                extensions:                 (src.name && src.name !== (pickCharName(src.chat_name, src.name) || src.name)) ? { janitor_original_name: src.name } : {},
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
        console.log('[Janitor][DEBUG] JannyAI 원본 응답 전체:', JSON.stringify(data));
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
            console.log(`[Janitor][DEBUG] datacat 응답이 JSON이 아님. 앞부분 300자: ${rawText.slice(0, 300)}`);
            throw parseErr;
        }
        console.log('[Janitor][DEBUG] datacat 원본 응답 전체:', JSON.stringify(data));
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
                    console.log(`[Janitor] ✅ ${label}에서 정의 데이터 확보`);
                    return { card, source: label };
                }
                console.log(`[Janitor] ${label} 카드에도 정의가 비어 있음`);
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
        const settings = opts.settings || mergeSettings(null);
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
                console.log('[Janitor] ✅ 네이티브(브라우저 fetch) 데이터로 카드+아바타 확보 완료');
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
            console.log('[Janitor] ✅ datacat PNG URL 획득');
        } catch (e1) {
            console.log(`[Janitor] datacat 실패(${e1.message}), JannyAI 시도...`);
            try {
                const r = await tryJannyApi(uuid);
                downloadUrl = r.downloadUrl;
                source = 'janny';
                console.log('[Janitor] ✅ JannyAI PNG URL 획득');
            } catch (e2) {
                console.log(`[Janitor] JannyAI도 실패(${e2.message})`);
            }
        }

        if (downloadUrl) {
            const pngRes = await fetch(downloadUrl, { headers: BROWSER_HEADERS });
            if (pngRes.ok) {
                avatarPngBuf = Buffer.from(await pngRes.arrayBuffer());
                console.log(`[Janitor] ✅ 아바타 PNG ${avatarPngBuf.length} bytes (소스: ${source})`);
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
                console.log(`[Janitor][DEBUG] PNG 임베드 카드의 alternate_greetings 개수: ${rawAg.length}`);
            } else {
                console.log('[Janitor][DEBUG] PNG에 chara/ccv3 텍스트 청크 자체가 없음');
            }
            card = toV2Card(card);
            if (!card) {
                card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: uuid } };
            }
        }
        console.log(`[Janitor] 카드 변환: spec=${card.spec} v=${card.spec_version} (소스: ${source})`);

        // 이름 정리: 네이티브 경로는 이미 정리돼 있고, 외부 PNG 경로는 여기서 정리한다.
        const originalName = card.data.name || '';
        const nice = cleanCharName(originalName);
        if (nice && nice !== originalName) {
            card.data.name = nice;
            card.data.extensions = card.data.extensions || {};
            if (originalName && !card.data.extensions.janitor_original_name) card.data.extensions.janitor_original_name = originalName;
        }
        const shownOriginal = (card.data.extensions && card.data.extensions.janitor_original_name) || originalName;

        stripJanitorCredit(card);
        dedupeGreetings(card);

        // ST 확장 패널의 체크박스에서 해제된 항목은 비운다.
        const dropped = applyFieldFilter(card, settings.fields);
        if (dropped.length) console.log(`[Janitor] 설정에 따라 제외한 항목: ${dropped.join(', ')}`);

        // {{obj}} 등 대명사 매크로 → {{user}}
        if (settings.replacePronouns) {
            const n = replacePronounsInCard(card);
            if (n) console.log(`[Janitor] 대명사 매크로 ${n}곳을 {{user}}로 치환`);
        }

        // 연결된 로어북이 있으면 월드 파일 하나로 합쳐 저장하고 이 캐릭터의 주 로어북으로 연결한다.
        let world = null;
        const books = (opts.lorebooks || []).filter(b => b && Array.isArray(b.entries) && b.entries.length);
        if (books.length && opts.worldsDir) {
            const wi = buildWorldInfo(books, settings.replacePronouns);
            const worldName = writeWorldFile(opts.worldsDir, card.data.name || uuid, wi);
            card.data.extensions = card.data.extensions || {};
            card.data.extensions.world = worldName;
            world = { name: worldName, count: wi.count, books: books.length };
            console.log(`[Janitor] ✅ 로어북 ${books.length}개 → 월드 "${worldName}" (엔트리 ${wi.count}개) 저장 및 주 로어북으로 연결`);
        }

        // V2 카드를 PNG에 다시 임베드 (chara + ccv3 둘 다 교체하여 충돌 방지)
        const newB64 = Buffer.from(JSON.stringify(card), 'utf8').toString('base64');
        const pngBuf = rebuildPng(avatarPngBuf, { chara: newB64, ccv3: newB64 });

        return {
            pngBuf,
            charName: card.data.name || uuid,
            originalName: shownOriginal,
            world,
            warnings
        };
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

    // ── 메인 라우트: 추출 + ST characters 폴더에 직접 저장 ─────────
    // ST의 /api/characters/import 를 거치지 않고 파일을 직접 써서
    // "Unsupported format: undefined" 문제를 원천적으로 회피한다.
    router.post('/fetch-and-save', async (req, res) => {
        try {
            const { url, nativeApiData, lorebooks } = req.body;
            if (!url) return res.status(400).json({ success: false, error: 'URL이 필요합니다.' });
            const settings = loadSettings(req);

            const m = url.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
            if (!m) return res.status(400).json({ success: false, error: 'URL에서 UUID를 찾을 수 없습니다.' });
            const uuid = m[0];

            const { pngBuf, charName, originalName, world, warnings } = await buildFinalPng(uuid, url, nativeApiData, {
                settings,
                lorebooks: settings.linkLorebook ? lorebooks : [],
                worldsDir: req.user?.directories?.worlds,
            });

            // ST 1.12+ 멀티유저 구조: req.user.directories.characters 가
            // 현재 로그인한 유저의 캐릭터 폴더 절대경로를 제공한다.
            // (단일 유저 모드에서도 default-user 기준으로 채워짐)
            const charactersDir = req.user?.directories?.characters;
            if (!charactersDir) {
                console.error('[Janitor] req.user.directories.characters 를 찾을 수 없음. ST 버전이 너무 오래되었거나 미들웨어 순서 문제일 수 있음.');
                return res.status(500).json({
                    success: false,
                    error: '캐릭터 폴더 경로를 찾을 수 없습니다 (req.user.directories.characters 없음). ST 버전을 확인하세요.'
                });
            }

            if (!fs.existsSync(charactersDir)) {
                fs.mkdirSync(charactersDir, { recursive: true });
            }

            const safeName  = sanitizeFileName(charName);
            const finalPath = getUniquePath(charactersDir, safeName);

            fs.writeFileSync(finalPath, pngBuf);
            console.log(`[Janitor] ✅ 캐릭터 파일 저장 완료: ${finalPath}`);

            res.json({
                success:  true,
                charName: charName,
                originalName: originalName || '',
                fileName: path.basename(finalPath),
                world: world,
                warnings: warnings || []
            });

        } catch (err) {
            console.error('[Janitor 플러그인 에러]', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });
    // ── 설정: ST 확장 패널(체크박스)이 읽고 쓴다. 브릿지 스크립트도 linkLorebook 을 읽는다. ──
    router.get('/settings', (req, res) => {
        try { res.json({ success: true, settings: loadSettings(req) }); }
        catch (err) { res.status(500).json({ success: false, error: err.message }); }
    });
    router.post('/settings', (req, res) => {
        try { res.json({ success: true, settings: saveSettings(req, req.body && req.body.settings) }); }
        catch (err) { console.error('[Janitor 플러그인 에러]', err.message); res.status(500).json({ success: false, error: err.message }); }
    });

    // ── 메인 라우트: 로어북(Scripts) 엔트리 → ST World Info로 저장 ──
    router.post('/save-worldbook', async (req, res) => {
        try {
            const { bookName, entries } = req.body;
            if (!Array.isArray(entries) || entries.length === 0) {
                return res.status(400).json({ success: false, error: '엔트리 데이터가 없습니다.' });
            }

            // ST 1.12+ 멀티유저 구조: req.user.directories.worlds
            const worldsDir = req.user?.directories?.worlds;
            if (!worldsDir) {
                console.error('[Janitor] req.user.directories.worlds 를 찾을 수 없음.');
                return res.status(500).json({
                    success: false,
                    error: 'worlds 디렉토리를 찾을 수 없습니다 (req.user.directories.worlds 없음). ST 버전을 확인하세요.'
                });
            }
            if (!fs.existsSync(worldsDir)) fs.mkdirSync(worldsDir, { recursive: true });

            const settings = loadSettings(req);
            const wantedName = cleanBookName(bookName) || 'JanitorLorebook';
            const wiData = buildWorldInfo([{ name: wantedName, entries }], settings.replacePronouns);
            const worldName = writeWorldFile(worldsDir, wantedName, wiData);
            console.log(`[Janitor] ✅ 로어북 저장 완료: ${worldName} (엔트리 ${wiData.count}개)`);

            res.json({
                success:  true,
                fileName: worldName,
                count:    wiData.count
            });

        } catch (err) {
            console.error('[Janitor 플러그인 에러]', err.message);
            res.status(500).json({ success: false, error: err.message });
        }
    });
}

module.exports = { init, info, _test: { cleanCharName, cleanBookName, replacePronounMacros, buildWorldInfo, mergeSettings, applyFieldFilter } };
