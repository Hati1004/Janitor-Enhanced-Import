# JanitorAI Enhanced Importer (for SillyTavern)

JanitorAI의 캐릭터 카드(PNG)와 로어북(Scripts)을 SillyTavern으로 바로 가져올 수 있게 해주는 확장입니다.

> ⚠️ JanitorAI 쪽 구조 변경으로, URL을 직접 입력해서 가져오는 방식은 더 이상 동작하지 않습니다.
> 아래 **Tampermonkey 브릿지 스크립트가 필수**이며, 이걸 통해서만 캐릭터/로어북을 가져올 수 있습니다.

이 저장소는 세 부분으로 구성되어 있습니다.

1. **Tampermonkey 브릿지 스크립트** (`janitor-bridge_user.js`) — janitorai.com 페이지에서 버튼 한 번으로 캐릭터/로어북을 SillyTavern으로 전송합니다.
2. **백엔드 플러그인** (`backend_plugin/janitor.js`) — 브릿지 스크립트가 보낸 데이터를 실제로 캐릭터 카드(PNG)나 로어북(World Info)으로 저장하는 서버 쪽 코드입니다.
3. **SillyTavern 확장** (`index.js`, `manifest.json`, `style.css`) — 설치 안내를 보여주는 패널입니다. 필수는 아니지만 설치해두면 좋습니다.

---

## 1. Tampermonkey 브릿지 스크립트 설치 

