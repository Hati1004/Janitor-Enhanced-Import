# JanitorAI Enhanced Importer (for SillyTavern)

JanitorAI의 캐릭터 카드(PNG)와 로어북(Scripts)을 SillyTavern으로 바로 가져올 수 있게 해주는 확장입니다.

> ⚠️ JanitorAI 쪽 구조 변경으로, URL을 직접 입력해서 가져오는 방식은 더 이상 동작하지 않습니다.
> 아래 **Tampermonkey 브릿지 스크립트가 필수**이며, 이걸 통해서만 캐릭터/로어북을 가져올 수 있습니다.

이 저장소는 세 부분으로 구성되어 있습니다.

1. **Tampermonkey 브릿지 스크립트** (`janitor-bridge_user.js`) — janitorai.com 페이지에서 버튼 한 번으로 캐릭터/로어북을 SillyTavern으로 전송합니다.
2. **백엔드 플러그인** (`backend_plugin/janitor.js`) — 브릿지 스크립트가 보낸 데이터를 실제로 캐릭터 카드(PNG)나 로어북(World Info)으로 저장하는 서버 쪽 코드입니다.
3. **SillyTavern 확장** (`index.js`, `manifest.json`, `style.css`) — "무엇을 가져올지" 고르는 체크박스 패널입니다. (제작자 메모/태그/성격 요약 등, 대명사 치환, 로어북 연결 on/off) 설정은 서버 플러그인에 저장됩니다.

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

## 3. SillyTavern 확장 설치 (가져오기 설정 패널)

확장 메뉴 → **JanitorAI → ST 가져오기 설정** 에서 체크박스로 가져올 항목을 고릅니다. (서버 플러그인 `janitor.js` 가 새 버전이어야 저장됩니다)

1. SillyTavern 실행 → 좌측 상단 **확장(Extensions)** 메뉴 → **Install Extension** 클릭
2. 이 저장소 URL을 붙여넣고 설치
   ```
   https://github.com/Hati1004/Janitor-Enhanced-Import
   ```
   (또는 저장소를 zip으로 받아서 `SillyTavern/public/scripts/extensions/third-party/` 폴더에 압축 해제해도 됩니다)
3. SillyTavern을 재시작하고, 확장 목록에서 **JanitorAI Enhanced Importer**가 활성화되어 있는지 확인합니다.

---

## 사용 방법

### 캐릭터 카드 가져오기 (로어북 연결 포함)
- janitorai.com 캐릭터 페이지에서 **"📤 ST로 보내기"** 한 번 → 캐릭터 카드가 저장됩니다.
- **이름**은 재니터의 채팅 이름(chat_name)을 우선 쓰고, 없으면 이름칸의 장식(이모지·기호·`| 부제`)을 걷어냅니다. (`KOA | THE VAULT` → `Koa`, 다인캐는 `Cézar & Nikolas`처럼 유지) 원래 이름은 카드 확장 데이터(`janitor_original_name`)에 남습니다.
- 캐릭터에 **연결된 스크립트(로어북)** 가 있으면 같이 읽어서, 여러 개여도 **하나의 월드(주 로어북)** 로 합쳐 저장하고 캐릭터에 연결합니다. (읽을 수 없는 스크립트는 건너뛰고 알려줍니다)
- `{{sub}} {{obj}}` → `{{user}}`, `{{poss}} {{poss_p}}` → `{{user}}'s` 로 캐릭터와 로어북 전체에서 치환됩니다.
- 저장 후 캐릭터 목록이 바로 안 보이면 새로고침(F5)하세요.

### 로어북(Scripts) 단독으로 가져오기 (한 번 클릭)
- 코드 복사가 허용된 스크립트 페이지(`/scripts/...`)에서 **"📚 로어북 ST로 보내기"** 를 누르면 이름 확인창 없이 바로 World Info에 저장됩니다. 이름은 페이지 제목에서 자동으로 가져옵니다.

### 가져올 항목 고르기
- ST 확장 패널 체크박스: 캐릭터 시트 / 첫·대체 인사말 / 시나리오 / 예시 대화 / 성격 요약 / 제작자 메모 / 태그 / 시스템 프롬프트 / 후처리 지침
- **"시트 + 그리팅만"** 버튼을 누르면 캐릭터 시트와 인사말만 들어옵니다. 기본값은 제작자 메모·태그·성격 요약 등이 꺼진 상태입니다.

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
- 로어북 소스 네모 창 끝까지 보이는지 확인하세요. 코드 복사 허용이 꺼진 스크립트는 읽을 수 없습니다.
Q. 캐릭터에 로어북이 안 붙어 옴
- 재니터 캐릭터 페이지에서 F12 콘솔에 `__jaiDebugScripts()` 를 실행해 찾은 스크립트 목록을 확인하세요.
Q. 확장 패널에 '서버 플러그인에 연결하지 못했습니다'
- `plugins/janitor.js` 를 새 버전으로 교체하고 ST 서버를 재시작하세요.
```
## 주의사항

이 확장은 JanitorAI의 비공식 API/페이지 구조에 의존합니다. JanitorAI 쪽 구조가 바뀌면 일부 기능이 동작하지 않을 수 있습니다.
