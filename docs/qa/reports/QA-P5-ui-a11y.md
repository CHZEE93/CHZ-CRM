# QA-P5 전체 화면 디자인·접근성 점검

- 작성 2026-12-14 · 독립 검수(QA2, Claude) · 제품·테스트 코드 수정 없음(보고만)
- 대상 커밋: `origin/develop` **9ce112c** (= main c13eef4), 브랜치 `qa/p5-ui-a11y`(로컬 커밋만, push 없음)
- 근거는 이 문서에 적은 실행에서 직접 관찰한 값뿐이다. 하지 않은 것은 "미점검(이유)"로 적었다.
- 증거 폴더: `docs/qa/reports/p5-ui-a11y/` — `shots/`(스크린샷 145장), `axe/`(원시 JSON), `keyboard/`(키보드 흐름 로그·스크린샷), `tools/`(실행 스크립트), `aggregate.md`(자동 집계표)

## 1. 판정 요약

| 항목 | 결과 |
|---|---|
| 스크린샷·넘침 (40개 화면·상태 × 라이트/다크 × 1440/390 = 160회 + 추가 상태 12회 + 본문 넘침 측정 66회) | **FAIL 3화면** — 견적 문서(390·719px 본문 가로 넘침, P5-01), 대시보드(390·719px 문서 세로 넘침, P5-03), 고객사 등록 모달(390px 안내문 찌그러짐, P5-07 낮음). 나머지 PASS |
| axe-core 4.10 (WCAG 2.0/2.1 A·AA + best-practice) | 위반 노드 **serious 90 / minor 4** (critical·moderate 0). 그중 승인된 대비 예외가 아닌 것 **2종**: 견적 품목 빈 안내 빨강 글자(P5-04), Kanban 빈 열 목록 구조(P5-05). 다크 테마 대비 위반 0 |
| 키보드 전용 흐름 (로그인 → 고객사 등록 → 견적 작성 → 승인), 라이트·다크 | **흐름 완주 PASS**(마우스 0회). 결함 2: 임시 저장 뒤 초점 소실(P5-02), 본문 바로가기 없음(P5-06) |
| 디자인 톤(색 토큰·타이포·간격) | 하드코딩 색 0건(토큰 정의부 제외). 타이포 스케일 밖 16px 3곳·13px/700 소제목(P5-08, 낮음) |
| 결함 | **높음 1 · 중간 5 · 낮음 4** (치명 0) |
| **Quality Gate 권고** | **CONDITIONAL PASS** — P5-01(높음) 수정·재확인을 조건으로. 중간 5건은 다음 묶음 수정 권고 |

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

### P5-01 견적 문서가 720px 미만·719px에서 본문 전체가 가로로 넘친다 — **높음**
- 화면·모드·폭: `/quotes/:id` 승인대기·작성중 두 상태, 라이트·다크, 390·719px(1099px은 정상)
- 재현: 영업 관리자 로그인 → 폭 390px → 견적 문서 열기 → 탭 `견적서`
- 기대: layout §5 `< 720`: "읽기 전용 + 안내, 표만 가로 스크롤", 본문 영역 가로 넘침 0(명세 실측 84회 0). test-plan D01/D02 인수 기준과 같은 내용
- 실제(사실): 탭 본문의 `section.p-card` 오른쪽 끝 811px → `main.p-body` scrollWidth 811 / clientWidth 390(719px에서는 811/719). `견적 조건`·`품목` 카드의 오른쪽 테두리가 화면 밖, 품목 표의 단가·공급가액 열이 보이지 않고 본문 전체가 옆으로 밀린다. 헤더 카드(번호·액션·핵심 필드)는 폭 안에 맞는다. 안내 `품목 편집은 더 넓은 화면에서 할 수 있습니다.`는 표시된다
- 증거: `p5-ui-a11y/shots/quote-draft__probe__390.png`, `quote-detail__dark__390.png`, `quote-detail-draft__light__390.png`, `axe/body-overflow.json`
- 추정 원인·담당: 품목 표의 최소 폭이 카드까지 밀어내는 것(표를 감싼 가로 스크롤 영역 또는 카드의 `min-width:0` 부재). Frontend