1. 브라우저에 [Tampermonkey](https://www.tampermonkey.net/) 확장을 설치합니다 (Chrome, Edge, Firefox 등 지원).
2. Tampermonkey 대시보드 → **새 스크립트 만들기** → 기존 내용을 지우고 `janitor-bridge_user.js` 파일 내용을 전부 붙여넣기 → 저장 (Ctrl+S)
3. janitorai.com에 접속하면:
   - 캐릭터 페이지: 화면에 **"📤 ST로 보내기"** 버튼이 생깁니다.
   - 로어북(Scripts) 편집 페이지: 마찬가지로 전송 버튼이 뜨고, 클릭 시 저장할 이름을 확인/수정하는 창이 뜹니다.
4. 처음 사용 시 SillyTavern 서버 주소를 물어보면 기본값(`http://127.0.0.1:8000`)을 확인하거나 본인 환경에 맞게 입력하세요. (Tampermonkey 메뉴 아이콘 우클릭 → 메뉴 명령어에서 나중에 다시 바꿀 수 있습니다.)
5. JanitorAI 인증 토큰을 물어보면, 브라우저 개발자도구(F12) → Network 탭에서 janitorai API 요청의 `Authorization: Bearer ...` 값 중 `Bearer` 뒤의 문자열만 입력하면 됩니다.

## 2. 백엔드 플러그인 설치 

브릿지 스크립트가 보낸 요청을 실제로 처리하려면 서버 쪽 플러그인도 설치해야 합니다.

1. `backend_plugin/janitor.js`를 SillyTavern 서버의 `plugins` 폴더에 **파일 하나로 그대로** 복사합니다. (폴더로 감쌀 필요 없이, 파일명도 `janitor.js` 그대로 두면 됩니다.)
   ```
   SillyTavern/plugins/janitor.js
   ```
   (`plugins` 폴더가 없으면 SillyTavern 루트에 새로 만들어 주세요.)
2. **webp→PNG 변환용 패키지 설치** — JanitorAI 아바타는 대부분 webp 포맷이라, 이 패키지가 없으면 캐릭터 임포트 시 에러가 납니다. `plugins` 폴더 안에 있는 `node_modules`를 참조하므로, `plugins` 폴더에서 설치합니다.
   ```bash
   cd SillyTavern/plugins
   npm install sharp
   ```
3. SillyTavern의 `config.yaml`에서 서버 플러그인이 활성화되어 있는지 확인합니다.
   ```yaml
   enableServerPlugins: true
   ```
4. SillyTavern 서버를 **재시작**합니다. 콘솔에 플러그인 로드 로그가 뜨면 정상입니다.

## 3. SillyTavern 확장 설치 (안내용 패널)

기능은 없고 "브릿지 스크립트를 설치하세요"라는 안내 패널만 추가됩니다. 원하면 설치하세요.

1. SillyTavern 실행 → 좌측 상단 **확장(Extensions)** 메뉴 → **Install Extension** 클릭
2. 이 저장소 URL을 붙여넣고 설치
   ```
   https://github.com/Hati1004/Janitor-Enhanced-Import
   ```
   (또는 저장소를 zip으로 받아서 `SillyTavern/public/scripts/extensions/third-party/` 폴더에 압축 해제해도 됩니다)
3. SillyTavern을 재시작하고, 확장 목록에서 **JanitorAI Enhanced Importer**가 활성화되어 있는지 확인합니다.

---

## v2 변경점 (재니터 "클론만 허용" 대응)

**로어북 (클론 버튼 연동)**
- 캐릭터 페이지의 로어북 목록에서 **Clone script** 버튼 바로 옆에 **📚 ST로 보내기** 버튼이 생깁니다.
  누르면 대신 클론을 눌러 주고 → 복제본 내용을 읽어서 → ST World Info로 저장 → 원래 캐릭터 페이지로 돌아옵니다. (클릭 1번)
- 복제본은 내 재니터 계정에 `(clone)` 이름으로 하나씩 남습니다. 필요 없으면 재니터 My scripts에서 지우세요.
- 이름은 클론 이름의 `(clone)`을 뗀 원래 로어북 이름으로 저장됩니다.

**캐릭터 + 로어북 연결**
- 캐릭터 페이지 왼쪽 아래 **🧩 캐릭터+로어북 연결 전송** 버튼 → 같이 보낼 로어북을 고르면 캐릭터와 함께 전송됩니다.
- 고른 로어북은 **하나로 합쳐서** 캐릭터 이름의 World Info로 저장되고, ST 캐릭터의 **주 로어북(Character Lore)** 으로 자동 연결됩니다.
- 캐릭터만 보내려면 기존 **📤 ST로 보내기**를 쓰세요.

**가져올 때 깔끔하게 (ST 확장 패널 체크박스 1개)**
- ST 확장(Extensions) 메뉴 → **🎭 JanitorAI → ST 자동 추출기** 패널의 **"캐릭터 시트와 그리팅만 가져오기"** (기본: 켜짐)
  - 켜면 제작자 · 제작자의 메모 · 캐릭터 버전 · 태그 · 성격 요약(재니터 소개글)을 비웁니다.
  - 캐릭터 설명(시트), 첫 인사말·대체 인사말, 시나리오, 예시 대화는 그대로 들어옵니다.
- 아래는 항상 적용됩니다: 캐릭터 이름 읽어오기(시트의 `Name:` 줄 우선, 없으면 제목의 `이름 | 설정` 앞부분, 그다음 재니터 이름 칸. 풀네임이 아니라 이름만, `Rhodes`처럼 첫 글자만 대문자: `Ares Darkh` → `Ares`), `{{obj}}` `{{sub}}` `{{poss}}` → `{{user}}` / `{{user}}'s` 치환(캐릭터·로어북), 재니터 크레딧 문구 제거, 로어북 중복 엔트리 제거.
- 로어북을 따로 보낼 때는 저장 전에 **이름 입력 창**이 뜨고, 원래 로어북 이름(예: `Ares NPCs`)이 미리 들어 있습니다.
- 설정은 서버 플러그인이 `janitor-settings.json`(플러그인 파일 옆)에 저장합니다.

**업데이트 방법**: 플러그인 파일 교체 → ST 서버 재시작 → ST 브라우저 새로고침(확장 패널 갱신) → Tampermonkey 스크립트 내용 교체.

> 클론 버튼 연동은 재니터 사이트 내부 구조에 의존합니다. 안 읽히면 F12 콘솔의 `[JAI-...]` 로그를 확인해 주세요.

## 사용 방법

### 캐릭터 카드 가져오기
- janitorai.com 캐릭터 페이지에서 Tampermonkey **"📤 ST로 보내기"** 버튼 클릭 → 서버가 자동으로 캐릭터 폴더에 저장합니다.
- 저장 후 SillyTavern의 캐릭터 목록이 바로 안 보이면 새로고침(F5)하세요.

### 로어북(Scripts) 가져오기
- janitorai.com의 Scripts 편집 화면에서 Tampermonkey **"📤 ST로 보내기"** 버튼 클릭
- 뜨는 창에서 저장할 로어북 이름을 확인하고 확인 누르면, SillyTavern의 World Info(로어북) 목록에 바로 추가됩니다.
  
---

## 문제 해결

- **PC 올바른 위치**
PC: `~public/scripts/extensions/third-party/Janitor-Enhanced-Import` 폴더 안에 `index.js`, `manifest.json`, `style.css`. 
`~GitHub/SillyTavern/plugins` 폴더 안에 `janitor.js`

 ```
Q. 404 Not Found 에러가 뜹니다.
  A. `janitor.js`가 `plugins` 폴더에 제대로 들어가지 않았거나, `config.yaml`에서 플러그인 설정이 켜지지 않은 것입니다. 서버 창을 껐다 켜보세요.
Q. ST 눌렀을때 임포트 실패 401 등
- 토큰 값은 로그인 세션이라 보안 때문에 시간 지나면 계속 바뀝니다. 본인 새 로그인 토큰 다시 복붙 해서 쓰면 됩니다 (재니터 홈페이지 창에서 Tampermonkey 누른 후 JanitorAI 토큰 재설정 본인 키 입력).
Q. 로어북 엔트리를 못 찾음
- 로어북 소스 네모 창 끝까지 보이는지 확인하세요.
```
## 주의사항

이 확장은 JanitorAI의 비공식 API/페이지 구조에 의존합니다. JanitorAI 쪽 구조가 바뀌면 일부 기능이 동작하지 않을 수 있습니다.

---

## v2.6.0 — ST 1.19 "Chat integrity check failed" 대응

증상: 캐릭터를 열고 첫 채팅이 저장될 때 `ERROR: Chat integrity check failed while saving the file.` 팝업이 뜨고 새로고침됨.
ST 소스(1.19.1)를 직접 읽고 실제 서버에 붙여 재현·검증한 내용입니다.

- **원인**: 채팅 저장 때 클라이언트가 가진 무결성 slug 와 디스크에 있는 같은 이름 채팅 파일의 slug 가 다르면 서버가 거부합니다.
  새 캐릭터는 채팅 파일이 아직 없어서 ST 가 첫 채팅을 즉석에서 만들며 slug 를 새로 발급하는데,
  이 순간에 저장이 겹치면(느린 PC, 무거운 프리셋 등) 같은 파일에 다른 slug 가 두 번 써서 충돌합니다.
  (카드 쪽 `chat` 이름 고정은 2.5.0 에서 이미 해 두었습니다.)
- **해결 1 — 첫 채팅 파일 미리 만들기** (서버 플러그인, 패널 체크박스 기본 켜짐):
  가져올 때 인사말(+대체 인사말 스와이프)이 들어 있는 첫 채팅 파일과 slug 를 플러그인이 먼저 만들어 둡니다.
  ST 는 "이미 있는 채팅"을 불러오기만 하므로 새 채팅을 만드는 경쟁 구간이 사라집니다. 이미 있는 파일은 건드리지 않습니다.
- **해결 2 — 자동 복구** (`chat-guard.js`, 패널 체크박스 기본 켜짐): 그래도 integrity 오류가 나면 디스크의 그 채팅을 읽어서
  **인사말만 있는 새 채팅(메시지 0~1개, 유저 메시지 아님)일 때만** 팝업 없이 다시 저장합니다.
  실제 대화가 있는 채팅은 건드리지 않고 ST 의 원래 `OVERWRITE` 경고가 그대로 뜹니다.
- **진단 로그**: 패널의 "저장 진단 로그 복사"를 누르면 최근 채팅 저장/캐릭터 편집 요청 결과(상태코드, 파일명, 메시지 수, 복구 여부)가 복사됩니다.
  오류가 계속되면 이 로그를 붙여넣어 주세요.

업데이트: `backend_plugin/janitor.js`(→ `SillyTavern/plugins/`), `index.js`, `chat-guard.js`, `manifest.json` 교체 후 ST 재시작.
`janitor-bridge_user.js`는 2.5.0 과 동일합니다 (바꾸지 않았습니다).
