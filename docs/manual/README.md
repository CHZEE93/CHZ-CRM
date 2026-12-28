# 사용자 매뉴얼 (docs/manual)

실제 사용자가 보는 한국어 매뉴얼 PPT를 **원본 + 실서버 화면 캡처**로 다시 만들 수 있게 한 폴더입니다. Phase가 끝날 때마다 아래 절차로 갱신합니다.

| 파일 | 역할 |
|---|---|
| `CHZ-CRM-사용자매뉴얼.pptx` | 산출물(16:9). 아래 "생성" 단계를 돌리면 **로컬에만 생깁니다(git에 올리지 않습니다 — `.gitignore`)** |
| `content/manual.yaml` | **원본** — 장·슬라이드·따라하기 단계·주의·팁·스크린샷 이름·자르는 영역·번호 표시·대상 역할. 기능이 바뀌면 이 파일만 고칩니다 |
| `screenshots/<장>-<이름>.png` / `.json` | 캡처. `.json`에는 화면에 보인 글자(문구 점검용)와 눌러야 할 요소의 좌표(번호 표시용)가 있습니다 |
| `screenshots/menus.json` | 역할별로 실제 보이는 메뉴(0장 "역할별로 보이는 메뉴" 표의 원천) |
| `frontend/scripts/manual-screenshots.mjs` | 캡처 스크립트(밝은 테마·폭 1440, 빈 DB + 시드 + 스크립트가 API로 만드는 가상 데이터) |
| `scripts/manual-backend.sh` | 캡처용 백엔드(별도 Compose 프로젝트 `manual`)를 올리고 내립니다 |
| `scripts/build-manual.mjs` | 원본 + 스크린샷 → pptx. 문구 점검·생성물 검증 포함 |

생성 도구는 `pptxgenjs` 4.0.1, 원본 해석은 `yaml` 2.9.1을 씁니다. 둘 다 **`frontend/package.json`의 `devDependencies`**(버전 고정, `package-lock.json` 갱신)에만 있고 `frontend/src`가 가져다 쓰지 않으므로 운영 번들·이미지에 들어가지 않습니다(`npm run build` 결과 `dist`에 없음을 확인).

## 재생성 방법

환경 준비 → 백엔드 → 캡처 → 생성 순서입니다.

### 1. 환경 준비

- Node 24 이상, 저장소 루트에서 `cd frontend && npm ci` (Playwright Chromium이 없으면 `npx playwright install chromium`).
- Docker: 이 PC에서는 WSL root 셸에서 WSL 소켓으로 씁니다(`AGENTS.md` §4-1). Windows에서는 `wsl -u root -- bash <스크립트>`로 부르면 됩니다.
- 다른 작업과 겹치지 않는 포트를 정합니다(기본 DB 55471, API 18171, 프론트 개발 서버 5199 — 바꾸려면 아래 선택 변수).

필요한 환경 변수(**값은 적지 않습니다** — 실행할 때 직접 정합니다):

| 이름 | 용도 |
|---|---|
| `CRM_MANUAL_ADMIN_PASSWORD` | 시드 최초 관리자 비밀번호(12자 이상) |
| `CRM_MANUAL_USER_PASSWORD` | 시드 개발 사용자 3명(영업 담당자·영업 관리자·연동 운영자)의 공통 비밀번호(12자 이상) |
| `CRM_MANUAL_ADMIN_EMAIL` | (선택) 최초 관리자 이메일. 기본 `admin@example.invalid` |
| `CRM_MANUAL_DB_PORT` · `CRM_MANUAL_API_PORT` · `CRM_MANUAL_PORT` | (선택) DB·API·프론트 개발 서버 포트 |
| `CRM_MANUAL_ORIGIN` | (선택) 백엔드가 허용할 프론트 출처. 기본 `http://localhost:5199`(`CRM_MANUAL_PORT`를 바꾸면 같이 바꿉니다) |
| `CRM_DEV_API` | 캡처 스크립트가 붙을 API 주소(`http://127.0.0.1:<API 포트>`) |
| `CRM_MANUAL_DEBUG_DIR` | (선택) 실패한 장면의 화면을 이 폴더에 남깁니다(디버깅용, 커밋하지 않습니다) |
| `DOCKER_HOST` | Docker 엔진 주소(WSL 소켓) |