### P5-02 견적 `임시 저장` 뒤 키보드 초점이 사라진다 — 중간
- 화면: `/quotes/:id` 작성중, 라이트·다크, 1440
- 재현: 키보드로 품목 추가 → Tab으로 `임시 저장` → Enter → 토스트 확인 후 `document.activeElement` 확인
- 기대: 초점이 남아 있다(누른 버튼 또는 다음 주 버튼 `▶ 승인 요청`). WCAG 2.4.3
- 실제(사실): `document.activeElement` = `body`(두 테마 모두). 다음 Tab이 문서 처음(내비)부터 다시 시작한다
- 증거: `keyboard/keyboard-light.json`·`keyboard-dark.json` 의 note `저장 후 초점`
- 추정: 저장으로 변경이 없어지면 `임시 저장`이 `disabled`가 되어 초점을 잃는다(같은 흐름 첫 Tab 순서에서 변경 전 `임시 저장`이 Tab 순서에 없음을 관찰). Frontend

### P5-03 대시보드가 390·719px에서 문서 자체가 세로로 스크롤된다 — 중간
- 화면: `/dashboard` 영업 관리자, 라이트·다크, 390·719px(1440 정상)
- 재현: 폭 390 → 대시보드 → 창(문서) 스크롤을 끝까지
- 기대: 다른 화면처럼 문서 높이 = 뷰포트, 내용은 `main.p-body` 안에서만 스크롤
- 실제(사실): 390px `documentElement.scrollHeight` 1357 / clientHeight 844(719px 1143/844). 문서를 끝까지 내리면 상단바·내비가 화면 밖으로 올라가고 아래가 빈 캔버스다. 같은 측정에서 `main.p-body` 가로 429/390. 화면 밖 절대 위치 요소는 `caption.c-sr`(시각적으로 숨긴 표 제목) 2개뿐: top 1015·1356
- 증거: `shots/dashboard__light__390__doc-scrolled-bottom.png`, `dashboard__dark__390.png`(전체 페이지 캡처의 아래 빈 영역), `axe/body-overflow.json`
- 추정 원인: `.c-sr` 캡션이 스크롤 영역 밖 기준으로 배치되어 문서를 늘림. Frontend

### P5-04 견적 품목 빈 안내 문구가 빨강 글자 3.91:1 — 중간
- 화면: `/quotes/:id` 작성중·품목 0건, 라이트, 1440·390(다크 PASS)
- 재현: 품목 없는 작성중 견적 열기 → 품목 표의 `품목을 1개 이상 추가해주세요.`
- 기대: design-system-mapping §11.2 C — 이 문구를 예시로 들어 `--c-text-error`(라이트 = `--p-text` + 빨강 ⚠ 아이콘), 4.5:1. 예외 목록 #2는 "오류 안내문은 예외 아님"
- 실제(사실): `<span class="p-placeholder-err">` 글자색 #E5484D(스킬 `--p-danger`) on #FFF = 3.91:1, axe `color-contrast` serious. 아이콘은 빈 체크박스 모양
- 증거: `shots/quote-detail-draft__light__1440.png`, `axe/sweep-light-pass2.json`
- 추정: `LineEditor.tsx:295`·`LineTable.tsx:122` 가 스킬 클래스를 그대로 써서 `--c-text-error` 보정이 빠짐. Frontend

