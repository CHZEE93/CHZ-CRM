# QA-P5 전체 화면 디자인·접근성 점검

- 작성 2026-12-14 · 독립 검수(QA2, Claude) · 제품·테스트 코드 수정 없음(보고만)
- 대상 커밋: `origin/develop` **9ce112c** (= main c13eef4), 브랜치 `qa/p5-ui-a11y`(로컬 커밋만, push 없음)
- 근거는 이 문서에 적은 실행에서 직접 관찰한 값뿐이다. 하지 않은 것은 "미점검(이유)"로 적었다.
- 증거 폴더: `docs/qa/reports/p5-ui-a11y/` — `shots/`(스크린샷 145장), `axe/`(원시 JSON), `keyboard/`(키보드 흐름 로그·스크린샷), `tools/`(실행 스크립트), `aggregate.md`(자동 집계표)
- **재확인(§12)**: P5-01 수정 병합 뒤 `origin/develop` **498b229**(수정 커밋 0222612)에서 다시 측정 → **P5-01 수정 확인**. 증거 `shots-recheck/`, `recheck/`, `axe/recheck-*.json`, `tools/recheck-*.mjs`
- **최종 재확인(§13)**: P5-02~07 수정 병합 뒤 `origin/develop` **e5a5137**에서 결함별 재현·키보드 흐름·c-sr 9곳·axe 전체를 다시 실행 → **Quality Gate CONDITIONAL PASS**(§11). 증거 `final/`, `tools/final-*.mjs`

## 1. 판정 요약

| 항목 | 결과 |
|---|---|
| 스크린샷·넘침 (40개 화면·상태 × 라이트/다크 × 1440/390 = 160회 + 추가 상태 12회 + 본문 넘침 측정 66회) | **FAIL 3화면** — 견적 문서(390·719px 본문 가로 넘침, P5-01), 대시보드(390·719px 문서 세로 넘침, P5-03), 고객사 등록 모달(390px 안내문 찌그러짐, P5-07 낮음). 나머지 PASS |
| axe-core 4.10 (WCAG 2.0/2.1 A·AA + best-practice) | 위반 노드 **serious 90 / minor 4** (critical·moderate 0). 그중 승인된 대비 예외가 아닌 것 **2종**: 견적 품목 빈 안내 빨강 글자(P5-04), Kanban 빈 열 목록 구조(P5-05). 다크 테마 대비 위반 0 |
| 키보드 전용 흐름 (로그인 → 고객사 등록 → 견적 작성 → 승인), 라이트·다크 | **흐름 완주 PASS**(마우스 0회). 결함 2: 임시 저장 뒤 초점 소실(P5-02), 본문 바로가기 없음(P5-06) |
| 디자인 톤(색 토큰·타이포·간격) | 하드코딩 색 0건(토큰 정의부 제외). 타이포 스케일 밖 16px 3곳·13px/700 소제목(P5-08, 낮음) |
| 결함 | **높음 1 · 중간 5 · 낮음 4** (치명 0) → 재확인 뒤 높음 0 · 중간 5 · 낮음 5(P5-11 추가) → **최종(§13): 미해결 높음 0 · 중간 1(P5-03 가로 넘침 잔여) · 낮음 4(P5-08 결정 대기, P5-09 수정 예정, P5-10 재현됨, P5-11 백로그)** → **마지막(§14, 200edbf): 미해결 높음 0 · 중간 0 · 낮음 1(P5-11 백로그)** |
| **Quality Gate 권고** | 최초 CONDITIONAL PASS → §12 PASS → §13 CONDITIONAL PASS → **마지막 CONDITIONAL PASS (§11·§14)** — 결함 기준은 모두 충족, 제한 사항(P5-11 백로그·미점검) 때문 |

## 2. 환경

| 항목 | 값 |
|---|---|
| 백엔드 | compose 프로젝트 `qa2`, 이미지 `chz-crm-qa2-backend:dev`(9ce112c에서 빌드), DB 호스트 포트 55623, API 18623. `DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.sock`(WSL root) |
| 허용 출처 | `CRM_AUTH_ALLOWED_ORIGINS=["http://127.0.0.1:5623","http://localhost:5623","http://127.0.0.1:5624","http://localhost:5624","http://localhost:5173"]` (5624·5173은 시드용 live 스크립트가 쓰는 포트) |
| 시드 | README 순서: `provisioning admin` → `provisioning dev-users`. 계정 4개(관리자·영업 담당자·영업 관리자·연동 운영자). 관리자 생성 사용자 아님 → 첫 로그인 비밀번호 변경 강제 없음(로그인 즉시 셸 진입 확인) |
| 업무 데이터 | 저장소의 실서버 흐름 스크립트를 이 백엔드에 실행해 화면으로 생성: `live-customer/catalog/lead/opportunity/activity/quotation/quotation-transition/integration/dashboard-flow` 9종 **모두 통과**(1차에 customer·lead 2종은 고정 포트 5173이 허용 출처에 없어 403 → 출처 추가 후 재실행 통과 = 환경 오류, 제품 결함 아님). 스크립트가 덮어쓴 `frontend/docs/*` 는 되돌렸다 |
| 프론트 | `vite` 개발 서버 127.0.0.1:5623 (`CRM_DEV_API=http://127.0.0.1:18623`). 빌드본(prod) 아님 — 개발용 가짜 사용자 전환 메뉴가 셸에 있음(점검에 쓰지 않음) |
| 브라우저·도구 | Playwright 1.65.1 Chromium(headless), `@axe-core/playwright@4.10.2`(`npm i --no-save`, 이 워크스페이스 `frontend/node_modules`에만, 커밋 안 함). 프로젝트에는 axe가 없었고 자체 대비 검사(`check:contrast`, `contrast-all`)만 있다 |
| 테마 지정 | `localStorage['chz-crm-theme']` = light/dark + `colorScheme` 에뮬레이션. 매 실행 `html[data-theme]` 값을 기록(전부 지정값과 일치) |

## 3. 대상 화면

"화면 점검 18종" = `frontend/scripts/run-checks.mjs` 의 `CHECKS`(shell·list·detail·form·login·theme·customer·catalog·lead·opportunity·activity·task·approval·accept·quotation·dashboard·integration·admin). 이 점검들은 가짜 응답(mock)으로 도는 반면, 이번 점검은 **실제 백엔드 + 실제 데이터**에서 해당 화면을 열었다.

| 18종 점검 | 이번에 연 화면(역할) |
|---|---|
| shell·theme | 모든 화면의 셸(내비·상단바·아바타 메뉴), 두 테마 |
| login | `/login` |
| list·customer | `/accounts`(빈 상태·오류 상태 포함), `/contacts`, 고객사·담당자 상세, 고객사 등록 모달 |
| catalog | `/products`, 상품 상세 |
| lead | `/leads`, Lead 상세 (영업 관리자) |
| opportunity·detail | `/opportunities` 테이블·Kanban, 영업기회 상세 (영업 관리자·담당자) |
| activity·task | `/activities`, `/tasks`(빈 상태) (영업 관리자) |
| quotation·form·accept | 견적 목록, **견적 문서**(승인대기·작성중), 견적 작성 모달, 승인 요청 모달 |
| approval | **승인함** `/quotes/approvals`(빈 상태 + 대기 1건) |
| dashboard | `/dashboard`(영업 관리자) |
| integration | **연동 요청** `/admin/integrations`, ERP 매핑 점검 (연동 운영자) |
| admin | **관리 메뉴** 사용자·역할·기업 설정·공통 코드·파이프라인·Audit Log (관리자), 개인 환경설정, 404 |

관리자(ADMIN)는 영업 권한이 없어 1차 실행에서 Lead·영업기회·Task·활동·견적·연동 화면이 "이 화면을 볼 권한이 없습니다." 상태로 열렸다. 이 7개는 2차 실행에서 맞는 역할로 다시 열었고, 1차 결과는 `권한 없음 상태` 화면으로 따로 남겼다(권한 없음 표시 자체의 점검 증거).

## 4. 화면 × 모드 × 폭 점검표