### 2. 백엔드 준비 (빈 DB → README 시드 → api + 전달 Worker)

```sh
# WSL root 셸에서
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock
cd /mnt/c/Users/user/orca/workspaces/chz-crm/rainbowfish        # 저장소 경로
export CRM_MANUAL_ADMIN_PASSWORD=...   # 직접 정함
export CRM_MANUAL_USER_PASSWORD=...    # 직접 정함
bash scripts/manual-backend.sh down    # 이전 실행의 컨테이너·볼륨을 지움(이 프로젝트만)
bash scripts/manual-backend.sh up      # 빈 DB → 마이그레이션 → 시드 → api → Worker, 헬스 대기
```

`manual-backend.sh up`은 `mvp-acceptance.md` §1-3~1-4와 같은 순서(마이그레이션 → `provisioning admin` → `provisioning dev-users` → api → Worker)로 시드까지 하며, 가상 기업 이름과 `example.invalid` 이메일만 씁니다. `down`은 자기 프로젝트(`manual`)만 내립니다.

### 3. 캡처

Node가 있는 셸(Windows PowerShell 가능)에서, 2단계와 같은 비밀번호로:

```sh
cd frontend
export CRM_DEV_API=http://127.0.0.1:18171
export CRM_MANUAL_ADMIN_PASSWORD=...  CRM_MANUAL_USER_PASSWORD=...
npm run manual:screenshots
```

결과는 `docs/manual/screenshots/`에 쌓입니다(실행 때마다 이전 .png·.json을 지우고 다시 만듭니다). 장면이 하나라도 실패하면 종료 코드 1과 실패 목록을 출력합니다. 데이터가 쌓이는 흐름(고객 등록·견적 수락 등)이라 **다시 캡처하려면 2단계의 `down` → `up`으로 빈 DB에서 시작**합니다.

### 4. 생성

```sh
cd frontend && npm run manual:build        # 또는 저장소 루트에서: node scripts/build-manual.mjs
```

- 원본이 참조하는 스크린샷(.png·.json)이 하나라도 없으면 **실패**합니다(빈 그림으로 넘어가지 않습니다).
- 원본의 「화면 문구」가 해당 슬라이드의 캡처(또는 `textFrom`으로 적은 캡처)에 보인 글자와 다르면 **불일치 목록을 출력하고 실패**합니다.
- 번호 표시 대상이 자르는 영역(`crop`)과 겹치지 않으면 실패합니다. 글이 상자를 넘칠 수 있으면 경고합니다(보수적인 추정이라 실제로는 맞는 경우가 있습니다 — 생성된 pptx를 열어 확인).
- 만든 pptx를 다시 열어 슬라이드 수·슬라이드별 그림 수·자리표시자·빈 글 조각을 확인합니다.

생성된 pptx를 이미지로 보고 싶으면(선택, LibreOffice가 있을 때): `soffice --headless --convert-to pdf --outdir <폴더> docs/manual/CHZ-CRM-사용자매뉴얼.pptx` 뒤 PDF를 이미지로 변환합니다.

## 원본을 고치는 법

`content/manual.yaml` 위쪽 주석에 쓰는 법이 있습니다. 요점:

- 화면에 뜨는 글자는 「 」로 감쌉니다 — 생성 도구가 캡처와 대조합니다. 캡처를 보고 글자 그대로 씁니다. 그 슬라이드 캡처에 없는 글자(예: 확인 창 문구)는 `textFrom`에 그 글자가 보이는 캡처를 적습니다. 캡처 스크립트의 `snap()`을 하나 더 두면 됩니다.
- 숫자로 된 규칙(비밀번호 길이·잠금 횟수·ID 형식 등)은 확인한 문서·화면만 쓰고 출처 파일을 주석으로 남깁니다.
- 스크린샷에서 자를 영역은 `crop`(CSS px, 원본 폭 1440), 눌러야 할 곳은 `marks`(캡처 스크립트의 `snap(page, 이름, { 키: 요소 })`에서 정한 키)와 단계 번호로 적습니다. 번호 표시는 캡처가 남긴 좌표로 생성 도구가 그립니다.
- 가상 데이터만 씁니다(회사·사람 이름은 가상, 이메일은 `example.invalid`). 비밀번호·내부 주소·초기 비밀번호 값은 쓰지 않습니다. 접속 주소는 "관리자가 안내한 주소"로 씁니다.
- 역할 이름은 실제 화면·문서의 것(영업 담당자·영업 관리자·운영 관리자·연동 운영자)을 씁니다.