### P5-05 Kanban 빈 열의 목록 구조 오류(axe serious) — 중간
- 화면: `/opportunities` Kanban, 라이트·다크, 1440·390
- 재현: 영업 담당자 → 영업기회 → `Kanban` → 건수 0인 열(예: 협상)
- 기대: 목록 항목은 목록 역할 부모 안에 있다(axe `listitem`)
- 실제(사실): `<ul aria-label="협상 영업기회" role="status">` 안에 `<li class="c-kempty">` → `listitem` serious 1, `aria-allowed-role` minor 1(`ul`에 status 역할 불가). 화면 표시는 정상
- 증거: `axe/extra.json`, `shots/extra-opportunity-kanban__{light,dark}__{1440,390}.png`
- 추정: 빈 열 알림을 위해 `ul` 에 `role="status"` 를 붙여 목록 의미가 깨짐. Frontend

### P5-06 본문 바로가기(skip link)가 없다 — 중간
- 화면: 셸 전체, 두 테마
- 실제(사실): 로그인 뒤 첫 Tab 대상은 내비 `홈`. 고객사 목록 본문 첫 버튼(`＋ 신규 고객사`)까지 Tab 14회(내비 11 + 상단바 3). 소스에 skip link 없음(`grep 본문 바로가기|skip` 0건)
- 기대: WCAG 2.4.1(반복 블록 우회). 랜드마크(`navigation` "주 메뉴", `main`)는 있어 보조기기 사용자는 우회 가능 — 키보드만 쓰는 시각 사용자에게는 우회 수단 없음
- 증거: `keyboard/keyboard-light.json` (where=`accounts`, `nav`)
- 담당 추정: Frontend(명세에 요구가 있는지는 확인 못 함 — UX 확인 필요)

### P5-07 고객사 등록 모달 하단 안내문이 390px에서 세로로 찌그러진다 — 낮음
- 화면: 고객사 등록 모달, 라이트·다크, 390
- 실제(사실): 하단 `필수 항목(표시명)을 입력해주세요.`가 버튼 3개 옆 좁은 열에서 2~3글자씩 7줄로 줄바꿈
- 증거: `shots/extra-account-create-modal-errors__light__390.png`, `__dark__390.png`
- 기대: 안내문은 버튼 줄 위·아래 한 줄로(좁은 폭에서 줄바꿈 배치). Frontend 추정

### P5-08 타이포 스케일 밖 글자 크기 — 낮음
- 16px 3곳·13px/700 소제목 2곳(§7 표). 명세 §2.3 스케일 18/14/13/12/11/20/28에 16이 없고, 섹션 제목은 14/600. Frontend(또는 명세에 16 추가 — UX 결정)

### P5-09 회색 칩 `모의 주문` 4.27:1이 예외 목록에 없다 — 낮음
- 연동 요청 라이트, `.p-chip.gray` #6B7280 on #EFF1F5. 예외 #3은 정보·성공·지연·점검·완료 칩을 적었고 회색 칩은 없다. 상태 칩으로 보고 예외에 추가할지, 글자색을 올릴지 결정 필요(Frontend/Architect)

### P5-10 날짜 입력의 달력 버튼에 초점 표시가 없다 — 낮음
- 견적 작성 모달 `유효 기한`의 4번째 Tab 정지(Chromium 기본 달력 버튼): outline·그림자 없음, `:focus-visible` false. 브라우저 기본 컨트롤이라 영향이 작다. Frontend(::-webkit-calendar-picker-indicator 초점 스타일)

심각도별: 치명 0 · **높음 1**(P5-01) · 중간 5(P5-02·03·04·05·06) · 낮음 4(P5-07·08·09·10).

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

**CONDITIONAL PASS.** 치명 0, 자동 접근성 검사에서 승인 예외 밖 위반은 2종(P5-04, P5-05)으로 작고, 키보드만으로 핵심 흐름(로그인 → 고객 등록 → 견적 작성 → 승인)을 두 테마에서 끝까지 수행했다. 다크 테마는 대비 위반 0이다. 조건: **P5-01(견적 문서 좁은 폭 본문 넘침)** 은 명세 폭 구간 인수 기준(D01/D02) 위반이라 수정 후 390·719px 두 테마 재확인. P5-02~06(중간 5건)은 다음 수정 묶음 권고, 낮음 4건은 백로그.