판정 기준: 문서 가로 스크롤(scrollWidth > clientWidth), 본문 스크롤 영역(`main.p-body`) 가로 넘침, 문서 세로 넘침, 화면 밖으로 나간 요소, 스크린샷 육안(잘림·겹침), axe 위반 중 **승인된 예외가 아닌 것**. "PASS·예외"는 axe 위반이 `frontend/docs/contrast-exceptions.md` 의 승인 예외(Primary 버튼 #1, 상태 글자 #2, 상태 칩 #3)뿐이라는 뜻이다. 자동 집계 원본: `p5-ui-a11y/aggregate.md`.

| 화면 | 라이트 1440 | 라이트 390 | 다크 1440 | 다크 390 | 비고 |
|---|---|---|---|---|---|
| 로그인 | PASS | PASS | PASS | PASS | |
| 홈(관리자 → `/accounts` 이동) | PASS·예외 | PASS·예외 | PASS | PASS | 관리자는 홈 권한 없음 → 고객사로 이동 |
| 홈(영업 관리자) | PASS | PASS | PASS | PASS | "준비 중" 자리표시 화면 |
| 대시보드 | PASS | **FAIL** P5-03 | PASS | **FAIL** P5-03 | 719px도 FAIL(본문 넘침 측정) |
| Lead 목록 | PASS·예외 | PASS·예외 | PASS | PASS | |
| Lead 상세 | PASS·예외 | PASS·예외 | PASS | PASS | 단계 진행 바는 의도된 가로 스크롤(명세 §5) |
| 영업기회 목록(테이블) | PASS·예외 | PASS·예외 | PASS | PASS | |
| 영업기회 Kanban | **FAIL** P5-05 | **FAIL** P5-05 | **FAIL** P5-05 | **FAIL** P5-05 | axe `listitem` serious |
| 영업기회 상세 | PASS·예외 | PASS·예외 | PASS | PASS | |
| 고객사 목록 | PASS·예외 | PASS·예외 | PASS | PASS | |
| 고객사 목록 빈 상태(미일치 검색) | PASS·예외 | PASS·예외 | PASS | PASS | 안내 + `필터 초기화` 표시 |
| 고객사 목록 오류 상태(API 500 주입) | PASS·예외 | PASS·예외 | PASS | PASS | 오류 배너·요청 참조·다시 시도 표시 |
| 고객사 상세 | PASS·예외 | PASS·예외 | PASS | PASS | |
| 고객사 등록 모달(빈 값·검증) | PASS·예외 | **FAIL** P5-07 | PASS | **FAIL** P5-07 | 하단 안내문 세로 찌그러짐(낮음) |
| 담당자 목록·상세 | PASS·예외 | PASS·예외 | PASS | PASS | |
| Task(빈 상태) | PASS·예외 | PASS·예외 | PASS | PASS | |
| 활동 기록 | PASS | PASS | PASS | PASS | |
| 상품 목록·상세 | PASS·예외 | PASS·예외 | PASS | PASS | |
| 견적 목록 | PASS·예외 | PASS·예외 | PASS | PASS | |
| **견적 문서(승인대기)** | PASS·예외 | **FAIL** P5-01 | PASS | **FAIL** P5-01 | 719px도 FAIL |
| **견적 문서(작성중)** | **FAIL** P5-04 | **FAIL** P5-01·04 | PASS | **FAIL** P5-01 | 719px도 FAIL |
| **승인함**(빈 상태 / 대기 1건) | PASS | PASS | PASS | PASS | |
| **연동 요청** | PASS·예외 | PASS·예외 | PASS | PASS | `모의 주문` 회색 칩 4.27 — 예외 목록 명시 없음(§6 참고) |
| ERP 매핑 점검 | PASS | PASS | PASS | PASS | "준비 중" 자리표시 |
| **관리** 사용자 | PASS·예외 | PASS·예외 | PASS | PASS | |
| **관리** 역할·권한 / 파이프라인 | PASS | PASS | PASS | PASS | 둘 다 "준비 중" 자리표시 |
| **관리** 기업 설정 | PASS | PASS | PASS | PASS | |
| **관리** 공통 코드 | PASS·예외 | PASS·예외 | PASS | PASS | |
| **관리** Audit Log | PASS | PASS | PASS | PASS | |
| 개인 환경설정 | PASS | PASS | PASS | PASS | |
| 404 | PASS | PASS | PASS | PASS | |
| 권한 없음 상태(관리자로 연 7화면) | PASS | PASS | PASS | PASS | 안내 문구 표시, axe 0 |

본문 넘침 별도 측정(`axe/body-overflow.json`, 390·719px × 33화면 = 66회): 60 정상, 6 FAIL(견적 문서 2상태 × 2폭, 대시보드 × 2폭). 콘솔 오류는 로그인 전 `/auth/me` 401(정상)과 오류 상태 화면의 주입 500뿐이었다.

## 5. axe 집계

라이트·다크 × 1440·390 의 160회 + 추가 상태 12회. 노드 수 기준. 노드 예시는 규칙당 3개만 저장(`axe/*.json`).

| impact | 건수 | 비고 |
|---|---|---|
| critical | 0 | |
| serious | 90 | `color-contrast` 86(전부 라이트: 스윕 76 + 추가 상태 10) + `listitem` 4(Kanban, 두 테마 × 두 폭) |
| moderate | 0 | |
| minor | 4 | `aria-allowed-role`(Kanban, 두 테마 × 두 폭) |

`color-contrast` 분류(라이트만, 다크 0). 스윕 76건 + 추가 상태 10건(Kanban·고객사 등록 모달 — 모달은 페이지 전체를 검사해 뒤 화면의 Primary 버튼·회색 칩이 잡힘):

| 대비 · 색(글자/배경) | 요소 | 예시 글자 | 화면 | 판정 |
|---|---|---|---|---|
| 2.74 · #FFF / #5A9DFC | `.p-btn.primary` | ＋ 신규 고객사, 승인 | 목록 대부분, 견적 문서 | 승인 예외 #1(오너 결정) |
| 3.66 · #347DEB / #EEF7FE | `.p-st.doing` | 활성, 접촉중, 자격 확인 | 고객사·담당자·Lead·영업기회 상세, Lead 목록 | 승인 예외 #2(상태 글자) |
| 2.81 · #1F9D8C / #D8F0EC | `.p-chip.success`, `.p-st.priority` | 활성, 사용, ERP 성공 | 상품 상세, 사용자, 공통 코드, 연동 요청 | 승인 예외 #3(상태 칩) |
| 4.46 · #C2410C / #FDEBDF | `.p-chip.check` | 승인됨, ⚠ ERP 조치 필요, 검증 오류 1 | 견적 목록·문서, 연동 요청 | 승인 예외 #3(점검 칩 4.47) |
| 4.15 · #3F6FB0 / #DAE9FF | `.p-chip.info` | 승인대기 | 견적 목록·문서 | 승인 예외 #3(정보 칩) |
| 4.27 · #6B7280 / #EFF1F5 | `.p-chip.gray` | 모의 주문 등 | 연동 요청, 고객사 등록 모달 열린 화면 | **예외 목록에 명시 없음** — 낮음(P5-09) |
| **3.91 · #E5484D / #FFF** | `.p-placeholder-err` | **품목을 1개 이상 추가해주세요.** | 견적 문서(작성중) | **예외 아님 → P5-04** |

## 6. 키보드 흐름 결과

스크립트 `tools/keyboard.mjs`, 결과 `keyboard/keyboard-light.json`·`keyboard-dark.json`. 조작은 Tab/Shift+Tab/Enter/화살표/Esc/글자 입력만(마우스 0회). 견적 작성 출발점인 영업기회 상세만 주소로 열었다(주소창 입력에 해당). 라이트·다크 각 1회 최종 실행, 결과 동일: 단계 23개 중 21 PASS / 2 FAIL, Tab 197회 기록.

| 단계 | 결과 |
|---|---|
| 로그인: 이메일(첫 초점) → Tab → 비밀번호 → Enter | PASS |
| 셸 첫 Tab: 본문 바로가기 링크 | **FAIL** — 없음. 첫 대상은 내비 `홈`, 본문 첫 버튼까지 내비 11개 + 상단바 3개를 지나야 함(P5-06) |
| 내비 그룹 `고객`(버튼) Enter로 펼침 → `고객사` 링크 → Enter | PASS, 이동 뒤 초점은 누른 링크에 유지 |
| `＋ 신규 고객사` → 모달: 첫 필드(표시명)에 초점 | PASS |
| 모달 초점 가둠(Tab/Shift+Tab 40회) | PASS — 모달 밖 0회, body 0회 |
| Esc 닫기 → 초점이 `＋ 신규 고객사`로 복귀 | PASS |
| 표시명·등록번호 입력 → Tab으로 `등록완료` → Enter → 토스트 | PASS, 완료 뒤 초점 `＋ 신규 고객사` |
| 영업기회 `더보기` → 메뉴 첫 항목 초점 → 화살표로 `＋ 견적 작성` → Enter | PASS |
| 견적 작성 모달: 초점 가둠(30회), 유효 기한 입력(날짜 세그먼트마다 Tab 정지), `작성` | PASS. 유효 기한 미입력 동안 `작성`은 Tab 순서에서 빠짐(비활성) |
| 품목 검색 콤보박스: 입력 → Enter로 추가 → 초점이 새 행 `수량`으로 | PASS |
| `임시 저장` Tab+Enter → 토스트 | PASS |
| 저장 뒤 초점 | **FAIL** — `document.body`로 사라짐(P5-02) |
| `▶ 승인 요청` → 확인 모달 `승인 요청` Enter → 토스트 | PASS |
| 관리자: 키보드 로그인 → 내비 `견적` 펼침 → `승인함` → 행 링크 Enter | PASS |
| `승인` → 모달 초점(취소) → Esc → 초점 `승인` 복귀 → 다시 `승인` → 확인 → 토스트 | PASS, 승인 뒤 초점 `▶ 발송 기록` |

초점 표시: Tab 197회 중 표시(outline·box-shadow·밑줄 2px `--p-focus`)가 없던 곳은 **날짜 입력의 브라우저 기본 달력 버튼 세그먼트**(유효 기한 4번째 Tab 정지)뿐이다(`:focus-visible` false, Chromium 기본 컨트롤 — 낮음, P5-10). 품목 표 입력은 outline 대신 2px `--p-focus` 밑줄로 표시됨을 스크린샷으로 확인(`keyboard/focus-unit-price__{light,dark}.png`). 다크의 포커스 색 #A6CDFF.

## 7. 디자인 톤 대조

근거: `docs/ux/design-system-mapping.md` §2(토큰)·§10(다크)·§11(대비), `docs/ux/crm-layout-principles.md` §5(폭 구간), `frontend/docs/contrast-exceptions.md`.

| 기준 | 관찰 | 판정 |
|---|---|---|
| §10.2 "화면 코드와 확장 CSS는 색 값을 직접 쓰지 않고 `--p-*` 변수만" | `frontend/src` 의 CSS·TSX에서 hex/rgb 리터럴 검색: `crm-ext.css` 50건은 전부 `--c-*` 토큰 정의 또는 주석, TSX 0건, Tailwind 색 클래스 0건 | PASS |
| §10.2 다크 검수 기준(평면 표면·1px 선·떠 있는 레이어만 그림자·색+글자 병기·대비) | 다크 160회 axe 대비 위반 0. 스크린샷(대시보드·연동 요청·견적·Kanban)에서 라이트 고정 색 잔여 없음 | PASS |
| §11.2 C "오류 안내문·검증 안내 문구(예: `품목을 1개 이상 추가해주세요.`)는 `--c-text-error`(라이트 = 본문 글자색 + 빨강 ⚠ 아이콘)" | 견적 품목 빈 행 문구가 `.p-placeholder-err`(스킬 `color: var(--p-danger)`) 그대로 → #E5484D, 3.91:1 | **FAIL P5-04** |
| §11.2 D 승인 예외(Primary 버튼·상태 글자·상태 칩·placeholder) | axe 대비 위반 74건이 이 범주 | 예외(PASS) |
| §2.3 타이포 스케일 18/14/13/12/11/20/28 | `crm-ext.css` 에 16px 3곳(`.c-listhead h1/h2` 좁은 폭, `.c-drawer-h h2` 서랍 제목, `.c-dash-head h2` 대시보드 카드 제목), 13px/700 소제목 2곳(`.c-sec-h`, `.c-dash-sub`; 명세는 섹션 제목 14/600) | 낮음 P5-08 |
| §2.2 간격(CRM 확장 4·8·12·16·20, 스킬 내부 10·14 허용) | 확장 CSS 실사용 값 1·2·3·4·6·8·10·12·14·16·18·20·22·24·32px. 22(내비 하위 들여쓰기)·24·32(로딩 박스·빈 상태 아이콘·로그인 카드) 등 스케일 밖 값이 소수 | 관찰만(명세가 [제안]이라 결함으로 보지 않음) |
| §2.2 컨트롤 32·행 38·상단바 56·내비 160 | 스크린샷에서 육안 일치(측정 안 함) | 미점검(수치 측정 안 함) |
| layout §5 "< 720: 읽기 전용 + 안내, 표만 가로 스크롤 / 본문 영역 가로 넘침 0" | 견적 문서 390·719px `main.p-body` scrollWidth 811 | **FAIL P5-01** |

## 8. 결함 목록

사실(관찰)과 추정을 구분했다. 담당은 모두 추정.

### P5-01 견적 문서가 720px 미만·719px에서 본문 전체가 가로로 넘친다 — **높음** · 상태: **수정 확인**(498b229, §12)
- 화면·모드·폭: `/quotes/:id` 승인대기·작성중 두 상태, 라이트·다크, 390·719px(1099px은 정상)
- 재현: 영업 관리자 로그인 → 폭 390px → 견적 문서 열기 → 탭 `견적서`
- 기대: layout §5 `< 720`: "읽기 전용 + 안내, 표만 가로 스크롤", 본문 영역 가로 넘침 0(명세 실측 84회 0). test-plan D01/D02 인수 기준과 같은 내용
- 실제(사실): 탭 본문의 `section.p-card` 오른쪽 끝 811px → `main.p-body` scrollWidth 811 / clientWidth 390(719px에서는 811/719). `견적 조건`·`품목` 카드의 오른쪽 테두리가 화면 밖, 품목 표의 단가·공급가액 열이 보이지 않고 본문 전체가 옆으로 밀린다. 헤더 카드(번호·액션·핵심 필드)는 폭 안에 맞는다. 안내 `품목 편집은 더 넓은 화면에서 할 수 있습니다.`는 표시된다
- 증거: `p5-ui-a11y/shots/quote-draft__probe__390.png`, `quote-detail__dark__390.png`, `quote-detail-draft__light__390.png`, `axe/body-overflow.json`
- 추정 원인·담당: 품목 표의 최소 폭이 카드까지 밀어내는 것(표를 감싼 가로 스크롤 영역 또는 카드의 `min-width:0` 부재). Frontend

### P5-02 견적 `임시 저장` 뒤 키보드 초점이 사라진다 — 중간 · 상태: **수정 확인**(e5a5137, §13)
- 화면: `/quotes/:id` 작성중, 라이트·다크, 1440
- 재현: 키보드로 품목 추가 → Tab으로 `임시 저장` → Enter → 토스트 확인 후 `document.activeElement` 확인
- 기대: 초점이 남아 있다(누른 버튼 또는 다음 주 버튼 `▶ 승인 요청`). WCAG 2.4.3
- 실제(사실): `document.activeElement` = `body`(두 테마 모두). 다음 Tab이 문서 처음(내비)부터 다시 시작한다
- 증거: `keyboard/keyboard-light.json`·`keyboard-dark.json` 의 note `저장 후 초점`
- 추정: 저장으로 변경이 없어지면 `임시 저장`이 `disabled`가 되어 초점을 잃는다(같은 흐름 첫 Tab 순서에서 변경 전 `임시 저장`이 Tab 순서에 없음을 관찰). Frontend

### P5-03 대시보드가 390·719px에서 문서 자체가 세로로 스크롤된다 — 중간 · 상태: **수정 확인** — 세로(§13)·가로(§14, 200edbf)
- 화면: `/dashboard` 영업 관리자, 라이트·다크, 390·719px(1440 정상)
- 재현: 폭 390 → 대시보드 → 창(문서) 스크롤을 끝까지
- 기대: 다른 화면처럼 문서 높이 = 뷰포트, 내용은 `main.p-body` 안에서만 스크롤
- 실제(사실): 390px `documentElement.scrollHeight` 1357 / clientHeight 844(719px 1143/844). 문서를 끝까지 내리면 상단바·내비가 화면 밖으로 올라가고 아래가 빈 캔버스다. 같은 측정에서 `main.p-body` 가로 429/390. 화면 밖 절대 위치 요소는 `caption.c-sr`(시각적으로 숨긴 표 제목) 2개뿐: top 1015·1356
- 증거: `shots/dashboard__light__390__doc-scrolled-bottom.png`, `dashboard__dark__390.png`(전체 페이지 캡처의 아래 빈 영역), `axe/body-overflow.json`
- 추정 원인: `.c-sr` 캡션이 스크롤 영역 밖 기준으로 배치되어 문서를 늘림. Frontend

### P5-04 견적 품목 빈 안내 문구가 빨강 글자 3.91:1 — 중간 · 상태: **수정 확인**(§13)
- 화면: `/quotes/:id` 작성중·품목 0건, 라이트, 1440·390(다크 PASS)
- 재현: 품목 없는 작성중 견적 열기 → 품목 표의 `품목을 1개 이상 추가해주세요.`
- 기대: design-system-mapping §11.2 C — 이 문구를 예시로 들어 `--c-text-error`(라이트 = `--p-text` + 빨강 ⚠ 아이콘), 4.5:1. 예외 목록 #2는 "오류 안내문은 예외 아님"
- 실제(사실): `<span class="p-placeholder-err">` 글자색 #E5484D(스킬 `--p-danger`) on #FFF = 3.91:1, axe `color-contrast` serious. 아이콘은 빈 체크박스 모양
- 증거: `shots/quote-detail-draft__light__1440.png`, `axe/sweep-light-pass2.json`
- 추정: `LineEditor.tsx:295`·`LineTable.tsx:122` 가 스킬 클래스를 그대로 써서 `--c-text-error` 보정이 빠짐. Frontend

### P5-05 Kanban 빈 열의 목록 구조 오류(axe serious) — 중간 · 상태: **수정 확인**(§13)
- 화면: `/opportunities` Kanban, 라이트·다크, 1440·390
- 재현: 영업 담당자 → 영업기회 → `Kanban` → 건수 0인 열(예: 협상)
- 기대: 목록 항목은 목록 역할 부모 안에 있다(axe `listitem`)
- 실제(사실): `<ul aria-label="협상 영업기회" role="status">` 안에 `<li class="c-kempty">` → `listitem` serious 1, `aria-allowed-role` minor 1(`ul`에 status 역할 불가). 화면 표시는 정상
- 증거: `axe/extra.json`, `shots/extra-opportunity-kanban__{light,dark}__{1440,390}.png`
- 추정: 빈 열 알림을 위해 `ul` 에 `role="status"` 를 붙여 목록 의미가 깨짐. Frontend

### P5-06 본문 바로가기(skip link)가 없다 — 중간 · 상태: **수정 확인**(관찰 1, §13)
- 화면: 셸 전체, 두 테마
- 실제(사실): 로그인 뒤 첫 Tab 대상은 내비 `홈`. 고객사 목록 본문 첫 버튼(`＋ 신규 고객사`)까지 Tab 14회(내비 11 + 상단바 3). 소스에 skip link 없음(`grep 본문 바로가기|skip` 0건)
- 기대: WCAG 2.4.1(반복 블록 우회). 랜드마크(`navigation` "주 메뉴", `main`)는 있어 보조기기 사용자는 우회 가능 — 키보드만 쓰는 시각 사용자에게는 우회 수단 없음
- 증거: `keyboard/keyboard-light.json` (where=`accounts`, `nav`)
- 담당 추정: Frontend(명세에 요구가 있는지는 확인 못 함 — UX 확인 필요)

### P5-07 고객사 등록 모달 하단 안내문이 390px에서 세로로 찌그러진다 — 낮음 · 상태: **수정 확인**(§13)
- 화면: 고객사 등록 모달, 라이트·다크, 390
- 실제(사실): 하단 `필수 항목(표시명)을 입력해주세요.`가 버튼 3개 옆 좁은 열에서 2~3글자씩 7줄로 줄바꿈
- 증거: `shots/extra-account-create-modal-errors__light__390.png`, `__dark__390.png`
- 기대: 안내문은 버튼 줄 위·아래 한 줄로(좁은 폭에서 줄바꿈 배치). Frontend 추정

### P5-08 타이포 스케일 밖 글자 크기 — 낮음 · 상태: **수정 확인**(§14)
- 16px 3곳·13px/700 소제목 2곳(§7 표). 명세 §2.3 스케일 18/14/13/12/11/20/28에 16이 없고, 섹션 제목은 14/600. Frontend(또는 명세에 16 추가 — UX 결정)

### P5-09 회색 칩 `모의 주문` 4.27:1이 예외 목록에 없다 — 낮음 · 상태: **수정 확인**(반려됨 칩 포함, §14)
- 연동 요청 라이트, `.p-chip.gray` #6B7280 on #EFF1F5. 예외 #3은 정보·성공·지연·점검·완료 칩을 적었고 회색 칩은 없다. 상태 칩으로 보고 예외에 추가할지, 글자색을 올릴지 결정 필요(Frontend/Architect)

### P5-10 날짜 입력의 달력 버튼에 초점 표시가 없다 — 낮음 · 상태: **수정 확인**(§14; 재현 조건 §13.5)
- 견적 작성 모달 `유효 기한`의 4번째 Tab 정지(Chromium 기본 달력 버튼): outline·그림자 없음, `:focus-visible` false. 브라우저 기본 컨트롤이라 영향이 작다. Frontend(::-webkit-calendar-picker-indicator 초점 스타일)

### P5-11 좁은 폭 품목 표 스크롤 영역에 이름·tabindex가 없다(axe `scrollable-region-focusable`) — 낮음 · 재확인에서 발견
- 화면: `/quotes/:id` 상태 9종 모두, 390·719px(두 테마). P5-01 수정 전에는 본문 전체가 넘쳐 표 영역이 스크롤되지 않았기 때문에 이 규칙이 잡히지 않았다 — 수정으로 표만 스크롤되면서 드러남
- 실제(사실): `<div class="c-itemswrap">` 에 `tabindex`·`role`·`aria-label` 없음, 안에 초점 가능한 요소 0(읽기 전용 표). axe `scrollable-region-focusable` serious 1(9상태 × 2폭 = 18회 모두)
- 그러나 Chromium(Playwright 1.65.1)에서는 Tab으로 이 영역에 초점이 가고(22~27번째 Tab) → 오른쪽 화살표 20회로 끝까지 스크롤됨(scrollLeft 390px: 450 = 최대, 719px: 121 = 최대). 즉 이 브라우저에서 키보드 사용자는 단가·공급가액·세액 열에 닿을 수 있다. 다른 브라우저(스크롤 영역 자동 초점 미지원)는 미점검
- 기대: 스크롤 영역에 `tabindex="0"` + `role="region"` + 이름(예: `aria-label="품목 표"`) — 초점이 갔을 때 무엇인지 읽히고 브라우저와 무관하게 키보드로 스크롤
- 증거: `axe/recheck-p5-01-table-keyboard.json`, `recheck/axe/sweep-{light,dark}-quotes.json`(390 quote-detail·quote-detail-draft)
- 추정 담당: Frontend(`LineTable.tsx:110`·`LineEditor.tsx:283` 의 `c-itemswrap`)

심각도별: 치명 0 · **높음 1**(P5-01, **수정 확인**) · 중간 5(P5-02·03·04·05·06) · 낮음 5(P5-07·08·09·10·11).

## 9. 미점검과 이유

| 항목 | 이유 |
|---|---|
| 1440·390 외 폭(720–1099 등) | 범위 밖. 단, 본문 넘침은 719px도 쟀다(P5-01·03 재현) |
| 빌드본(prod `vite build` + preview) | 개발 서버로 점검. 프로덕션 CSS 차이는 확인 안 함 |
| 스크린샷의 본문 아래쪽 | 셸이 `main.p-body` 내부 스크롤이라 `fullPage` 캡처는 첫 화면 높이만 담는다. 아래쪽 넘침은 측정값(본문·문서 scrollWidth/Height)으로 대신했다 |
| 서랍(Task·카탈로그·ERP 요청)·Lead 전환 모달·수락 기록 모달의 초점 가둠·Esc | 시간 배분상 키보드 흐름 4단계에 포함된 모달(고객사 등록·견적 작성·승인 요청·승인)만 |
| 스크린 리더 실제 낭독 | 도구 없음(접근성 트리는 axe 규칙으로만) |
| 다른 역할 조합(영업 담당자로 승인함 등) | 권한 점검은 이번 범위 아님 |
| 견적 작성 모달 스크린샷·axe | 영업 담당자의 견적 없는 진행 중 기회를 키보드 흐름이 모두 써서 별도 실행 생략. 모달 초점 가둠은 키보드 흐름에서 확인 |
| 대비의 그려진 값 전수(`npm run contrast-all`) | 프로젝트 자체 도구 — 이번에는 axe 값으로 대신 |
| 컨트롤 높이·행 높이 수치 | 육안 일치만, 측정 안 함 |

## 10. 실행 기록

| 실행 | 횟수 | 실패 | 비고 |
|---|---|---|---|
| 시드 흐름(live-*-flow) | 11 | 2 | customer·lead 1차가 허용 출처(5173) 누락 403 = 환경 오류. 재실행 통과 |
| 일괄 스윕(sweep) | 7 | 0 | 1차 light·dark, 상세 light·dark, 2차(역할 교정) light·dark, 시험 1(login만, 결과 삭제). 2차 첫 시도 1회는 준비 오류로 자기 PID 종료 후 재시작(결과 없음, 횟수 미포함) |
| 키보드 흐름 | 7 | 4(스크립트) | 최종 light 1·dark 1 = 제품 결과. 스크립트 오류 수정 4회(내비 그룹 펼침, 목록 파라미터 `pageSize`, 견적 있는 기회 선택, 날짜 세그먼트), 데이터 준비(승인대기 견적 1건) 1회 + 그 잘못된 인자 1회 |
| 추가 상태(extra) | 2 | 1(스크립트) | 1차 Kanban 선택자 오류 |
| 본문 넘침 측정 | 1 | 0 | 66회 측정 중 FAIL 6(제품) |
| 원인 관찰(probe) | 4 | 0 | 대시보드 2·견적 폭·품목 입력 초점 |

## 11. Quality Gate 권고

**마지막(2026-12-15, develop 200edbf, §14): CONDITIONAL PASS.** 근거 한 줄: 미해결 높음 이상 0, 중간 6건(P5-02~06·P5-03 가로 포함) 모두 수정 확인, 낮음도 P5-11 외 모두 수정 확인이라 결함 기준은 PASS 이지만, 제한 사항이 남아 기준대로 CONDITIONAL PASS. 제한 사항: P5-11 좁은 폭 품목 표 스크롤 영역 tabindex·이름 없음(백로그, Chromium에서는 키보드 스크롤 가능), 미점검 — 숫자·라디오 입력 초점 표시, 회색 칩 실데이터 화면(주입 측정으로 대신), 전체 40화면 axe(변경이 닿는 16화면만), Chromium 외 브라우저·빌드본·스크린 리더. 관찰(번호 없음): 로그인 직후 첫 Tab이 body로 감(§13).

아래 "최종(2026-12-14)" 문단은 §13 시점 판정이다.

**최종(2026-12-14, develop e5a5137, §13): CONDITIONAL PASS.** 근거 한 줄: 미해결 높음 이상 0이지만 중간 P5-03이 부분 수정(대시보드 390px 본문 가로 넘침 429/390 잔여)이라 "중간 모두 수정 확인" 기준을 채우지 못했고, 제한 사항이 있다. 제한 사항: P5-03 가로 잔여(중간), P5-08 오너 결정 대기, P5-09 수정 예정(같은 성격의 `반려됨` 칩 3.91 포함), P5-10 재현됨·미수정(낮음), P5-11 MVP 이후 백로그, §13.7 미점검 항목. P5-03 가로 잔여만 고쳐 재확인하면 남는 것은 낮음·결정 대기·백로그뿐이다.

아래 "갱신" 문단은 §12 시점(P5-01만 본 재확인)의 판정이다.

**갱신(2026-12-14 재확인, §12): PASS.** 조건이던 P5-01은 develop 498b229에서 견적 상태 9종 × 390·719·1099·1440 × 라이트·다크 88회 + 경계 데이터 16회 측정 모두 본문·문서 가로 넘침 0으로 **수정 확인**. 남은 결함: 높음 0 · 중간 5(P5-02~06, 다음 수정 묶음 권고 — 이번 재확인 범위 밖이라 다시 보지 않음) · 낮음 5(P5-11 신규: 좁은 폭 표 스크롤 영역 이름·tabindex 없음, Chromium에서는 키보드로 스크롤 가능).

아래는 최초 판정(9ce112c) 원문이다.

**CONDITIONAL PASS.** 치명 0, 자동 접근성 검사에서 승인 예외 밖 위반은 2종(P5-04, P5-05)으로 작고, 키보드만으로 핵심 흐름(로그인 → 고객 등록 → 견적 작성 → 승인)을 두 테마에서 끝까지 수행했다. 다크 테마는 대비 위반 0이다. 조건: **P5-01(견적 문서 좁은 폭 본문 넘침)** 은 명세 폭 구간 인수 기준(D01/D02) 위반이라 수정 후 390·719px 두 테마 재확인. P5-02~06(중간 5건)은 다음 수정 묶음 권고, 낮음 4건은 백로그.

## 12. P5-01 재확인 (2026-12-14)

- 대상: `origin/develop` **498b229** (Merge fix/p5-quote-narrow, 수정 커밋 **0222612**). `qa/p5-ui-a11y` 를 fast-forward(f457b52 → 498b229) 후 측정. 제품·테스트 코드 수정 없음.
- 범위: P5-01만. 중간 5건(P5-02~06)은 아직 병합 전이라 다시 보지 않았다.

### 12.1 수정 내용 확인 (diff 직접 읽음)

- 제품 변경은 `frontend/src/styles/crm-ext.css:707` 한 줄: `.c-qdoc { display: grid; … }` → `grid-template-columns: minmax(0, 1fr)` 추가. 나머지 19파일은 점검 스크립트(`overflow-in-page.mjs` 신설, 17개 `*-check.mjs` 가 본문 넘침을 단언, `quotation-check.mjs` 에 719폭·상태 8종 추가)와 그 결과 요약.
- 원인 설명("격자 열이 auto라 품목 표 최소 폭 760 + 카드 여백이 열 최소 폭이 됨")과 맞다: 수정 뒤 390px에서 표 영역 `.c-itemswrap` scrollWidth 780 / clientWidth 330 — 표만 자기 안에서 스크롤되고 본문은 390/390.
- 공통 클래스 영향: `c-qdoc` 사용처는 `QuotationDetailPage.tsx:534` 하나뿐(`frontend/src` grep). 다른 화면에 영향 없는 국소 변경. 그래서 회귀는 견적 관련 화면으로 한정했다(§12.5).

### 12.2 환경·데이터

- compose `qa2`(이미지 `chz-crm-qa2-backend:dev` — 9ce112c→498b229 사이 backend·compose 변경 0 확인 후 재사용), DB 55623 / API 18623, `CRM_AUTH_ALLOWED_ORIGINS` 에 5623·5624·5173 포함. vite 개발 서버 127.0.0.1:5623. 시드: provisioning admin·dev-users → live 흐름 6종(customer·catalog·lead·opportunity·quotation·quotation-transition) 모두 통과. 흐름이 덮어쓴 `frontend/docs/*` 는 되돌림.
- 견적 상태 9종(`REVISION_STATUSES`, `quotation/infrastructure/models.py:50`): `tools/recheck-prep.mjs` 가 API로 상태마다 영업기회 1개 + 견적 1건(품목 2줄)을 만들고 전이(제출·승인·반려·발송·수락·거절·철회)를 실제 API로 수행. **EXPIRED** 는 API로 만들 방법이 없어(유효기한은 오늘 이후만 허용, 만료는 시각 경과로만 발생) 승인된 견적 1건의 `quotation_revision.expires_at`·`quotation.latest_expires_at` 을 DB에서 어제로 바꿈(데이터 조작, 제품 코드 아님). 화면 칩 `만료됨` 확인. 그 때문에 이 견적의 유효기한 표시는 2099-12-31 그대로다(조작의 부산물, 결함 아님).
- 경계 데이터 2건(작성중 = 편집 표, 발송됨 = 읽기 표): 고객명 200자 한도 근처 긴 이름, 품목명 약 120자 + 품목 코드 50자, 품목 30줄, 첫 줄 수량 900 × 단가 999,999,999 = 공급가 899,999,999,100, 합계 **990,005,788,271 원**(서버 한도 `AMOUNT_MAX` 999,999,999,999 바로 아래), 첫 줄 설명 140자(공백 없음). ID는 `axe/recheck-prep-*.json`.

### 12.3 상태 9종 × 폭 × 테마 결과 (`tools/recheck-measure.mjs`, `axe/recheck-p5-01.json`)

측정: `main.p-body` 와 `documentElement` 의 scrollWidth/clientWidth, 문서 scrollHeight/clientHeight, 본문 오른쪽 끝을 넘는 요소(표 스크롤 영역 안 제외), 두 번째 탭(개정·상태 이력) 본문 넘침, 좁은 폭에서 표를 끝까지 가로 스크롤한 뒤 `main.p-body.scrollLeft`. 영업 담당자(작성자)로 열람. 매 실행 `html[data-theme]` = 지정 테마(88/88).

| 상태(화면 칩) | 390 L/D | 719 L/D | 1099 L/D | 1440 L/D | 720 미만 표시 |
|---|---|---|---|---|---|
| DRAFT(작성중) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 안내 `품목 편집은 더 넓은 화면에서 할 수 있습니다.` + 입력 0 |
| PENDING_APPROVAL(승인대기) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 잠금 사유 `작성중 상태에서만 수정할 수 있습니다. 개정 작성`, 입력 0 |
| APPROVED(승인됨) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |
| REJECTED(반려됨) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |
| SENT(발송됨) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |
| ACCEPTED(수락됨) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |
| DECLINED(거절됨) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |
| WITHDRAWN(철회됨) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |
| EXPIRED(만료됨, DB 조작) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS | 같음 |

- 72회(9 × 4 × 2) 모두 본문·문서 가로 넘침 0, 문서 세로 넘침 0, 본문 밖 요소 0, 이력 탭 넘침 0, 콘솔 오류 0. 측정값: 390 → main 390/390, 719 → 719/719, 1099 → 1043/1043, 1440 → 1280/1280. 표 영역: 390 780/330, 719 780/659(표만 가로 스크롤), 1099 975/975, 1440 1204/1204.
- 표를 끝까지 가로 스크롤해도 `main.p-body.scrollLeft` = 0(44/44회) — 표만 움직이고 본문·헤더·카드 테두리는 제자리(스크린샷 `*__table-scrolled.png`).
- 720 미만 "읽기 전용 + 안내"(layout §5): 작성중은 `narrow-note` 안내 + 표 입력 0, 그 밖 상태는 원래 읽기 전용이라 카드 머리 잠금 사유 표시 + 입력 0. 1099에서도 작성중은 안내 + 입력 0, 1440에서는 입력 표(입력 6) — §5 "1099 이하 안내, 1100부터 편집"과 일치(`WIDE_QUERY = (min-width: 1100px)`).

### 12.4 경계 데이터 (`axe/recheck-p5-01.json` 의 edge-*, `tools/recheck-probe.mjs` → `axe/recheck-p5-01-edge-probe.json`)

| 경계 견적 | 390 L/D | 719 L/D | 1099 L/D | 1440 L/D |
|---|---|---|---|---|
| 작성중(30줄·긴 이름·큰 금액) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS |
| 발송됨(같은 데이터) | PASS/PASS | PASS/PASS | PASS/PASS | PASS/PASS |

- 16회 모두 본문·문서 넘침 0. 헤더의 긴 고객명·영업기회명은 줄바꿈되어 헤더 카드 안에 들어감(잘림 0, 겹침 0 — 스크린샷 확인).
- 품목 표 첫 행 셀: 수량·단가·할인·세율·공급가액(899,999,999,100)·세액(89,999,999,910) 모두 글자 폭 = 칸 폭(잘림 0). 품목명 칸만 말줄임(…)이며 셀에 전체 이름 `title` 이 있다(설계된 동작으로 봄).
- 합계 상자: `900,005,262,063 원 / 90,000,526,208 원 / 990,005,788,271 원` 잘림 0, 상자 오른쪽 끝이 카드 안(390: 332 < 361).
- 관찰(결함 아님): 1440 작성중 편집 표는 공백 없는 140자 설명 때문에 표 scrollWidth 1455 / 1204 로 **표만** 가로 스크롤된다(본문 0). 실제 설명에는 공백이 있어 드물다. 읽기 표(발송됨)는 같은 데이터에서 1204/1204.

### 12.5 회귀

- 같은 공통 스타일을 쓰는 다른 화면: 없음(§12.1).
- 지난번 일괄 스크립트 재실행: `tools/sweep.mjs light|dark quotes,quote-approvals,quote-detail-submitted,quote-detail,quote-detail-draft` (`P5_OUT=recheck/`). 2회 × 8 = 16회 모두 문서 넘침 0·화면 밖 요소 0. `quote-detail-submitted` 는 스크립트의 `status=SUBMITTED` 조회로 ID를 못 찾아 목록에서 빠졌다 — 승인대기 견적은 §12.3에서 측정함. `quote-detail`·`quote-detail-draft` 는 이번 데이터에서 경계 견적 2건이 잡혔다.
  - axe(라이트): 승인 예외 #1(Primary 2.74)·#3(정보 칩 4.15) + 견적 목록 회색 칩 `만료됨`·`철회됨` 4.27(**P5-09 와 같은 원인** `.p-chip.gray`) + **390 `scrollable-region-focusable` → P5-11**. 다크: 대비 0, 390에서 P5-11만.
- 견적 목록·승인함 본문 넘침(`tools/recheck-lists.mjs`, `axe/recheck-p5-01-lists.json`): 390·719·1440 × 두 테마 12회 모두 main·문서 가로·세로 넘침 0.
- P5-11 키보드 확인(`tools/recheck-kbd.mjs`, `axe/recheck-p5-01-table-keyboard.json`): 상태 9종 × 390·719 = 18회 — §8 P5-11 참고.

대표 스크린샷:
- `p5-ui-a11y/shots-recheck/DRAFT__dark__390__table-scrolled.png` — 표만 끝까지 스크롤, 안내 표시, 카드 테두리 화면 안
- `p5-ui-a11y/shots-recheck/edge-sent__light__390.png` — 긴 고객명·영업기회명 줄바꿈, 큰 합계, 본문 390 안
- `p5-ui-a11y/shots-recheck/EXPIRED__light__719.png` — 719 읽기 전용(잠금 사유), 표만 잘려 스크롤
- 이전 실패 비교: `p5-ui-a11y/shots/quote-draft__probe__390.png`(수정 전 811px 넘침)

### 12.6 미점검

| 항목 | 이유 |
|---|---|
| EXPIRED 를 시간 경과로 만든 실제 만료 | API로 과거 유효기한 불가 → DB 조작으로 대신(유효 상태 계산은 같은 `expires_at` 기준) |
| 다른 브라우저(Firefox·Safari)의 표 스크롤 키보드 접근 | Chromium만 설치됨 |
| 견적 상세의 axe 전체를 9상태 × 4폭 모두 | 넘침 측정이 목적. axe는 sweep(1440·390, 2건)과 P5-11 규칙(9상태 × 2폭)만 |
| P5-02~06 | 수정 병합 전, 이번 범위 밖 |

### 12.7 실행 기록 (재확인)

| 실행 | 횟수 | 실패 | 비고 |
|---|---|---|---|
| 환경(compose up, provisioning, vite) | 3 | 0 | |
| 시드 흐름(live-*-flow 6종) | 6 | 0 | |
| 데이터 준비 `recheck-prep` | 2 | 1(데이터) | 1차: 상태 9종 성공, 경계 2건이 행 공급가 한도(999,999,999,999) 초과 422 — 내 입력값 오류, 제품 결함 아님. 2차(경계만, 값 낮춤) 성공 |
| EXPIRED DB 조작(psql 컬럼 조회 1 + 갱신 1) | 2 | 0 | |
| 상태·폭·테마 측정 `recheck-measure` | 1 | 0 | 88회 측정, FAIL 0 |
| 경계 관찰 `recheck-probe` | 1 | 0 | 16회 |
| 일괄 스윕 `sweep.mjs`(light·dark) | 2 | 0 | 16회 |
| 표 키보드·axe `recheck-kbd` | 2 | 1(스크립트) | 1차: 화살표 직후 바로 읽어 부드러운 스크롤 전 값 0 기록(무효). 2차: 800ms 대기 후 정상 값 |
| 목록·승인함 넘침 `recheck-lists` | 1 | 0 | 12회 |
| 합계 | 20 | 2 | 제품 결함으로 인한 실패 0 |

## 13. 최종 재확인: P5-02~07 수정 + P5-10 재현 + axe 전체 (2026-12-14)

- 대상: `origin/develop` **e5a5137** (Merge fix/p5-a11y-medium). `qa/p5-ui-a11y` 를 fast-forward(095461c → e5a5137) 후 실행. 095461c→e5a5137 사이 backend·compose 변경 0 → 이미지 `chz-crm-qa2-backend:dev` 재사용. 제품·테스트 코드 수정 없음.
- 환경: compose `qa2`(DB 55623 / API 18623), 허용 출처 5623·5624·5173, vite 127.0.0.1:5623, Playwright 1.65.1 / **Chromium 159.0.8154.6**(headless). 시드: provisioning admin·dev-users → live 흐름 9종(customer·catalog·lead·opportunity·activity·quotation·quotation-transition·integration·dashboard) **모두 통과**(최초 점검과 같은 9종). 흐름이 덮어쓴 `frontend/docs/*` 는 되돌림.

### 13.1 수정 diff 정리 (직접 읽음)

| 결함 | 수정 위치 | 내용 |
|---|---|---|
| P5-02 | `quotation/LineEditor.tsx` | 저장 클릭 때 `useSettleFocus` 로 저장 성공 뒤 초점을 헤더 행위 영역의 `임시 저장` 아닌 첫 버튼(없으면 견적 이름)으로 |
| P5-03 | `styles/crm-ext.css` **`.p-app .p-body { position: relative; }`** (공통) | `.c-sr`(absolute)의 위치 기준을 문서 대신 본문으로 |
| P5-04 | `crm-ext.css` `.p-app .p-placeholder-err` | 글자 `--c-text-error` + 빨강 ⚠ `::before` |
| P5-05 | `opportunity/KanbanBoard.tsx` | 열 `ul` 의 `role`·`aria-live` 제거, 빈/로딩 안내는 `li` 안 `span role=status`, 오류는 `div role=alert` |
| P5-06 | `shell/AppShell.tsx` + `crm-ext.css .c-skip`·`.p-body:focus` | `.p-app` 앞에 `본문 바로가기` 링크, 누르면 `main#main` 에 프로그램 초점 |
| P5-07 | `crm-ext.css` `@media (max-width:480px) .p-modal-f` | 하단 줄 `flex-wrap`, 안내문 `flex-basis:100%`(버튼 줄 위 한 줄) |

공통 스타일 변경 범위: `.p-app .p-body` 는 모든 셸 화면의 본문이다. 영향 받는 것은 본문 안에서 위치 기준이 없는 absolute 요소 — `.c-sr` 사용 소스 9곳(§13.3). 고정(fixed) 요소는 relative 의 영향을 받지 않고, 모달·서랍은 `ui/Layer.tsx` 가 body로 포털한다.

### 13.2 결함별 재실행 결과

| 결함 | 재현 절차(원래와 같음) | 결과 | 근거 |
|---|---|---|---|
| P5-02 | 키보드 흐름 [3] 품목 추가 → Tab `임시 저장` → Enter → 토스트 뒤 `activeElement` | **수정 확인** — 두 테마 모두 초점 `button "철회"`(body 아님). 이어서 `▶ 승인 요청` 도달·제출 성공. 관찰: 목적지가 주 행위(`승인 요청`)가 아니라 헤더 첫 버튼 `철회`(위험 행위 — Enter 시 사유 확인 모달이 먼저 열림) | `final/keyboard/keyboard-{light,dark}.json` |
| P5-03 | 대시보드 390·719 문서 높이 / 본문 끝까지 스크롤 | **부분 수정** — 문서 세로 넘침 해소(390·719 문서 844/844; 수정 전 1357·1143). 본문을 끝까지 내려도 `window.scrollY` 0, 상단바 제자리. **그러나 390px `main.p-body` 가로 429/390 남음**: `table.c-dash-table`(담당자별 성공 건수·금액과 진행 중) 오른쪽 끝 429, 표를 감싼 가로 스크롤 영역 없음 → `진행 중` 열이 잘림. 최초 P5-03 사실 항목에 같은 값(429/390)을 적었으나 수정은 세로만 다룸(9b1ff79 "대시보드 점검은 세로 넘침만"). 본문 position 을 static 으로 되돌린 시뮬레이션에서도 429/390 동일 → 이번 수정이 만든 것이 아니라 미수정 | `final/axe/csr-impact.json`(2-dashboard), `final/axe/csr-probe.json`, `final/shots-csr/2-dashboard__light__390__scrolled-bottom.png` |
| P5-04 | 품목 0건 작성중 견적, 라이트·다크 × 1440·390 | **수정 확인** — 문구 글자색 라이트 rgb(43,47,54)=`--p-text` + `⚠` rgb(229,72,77), 다크 rgb(255,170,167). axe 에 `.p-placeholder-err` 위반 0(4회) | `final/axe/misc.json`, `final/shots-misc/p5-04__*.png` |
| P5-05 | 영업 담당자 → Kanban(빈 열 `협상 0건` 있음), 두 테마 × 1440·390 | **수정 확인** — `listitem`·`aria-allowed-role` 0(최초 각 4). 남은 axe 는 승인 예외 Primary 버튼뿐 | `final/axe/extra.json`, `final/shots/extra-opportunity-kanban__*.png` |
| P5-06 | 페이지 로드 뒤 첫 Tab → Enter → 다음 Tab (두 테마 × 1440·390) | **수정 확인** — 첫 Tab = `a.c-skip "본문 바로가기"`(왼쪽 위에 보임, outline 2px, axe 0) → Enter → 초점 `main#main`, 주소 변화 없음 → 다음 Tab 1회에 `＋ 신규 고객사`(최초 14회). **관찰(낮음, 번호 없음)**: 로그인 직후(SPA 화면 전환) 첫 Tab은 `body`(문서 밖)로 가고 두 번째 Tab이 바로가기 — 키보드 흐름 두 테마 모두. 최초 점검의 로그인 직후 첫 Tab은 내비 `홈`이었다 | `final/axe/misc.json`, `final/shots-misc/p5-06-*.png`, `final/keyboard/keyboard-*.json`(where=shell-first) |
| P5-07 | 고객사 등록 모달 → 빈 값 `등록완료`, 390 | **수정 확인** — 안내문 `필수 항목(표시명)을 입력해주세요.` 가 버튼 줄 위 한 줄(390: 폭 318, 높이 17 = 1줄; 719·1440 은 버튼 옆 한 줄) | `final/axe/csr-impact.json`(9-accounts-announcer modalHint), `final/shots/extra-account-create-modal-errors__*__390.png` |
| 키보드 흐름 전체 | 로그인 → 고객사 등록 → 견적 작성 → 승인, 마우스 0회 | 라이트·다크 각 1회: 23단계 중 22 PASS / 1 FAIL(스크립트의 "로그인 직후 첫 Tab = 바로가기" 판정 — P5-06 관찰). 최초 FAIL 이던 저장 뒤 초점은 PASS. Tab 231회, 초점 표시 없음 8회(날짜 입력 4번째 정지 = P5-10, 품목 표 입력 밑줄 표시 — 최초와 같은 분류) | `final/keyboard/` |

### 13.3 P5-03 공통 스타일 영향 — c-sr 사용 9곳 × 390·719·1440 × 라이트·다크 (54회, `tools/final-csr.mjs`)

측정: 문서·본문 가로/세로 넘침, `.c-sr` 요소가 1px·clip 상태인지(보이지 않는지), `.c-sr` 의 위치 기준(offsetParent)이 본문 안인지, 본문을 끝까지 스크롤했을 때 문서 스크롤 0, 그리고 고정·절대 위치 요소.

| # | c-sr 사용 소스 | 연 화면(역할) | 390 L/D | 719 L/D | 1440 L/D | 고정·절대 요소 확인 |
|---|---|---|---|---|---|---|
| 1 | `admin/CodesPage.tsx` | `/admin/codes`(관리자) | PASS/PASS | PASS/PASS | PASS/PASS | — |
| 2 | `dashboard/DashboardPage.tsx` caption 4 | `/dashboard`(영업 관리자) | **FAIL/FAIL** 본문 가로 429/390 | PASS/PASS | PASS/PASS | 문서 세로 넘침 0, c-sr 3개 본문 기준 |
| 3 | `detail/actions.tsx` | 고객사 상세(관리자) | PASS/PASS | PASS/PASS | PASS/PASS | `더보기` 메뉴(fixed): 버튼 바로 아래, 화면 안 |
| 4 | `forms/Combobox.tsx` | 담당자 등록 모달의 고객사 콤보(관리자) | PASS/PASS | PASS/PASS | PASS/PASS | 콤보 목록(absolute) 입력 바로 아래(간격 4px), 화면 안. 알림 `c-sr role=status` 1×1 "후보 9건" |
| 5 | `list/DataGrid.tsx` | `/quotes`(영업 관리자) | PASS/PASS | PASS/PASS | PASS/PASS | 표 머리 sticky(목록 본문 안) |
| 6 | `quotation/LineEditor.tsx` | 작성중 견적(영업 담당자) | PASS/PASS | PASS/PASS | PASS/PASS | 1440 품목 검색 팝오버 `.c-qpop`(absolute) 입력 바로 아래 |
| 7 | `quotation/LineTable.tsx` | 승인대기 견적(영업 담당자) | PASS/PASS | PASS/PASS | PASS/PASS | 이름 줄 sticky: 720 미만은 CSS가 `static`(설계, `crm-ext.css:475`), 1440은 본문 스크롤이 15px뿐이라 판정 불가 — relative/static 시뮬레이션 값 동일 |
| 8 | `quotation/OpportunityQuotations.tsx` | 영업기회 상세(영업 담당자) | PASS/PASS | PASS/PASS | PASS/PASS | `더보기` 메뉴(fixed) 버튼 아래, 화면 안 |
| 9 | `ui/states.tsx` 알림 영역 | `/accounts`(관리자) | PASS/PASS | PASS/PASS | PASS/PASS | 고객사 등록 모달: 문서 높이 = 뷰포트, 안내문 1줄(P5-07) |

- 54회 중 52 PASS, 2 FAIL(대시보드 390 두 테마 — 위 P5-03 잔여. 이번 공통 변경과 무관함을 static 시뮬레이션으로 확인).
- 전 화면: 본문 `position: relative` 적용 확인, `.c-sr` 보임 0, 본문 밖 기준 c-sr 0, 문서 세로 넘침 0, 본문 끝 스크롤 시 `window.scrollY` 0.
- 토스트(fixed, 고객사 등록 → `…을 등록했습니다.`): 두 테마 × 1440·390 화면 아래 가운데, 화면 안, 문서 높이 = 뷰포트(`final/shots-misc/toast__*.png`).
- 겹침·숨김 글자 노출: 스크린샷 육안으로 없음(`final/shots-csr/`).

### 13.4 axe 전체 재실행 비교 (`tools/sweep.mjs`·`extra.mjs` 재실행, 집계 `final/axe-compare.md`)

| 항목 | 최초(9ce112c) | 최종(e5a5137) |
|---|---|---|
| 실행 수 | 172 (스윕 160 + 추가 상태 12) | 168 (스윕 156 + 추가 상태 12) |
| critical / moderate | 0 / 0 | 0 / 0 |
| **serious 노드** | **90** | **81** |
| **minor 노드** | **4** | **0** |
| 실행 오류 · 문서 넘침 | 0 · 0 | 0 · 0 |

| 규칙 | 최초 | 최종 | 증감 | 설명 |
|---|---|---|---|---|
| `color-contrast` | 86 | 77 | −9 | 줄어든 것: 품목 빈 안내 3.91(P5-04), Kanban 화면·견적 목록의 칩 노드. 다크 0 유지. 남은 것 대부분 승인 예외(#1 Primary 2.74, #2 상태 글자 3.66, #3 칩 2.81·4.15·4.46). 예외 목록에 명시 없는 것: 회색 칩 4.27(P5-09 — `만료됨`·`철회됨`·`기본`) + **새로 잡힌 `반려됨` 칩 `.p-chip.request` #E5484D/#FFF 3.91**(견적 목록 — 이번 데이터에 반려 견적이 있어 나타남. 코드 변경 때문이 아니며 P5-09와 같은 결정 대상으로 묶음) |
| `listitem` | 4 | 0 | −4 | P5-05 수정 |
| `aria-allowed-role` | 4 | 0 | −4 | P5-05 수정 |
| `scrollable-region-focusable` | 0 | 4 | +4 | **새로 생김 = P5-11**(P5-01 수정으로 품목 표만 스크롤하게 되면서 드러남, 견적 문서 390 두 테마 × 2건). 백로그 |

- 실행 수 차이 4: 최초에는 승인함을 `빈 상태`와 `대기 1건` 두 상태로 열었고, 이번 스윕 시점 데이터는 대기 0건이라 한 상태(빈 상태)만 열었다. 승인 대기 행이 있는 승인함은 키보드 흐름 [4](두 테마)에서 열고 승인까지 수행.
- 관리자로 연 권한 없음 상태 7화면은 스윕 스크립트에 `P5_FORCE_ADMIN` 환경 변수 2줄만 더해 재현(`tools/sweep.mjs`).

### 13.5 P5-10 재현 — **재현됨** (`tools/final-p10.mjs`, `final/p5-10/`)

원래 관찰(최초 키보드 흐름 로그 그대로): 견적 작성 모달 `유효 기한`(`input type=date`)에서 Tab 정지 하나가 `activeElement`=그 input 인 채로 `:focus-visible` false, outline none, box-shadow none — 초점 표시가 없다고 기록했다. 최초 보고서는 이것을 "4번째 Tab 정지 = 브라우저 기본 달력 버튼"이라고 적었는데, 달력 버튼은 shadow DOM 안이라 `activeElement` 로는 구별되지 않는다 — 정지 순서(월·일·연 다음)로 추정한 것이었다. 그때 스크린샷은 찍지 않았다.

재현 조건(이번에 두 테마 모두 재현):
- 브라우저: Playwright 1.65.1 Chromium **159.0.8154.6** headless, 뷰포트 1440×900, 라이트·다크(`localStorage['chz-crm-theme']` + colorScheme)
- URL: 영업 담당자 로그인 → 견적 없는 OPEN 영업기회 `/opportunities/:id`
- 키 순서: Tab… `더보기` → Enter → ArrowDown… `＋ 견적 작성` → Enter(모달 열림, 초점 = 유효 기한 월 칸) → **Tab, Tab, Tab**. 또는 모달의 `닫기` 버튼에서 Tab 4번(월 → 일 → 연 → **4번째**)
- 기대: 다른 칸과 같은 앱 초점 표시(입력 둘레 `box-shadow 0 0 0 2px rgba(90,157,252,.25)`, `:focus-visible` true)
- 실제: 4번째 정지에서 `:focus-visible` false, box-shadow none, outline none → 입력 둘레의 앱 초점 링이 사라진다. 스크린샷에는 달력 아이콘 둘레에 Chromium 기본 얇은 사각 링(라이트 진회색, 다크 옅은 회색)만 보인다 — 표시가 전혀 없는 것은 아니고, 앱 초점 스타일이 적용되지 않는 것(최초 기록의 "outline·그림자 없음"은 input 스타일 기준으로 맞고, 아이콘 둘레 기본 링은 이번에 스크린샷으로 처음 확인)
- 증거: `final/p5-10/light__103.png`(3번째 = 연, 링 있음) vs `light__104.png`(4번째, 앱 링 없음·아이콘 둘레 기본 링), `dark__104.png`, 로그 `final/p5-10/p5-10-{light,dark}.json`
- Frontend가 재현 못 한 이유 추정: 연 칸까지는 정상이고 마우스로는 이 정지에 오지 않는다. 연 칸 다음 Tab 한 번이 더 필요하다

### 13.6 결함 상태표 (P5-01~11)

| 결함 | 심각도 | 상태 | 근거 |
|---|---|---|---|
| P5-01 견적 문서 좁은 폭 본문 가로 넘침 | 높음 | **수정 확인** | §12(498b229), §13.3 #6·#7 에서도 넘침 0 |
| P5-02 저장 뒤 초점 소실 | 중간 | **수정 확인** | §13.2 |
| P5-03 대시보드 좁은 폭 넘침 | 중간 | **부분 수정** — 세로 수정 확인 / 390 본문 가로 429/390 미수정 | §13.2·§13.3 |
| P5-04 품목 빈 안내 대비 | 중간 | **수정 확인** | §13.2 |
| P5-05 Kanban 빈 열 목록 구조 | 중간 | **수정 확인** | §13.2·§13.4 |
| P5-06 본문 바로가기 없음 | 중간 | **수정 확인**(관찰: 로그인 직후 첫 Tab은 body) | §13.2 |
| P5-07 모달 안내문 찌그러짐 | 낮음 | **수정 확인** | §13.2 |
| P5-08 타이포 스케일 밖 글자 크기 | 낮음 | **오너 결정 대기** | 이번 미점검(결정 전) |
| P5-09 회색 칩 4.27 예외 목록 미명시 | 낮음 | **수정 예정** — `반려됨` 칩 3.91도 같은 성격으로 함께 결정 필요 | §13.4 |
| P5-10 날짜 입력 4번째 Tab 정지 앱 초점 표시 없음 | 낮음 | **재현됨**(미수정) — 재현 조건 §13.5 | §13.5 |
| P5-11 좁은 폭 표 스크롤 영역 tabindex·이름 없음 | 낮음 | **백로그(MVP 이후)** | §13.4 |

### 13.7 미점검

| 항목 | 이유 |
|---|---|
| P5-08 | 오너 결정 대기 |
| Chromium 외 브라우저(P5-10·P5-11 포함) | Chromium만 설치 |
| 빌드본(prod) | 개발 서버로 점검(최초와 같음) |
| 승인함 `대기 1건` 상태의 axe | 스윕 시점 데이터에 대기 0건. 대기 행이 있는 승인함은 키보드 흐름으로만 확인 |
| 스크린 리더 실제 낭독 | 도구 없음 |
| 1440 이름 줄 sticky 동작 | 측정한 견적 본문이 15px만 스크롤되어 판정 불가(relative·static 동일) |

### 13.8 실행 기록 (최종 재확인)

| 실행 | 횟수 | 실패 | 비고 |
|---|---|---|---|
| 환경(compose up, provisioning, vite) | 3 | 0 | |
| 시드 흐름 live-*-flow 9종 | 9 | 0 | |
| P5-10 재현 `final-p10`(light·dark) | 2 | 0 | 두 번 다 재현됨(제품 결과) |
| 일괄 스윕 `sweep.mjs`(light·dark + 관리자 권한 없음 light·dark) | 4 | 0 | 156회, 실행 오류 0 |
| c-sr 영향 `final-csr` | 1 | 0 | 54회 중 제품 FAIL 2(대시보드 390) |
| 원인 관찰 `final-probe`(static 시뮬레이션) | 1 | 0 | |
| 추가 상태 `extra.mjs` | 1 | 0 | 12회 |
| 키보드 흐름(light·dark) | 2 | 0 | 단계 FAIL 각 1(P5-06 관찰, 제품 결과) |
| 품목 0건 견적 찾기 `final-empty` | 1 | 0 | 기존 견적 사용(새로 만들지 않음) |
| 개별 항목 `final-misc`(P5-04·P5-06·토스트) | 1 | 0 | 12회, 고객사 4건 생성 |
| 비교 집계 `final-compare` | 1 | 0 | |
| 보고서 절 추가(셸 heredoc 인용 오류) | 1 | 1 | 작업 도구 오류 — 아무것도 쓰이지 않음, 파일 도구로 다시 씀 |
| 합계 | 27 | 1 | 환경 오류 0, 점검 스크립트 오류 0. 제품 결과로서의 실패: 대시보드 390 가로 2, 로그인 직후 첫 Tab 2, P5-10 재현 2, axe P5-11 4 |

## 14. 마지막 표적 재확인: P5-03·08·09·10 (2026-12-15, develop 200edbf)

- 대상: `origin/develop` **200edbf** (Merge fix/p5-final). `qa/p5-ui-a11y` fast-forward(3e3802f → 200edbf). 제품 변경은 `dashboard/DashboardPage.tsx`(담당자 표를 `.c-tablewrap` 로 감쌈)와 `styles/crm-ext.css` 두 파일. backend 변경 0 → 이미지 재사용. 제품·테스트 코드 수정 없음.
- 환경: compose `qa2`(55623/18623, 허용 출처 5623·5624·5173), vite 5623, Playwright 1.65.1 / **Chromium 159.0.8154.6**(지난번과 같음). 시드: provisioning + live 흐름 3종(opportunity·quotation-transition·dashboard) 통과. 시간 제한(22:25 보고)으로 대상 4건 + 닿는 화면만.
- 공통 스타일 변경 범위(diff): `.p-chip.gray`·`.p-chip.request` 글자색(모든 칩 사용 화면), 날짜·시간 입력 `:focus-within` 링(모든 날짜 입력), `.c-listhead h1/h2` 720 미만 16px 규칙 삭제(모든 목록), `.c-drawer-h h2` 16→18, `.c-sec-h`·`.c-dash-head h2`·`.c-dash-sub` 13·16/700→14/600, `.c-dash-table` 셀 줄바꿈.

| 결함 | 측정(`tools/last-check.mjs`, `tools/last-gray.mjs`, 결과 `last/axe/last-check.json`·`last-gray-chip.json`) | 결과 |
|---|---|---|
| **P5-03** 대시보드 390 본문 가로 429/390 | 영업 관리자 `/dashboard` 390·719 × 라이트·다크, 실제 데이터(담당자 3행) + **큰 데이터 주입**(담당자 응답을 브라우저에서 30행·이름 약 100자·성공 999,999건·금액 999,999,999,999원·진행 888,888건으로 바꿈) = 16회 | **수정 확인** — 16회 모두 `main.p-body` 390/390(719/719), 문서 가로·세로 넘침 0(844/844). 표 영역 `.c-tablewrap` 344/344(가로 스크롤 필요 없음 — 셀 줄바꿈), 머리 `진행 중` 오른쪽 끝 367 = 표 영역 끝 367, 모든 행 마지막 칸 잘림 0. 스크린샷 `last/shots/p5-03-big__light__390.png` 등 8장 |
| **P5-10** 날짜 입력 4번째 Tab 정지 | 지난번 재현 조건 그대로(1440, 두 테마, 영업 담당자 → 영업기회 `더보기`→`＋ 견적 작성` 키보드, 모달 `닫기`에서 Tab) | **수정 확인** — 4번째 정지: `:focus-visible` false 그대로지만 `:focus-within` true → 입력 둘레 앱 링 `box-shadow 0 0 0 2px` 라이트 rgba(90,157,252,.25)·다크 rgba(141,190,255,.3), 테두리 초점색(1·2·3번째 정지와 같음). 스크린샷 `last/shots/p5-10__{light,dark}__stop4.png` |
| P5-10 부작용(PM 기준) | 같은 실행에서 다른 입력 종류 Tab 표본, 두 테마 | 앱 초점 표시 유지: 텍스트(표시명·등록번호·웹 도메인 — box-shadow 링), select(소유자·분류·관할·식별자 유형), textarea(조건 문구), 버튼(취소·닫기 — outline 2px), 콤보박스(담당자 등록 고객사), 체크박스(사용자 등록 역할 — outline 2px 라이트 #256BCB·다크 #A6CDFF). 숫자(견적 수량): 이번 데이터의 작성중 견적에 품목 행이 없어 **미점검**. 라디오: 표본 화면에 없음 → **미점검** |
| **P5-09** 회색·반려됨 칩 대비 | 그려진 값 대비 계산 + axe `color-contrast`, 두 테마 | **수정 확인** — `반려됨` `.p-chip.request`(견적 목록 실데이터): 라이트 글자 #2B2F36/배경 #FFF **13.44**, 다크 #FFAAA7/#192532 **8.55**(이전 3.91). 회색 칩: 이번 데이터에 회색 칩이 없어 견적 목록 본문에 `<span class="p-chip gray">`를 넣어 측정 — 라이트 #2B2F36/#EFF1F5, 다크 #B3C2D2/#2A3A4C, axe `color-contrast` **통과**(이전 4.27 위반). 둘 다 4.5 이상이라 승인 예외(#3)에 기대지 않아도 됨 |
| **P5-08** 글자 크기 체계 | getComputedStyle, 1440·390, 라이트 | **수정 확인** — 목록 머리(`/accounts` `.c-listhead h1`) 18px/700(1440·390 모두; 이전 390은 16px), 서랍 제목(연동 요청 서랍 `.c-drawer-h h2`) 18px/700, 섹션 제목(같은 서랍 `.c-sec-h` "시도 이력") 14px/600, 대시보드 카드 제목(`.c-dash-head h2`) 14px/600, 대시보드 소제목(`.c-dash-sub`) 14px/600, 카드 제목(견적 `견적 조건` `.p-card-h h2`) 14px/600 — PM 기대값과 모두 일치 |

### 14.1 axe 표적 재실행 (`tools/sweep.mjs`, 결과 `last/axe/sweep-{light,dark}-target.json`)

대상 16개 화면(대시보드·견적 목록·견적 문서·작성중 견적·연동 요청·고객사/담당자/상품/Lead/영업기회 상세·공통 코드·사용자·고객사·담당자·Lead 목록·Task) × 라이트·다크 × 1440·390 = **60회**(실행 오류 0; 견적 목록 등 일부는 데이터상 같은 화면). 지난번(§13, e5a5137)의 **같은 화면** 결과와 비교:

| | §13 같은 화면 | 이번 |
|---|---|---|
| serious 노드 | 61 | **48** |
| minor | 0 | 0 |
| `color-contrast` | 57 | 44 |
| `scrollable-region-focusable`(P5-11) | 4 | 4 |
| **새로 생긴 위반 종류** | — | **0** |
| 사라진 종류 | — | 3.91 #E5484D/#FFF(반려됨 칩), 4.27 #6B7280/#EFF1F5(회색 칩) |

남은 `color-contrast` 는 모두 승인 예외(#1 Primary 2.74, #2 상태 글자 3.66, #3 칩 2.81·4.15·4.46). 전체 168회 재실행은 시간 제한으로 하지 않음(지난번 전체 serious 81 중 이번 표적 밖 화면 값은 변경 대상 아님).

### 14.2 결함 상태표 (최종)

| 결함 | 심각도 | 상태 |
|---|---|---|
| P5-01 견적 문서 좁은 폭 본문 넘침 | 높음 | 수정 확인(§12) |
| P5-02 저장 뒤 초점 | 중간 | 수정 확인(§13) |
| P5-03 대시보드 좁은 폭 넘침 | 중간 | **수정 확인**(세로 §13, 가로 §14) |
| P5-04 품목 빈 안내 대비 | 중간 | 수정 확인(§13) |
| P5-05 Kanban 목록 구조 | 중간 | 수정 확인(§13) |
| P5-06 본문 바로가기 | 중간 | 수정 확인(§13, 관찰: 로그인 직후 첫 Tab은 body) |
| P5-07 모달 안내문 | 낮음 | 수정 확인(§13) |
| P5-08 글자 크기 체계 | 낮음 | **수정 확인**(§14) |
| P5-09 회색·반려됨 칩 대비 | 낮음 | **수정 확인**(§14) |
| P5-10 날짜 입력 달력 버튼 초점 | 낮음 | **수정 확인**(§14) |
| P5-11 좁은 폭 표 스크롤 영역 tabindex·이름 | 낮음 | 백로그(MVP 이후) |

### 14.3 미점검(이번)

| 항목 | 이유 |
|---|---|
| 숫자 입력(견적 수량)·라디오의 초점 표시 | 수량: 작성중 견적에 품목 행 없음(시간 제한으로 데이터 추가 안 함). 라디오: 표본 화면에 없음 |
| 회색 칩의 실데이터 화면 | 이번 시드에 회색 칩 상태(만료·철회·기본 등) 없음 → 주입 요소로 측정 |
| 전체 40화면 axe | 시간 제한 — 변경이 닿는 16화면만 |
| Chromium 외 브라우저·빌드본·스크린 리더 | 이전과 같음 |

### 14.4 실행 기록

| 실행 | 횟수 | 실패 | 비고 |
|---|---|---|---|
| 환경(up, provisioning, vite) | 3 | 0 | |
| 시드 흐름 3종 | 3 | 0 | |
| 표적 axe 스윕(light·dark) | 2 | 0 | 60회 |
| `last-check` | 3 | 2 | 1차: P5-03 8회 성공 후 P5-10이 견적 없는 영업기회 없음으로 중단(데이터)·관리자 로그인 30초 초과(동시 스윕 부하, 환경). 2차: 스크립트 수정 패치가 문자열 불일치로 적용 안 된 채 실행돼 같은 오류(작업 실수). 3차: 영업기회 API 생성·로그인 재시도 추가 → 성공 |
| `last-gray` | 1 | 0 | |
| 합계 | 12 | 2 | 제품 원인 실패 0 |