## Phase별 갱신 체크리스트

1. 이번 Phase에서 바뀐 화면을 확인한다(변경 요약·QA 보고서).
2. 백엔드를 빈 DB로 다시 올리고(`down` → `up`) 캡처를 돌린다. 바뀐 화면이 있으면 `manual-screenshots.mjs`의 해당 장면도 고친다. **일부만 다시 찍지 않고 처음부터 한 번에 돌린다**(코드가 섞이지 않게).
3. `content/manual.yaml`을 고친다(문구·단계·자르는 영역·번호 표시, 새 기능은 슬라이드 추가, 없어진 기능은 삭제). 「문구」는 캡처에서 본 글자 그대로.
4. 생성한다(`npm run manual:build`). 불일치 0건·검증 통과 확인.
5. 생성된 pptx를 PowerPoint로 열어 표지·목차·장별 슬라이드를 눈으로 본다(글이 넘치거나 그림이 뭉개지지 않았는지).
6. 아래 **버전 이력**에 한 줄 추가하고 `content/manual.yaml`의 `meta`(version·baselineLabel·date·history)를 같은 내용으로 고친 뒤 다시 생성한다.
7. 저장소 `AGENTS.md`의 "Phase 종료 시: 사용자 매뉴얼 갱신(docs/manual) — 변경 화면 재캡처·버전 이력" 항목을 확인하고 커밋한다.

## 넘침·자른 영역 확인 (2026-12-27)

- v1.1 pptx를 PowerPoint 16으로 열어 글 상자마다 실제 글 높이를 쟀고(넘침 0건) 92장을 이미지로 뽑아 봤습니다. 생성 도구의 「넘칠 수 있다」 경고는 보수적 추정이며 실측에서는 넘치지 않습니다.
- PowerShell의 COM 호출은 이 PC에서 인터페이스 미등록 오류가 납니다. VBScript(`cscript`)로 부르면 됩니다.

## 버전 이력

| 버전 | 기준 | 날짜 | 내용 |
|---|---|---|---|
| v1.0 | MVP · `main` `09ef1d9` | 2026-12-20 | 첫 판. 0~10장(10장은 알려진 한계). **화면은 `main` 09ef1d9가 아니라 `develop` `c4959ac`에서 캡처했습니다.** 두 커밋의 화면 차이는 글자 크기 2곳(폼 소제목, 활동 날짜 머리 — `fix/p5-type-remainder`) 뿐입니다 |
| v1.1 | PHASE 6 · `develop` `66444c3` + `fix/qa2-p6` `4b6a76e` | 2026-12-27 | 홈, 다시 로그인(사용자 전환), ERP 상태 자동 확인, ERP 매핑 점검, 코드 수정 창, 역할·권한, 파이프라인 단계를 더하고 "아직 화면이 없는 메뉴" 슬라이드를 뺐습니다. 다시 로그인·뒤로 가기 안내와 감사 기록 화면은 `fix/qa2-p6` 동작 기준입니다 |
| v1.2 (원고) | PHASE 7 · `fix/p7-qa1` `c849c12`(임시, 최종 HEAD 미정) — 캡처 전 | 2026-12-28 | 단계별 로그인 잠금과 잠금 해제, 화면 자동 가림, 다른 탭의 사용자 전환, 재개 담당자 선택, 접근 권한이 없는 거래, 담당자 경고, 등록할 수 없는 이메일. **pptx는 아직 만들지 않았습니다** |

## v1.1에서 넣지 않은 것

- 목차·`manual.yaml`의 `nextVersion`에 같은 내용이 있습니다.
- 화면별 설명을 넣지 않은 곳: 활동 기록 목록(`/activities`), 담당자 목록·상세(`/contacts`), 영업기회 소유자 이관·재개 화면, 견적 거절 기록·철회 화면, 견적·영업기회 이외 상세의 탭별 설명.
- 캡처에 없어 「 」 없이 적은 안내: ERP 상태 자동 확인을 멈춘 안내, 홈의 빈 안내·전체 보기, 역할 저장·비활성화의 거부 사유, 매핑 점검의 조회 전용 안내.

## v1.1 캡처 기준

- 대부분의 화면은 `develop` `66444c3`에서 찍었습니다. `0-relogin-home`·`9-audit` 두 화면은 여기에 `fix/qa2-p6` `4b6a76e`를 합친 코드에서 찍었습니다.
- 캡처 스크립트는 시작할 때 `screenshots/`의 .png·.json을 모두 지우고 앞 장면이 만든 데이터에 기대므로 일부만 찍을 수 없습니다. 필요한 화면만 바꿀 때는 처음부터 한 번 돌린 뒤 나머지를 git에서 되돌립니다.


## v1.2 캡처 대기

아래 캡처가 없어 지금은 생성(`npm run manual:build`)이 실패합니다. 장면은 `manual-screenshots.mjs`에 넣어 두었고(**한 번도 실행하지 않았습니다**), 최종 HEAD가 정해지면 그 코드로 처음부터 한 번에 찍습니다. 원고 기준은 `fix/p7-qa1` `c849c12`(임시)입니다. `marks 키`는 원고가 기대하는 `snap()`의 이름입니다.

| 새 캡처 | 장면 | marks 키 |
|---|---|---|
| `0-version-conflict` | 고객사 수정 창을 연 뒤 다른 곳에서 먼저 저장하고 「저장」을 누른 창 | `reload`, `save` |
| `0-login-locked` | 같은 계정으로 5번 틀린 뒤 한 번 더 시도해 잠금 안내가 보이는 로그인 화면(5번째 실패 자체는 일반 실패 안내) | — |
| `0-logout-confirm` | 견적 품목을 고친 상태에서 「로그아웃」을 누른 확인 창 | `keep`, `leave` |
| `2-lead-reopen-owner` | 담당자가 비활성인 부적격 Lead의 재개 창(영업 관리자) | `reason`, `owner`, `submit` |
| `3-opp-reopen-owner` | 담당자가 비활성인 실패 영업기회의 재개 창 | `reason`, `owner`, `submit` |
| `4-task-restricted` | 볼 수 없는 영업기회가 연결된 Task가 보이는 목록 | `restricted` |
| `9-user-new-rejected` | 이미 쓰는 이메일로 「등록」한 직후의 등록 창 | `email` |
| `9-user-unlock` | 「로그인 잠금 해제」를 누른 직후의 상세 창과 성공 안내 | `unlock` |
| `9-role-warning` | 열린 Lead·영업기회를 가진 사용자의 조회 권한이 빠지게 저장한 직후 | `warning`, `close` |

내용이 바뀌어 다시 찍어야 하는 기존 캡처(8개). 장면과 marks 키는 지금 스크립트의 것을 그대로 씁니다.

| 다시 찍을 캡처 | 바뀐 것 |
|---|---|
| `0-session-expired` | 화면 가림·새 안내 문구 |
| `9-user-drawer` | 「로그인 잠금 해제」 버튼(`crop`도 확인) |
| `9-roles` · `9-roles-copy` · `9-roles-edit` · `9-roles-state` · `9-roles-deactivate` | 권한 편집표의 권한 코드가 없어짐(`9-roles-deactivate`도 확인 창 뒤에 코드가 보이게 찍혀 있음) |
| `9-audit` | 행위·대상·항목 이름과 요청 참조 종류의 한글 표시 |

새 슬라이드는 `crop`이 없으니 캡처를 보고 정합니다.

### 확인 필요

최종 HEAD가 나오면 대조합니다. 모두 `content/manual.yaml`의 `version-conflict-cases` 슬라이드(마지막 줄만 `version-conflict`)이며, `c849c12`에는 아직 없는 동작(2차 리뷰 F1~F4 수정 중)입니다.

| 문장 | 항목 |
|---|---|
| "상품과 진행 단계 수정은 불러온 뒤 저장해도, 내가 고치지 않은 칸의 다른 사람 변경을 되돌리지 않습니다." | F1·F2 |
| "단계 이동 확인 창도 창을 연 때가 기준입니다." (Lead 단계 이동 확인 창) | F3 |
| "역행 사유를 적는 사이 먼저 저장되면 창과 사유가 남고 창 안에 안내가 보입니다." | F4 |
| 셋째 단계 "내가 고친 칸과 같은 칸을 다른 사람도 고쳤으면 내 값이 저장되니 …" — 사용자 역할 변경 창은 고른 목록 전체를 저장합니다(F6, 고치지 않음) | F6 |
