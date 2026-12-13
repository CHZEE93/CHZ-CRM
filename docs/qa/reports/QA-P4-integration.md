# PHASE 4 통합 QA · 2차(인수)

2026-12-13 KST · 브랜치 `qa/p4-integration-qa2` · 독립 검수(제품·시험 코드 무변경). 1일차 원문은 [QA-P4-integration-day1.md](QA-P4-integration-day1.md).

**권고: CONDITIONAL PASS.** 이 문서의 PASS는 이번 작업에서 직접 실행한 결과만 근거로 한다. 범위 1~3(SUMMARY 권한, 역할 4종 E2E, 보안)에서 제품 결함은 0건이다. 결함 4건(QA2-01~04)은 모두 수동 실서버 흐름 스크립트의 결함(Low)이며 제품 동작에는 영향이 없다. 4건 모두 수정 확인(재검증 PASS)으로 닫았다(QA2-04는 8a88585, §13). 조건은 다음과 같다. ① MVP 추가 2건과 그 후속인 비밀번호 변경 오입력 제한(429)은 모두 검수해 PASS다: 구성원 비활성화 이관(①, 87f4b66, §10), 첫 로그인 비밀번호 변경 강제(②, 4cf1b4b, §11), 오입력 제한(②a, 8a88585, §13). ② 성능(DE-2), 감사 1년 보존, 전 화면 디자인·접근성은 이번 검수에서 실행하지 않았다. ③ 재활성화 시 소유자 재지정은 수용된 예외다. 관찰 OBS-1·OBS-2는 수용·후속(PM item 136), OBS-3은 수용(변경 없음)이다.

## 1. 대상과 이력

| 항목 | 값 |
|---|---|
| 기반 | 로컬 `qa/p4-integration` = `9921b3e`. develop의 조상이며 자체 커밋은 없다. 이전 보고서·증거는 cunner 워크스페이스에 미커밋 상태였으므로 읽기 전용으로 복사했다([day1 보고서](QA-P4-integration-day1.md), [p4-day1/](p4-day1/)). |
| 실행 대상 | `5f4706d`(시작 시 origin/develop) → 실행 중 `281168b`(V1 수정 병합, 프론트 시험·ci.sh만 변경) → 커밋 직전 `2834c5e`(perf 스크립트·문서만, `backend/src`·`frontend/src` 변경 0). **제품 코드는 세 SHA 모두 동일**하다. 실서버 스택 이미지는 5f4706d로 빌드했고 ci.sh live는 281168b에서 실행했다. |
| 브랜치 처리 | `qa/p4-integration`(9921b3e)에서 `qa/p4-integration-qa2`를 만들고 develop으로 fast-forward했다(5f4706d → 281168b → 2834c5e). |
| 환경 | Windows 11 + WSL, Docker WSL 소켓. Compose 프로젝트 `qa2`: db 127.0.0.1:55727, api 127.0.0.1:18727, Worker 1개(Mock ERP ACCEPT), `.env.example` 자리표시자 값. ci.sh live는 별도 `qa2ci-live`(18728/55728)에서 실행했고 종료 시 자동 정리됐다. Node 24.12.0, Playwright Chromium(프로젝트 버전 1.65.1). 브라우저 흐름은 HEAD frontend를 `git archive`로 임시 디렉터리에 풀고 `npm ci` 후 실행했다. 작업 트리의 `frontend/docs`는 건드리지 않았다. |
| 시드 | README 절차: `provisioning admin`(QA2 가상기업 A, qa2-admin-a) → `dev-users`(sales-rep·sales-manager·integration-operator) → `provisioning admin`(QA2 가상기업 B, qa2-admin-b). 관리자 API로 A에 영업 담당자 qa2-rep2를, 스크립트 전제용 관리자 qa2-admin2·qa2-ci-admin을 추가했다. B에는 영업 담당자 qa2-rep-b·영업 관리자 qa2-mgr-b를 추가했다. 비밀번호는 실행마다 무작위로 만들어 저장소 밖에만 두었다. 증거에는 `<redacted>`로 남겼다. |
| 기업 ID | A `01a26d8b-540f-738a-9207-02b3fcbfb804` · B `01a26d8b-78ba-747d-bfe0-d55ee2e361b6` |

## 2. 실행한 명령과 횟수(재시도·도구 오류 포함 전부)

| # | 무엇 | 명령 / 스크립트 | 실행 | 결과 |
|---|---|---|---|---|
| 1 | 전용 스택 기동·시드 | `qa2.sh up` / `qa2.sh seed`(compose `-p qa2`, scripts/lib/compose.sh 재사용) | 1 / 1 | 기업 2·역할 4·권한 105·단계 5 확인 |
| 2 | 범위 1 SUMMARY API | [probes/summary-scope.mjs](p4-qa2/probes/summary-scope.mjs) | 3 | 1회: 35확인 중 8 FAIL, **도구 오류**(기회 금액을 Money 객체가 아니라 문자열로 보냄. 이후 연쇄 실패) · 2회: 크래시, **도구 오류**(비슷한 이름 신규 등록에 사유 필요 422. 제품 정상 동작) · 3회: **35/35 PASS** |
| 3 | 범위 1 SUMMARY 화면 | [probes/summary-ui.mjs](p4-qa2/probes/summary-ui.mjs) | 1 | **6/6 PASS** |
| 4 | 범위 2 브라우저 흐름 13종 | `frontend/scripts/live-*-flow.mjs`([run-flows 기록](p4-qa2/e2e/runs.log)) | r1 13 + r2 2 | r1 10 PASS / 3 FAIL(모두 스크립트 결함, §5) · r2 dashboard·admin 전제 보정 후 **2/2 PASS** |
| 5 | 범위 2 실서버 대조(CI 단계) | `CRM_CI_PROJECT=qa2ci bash scripts/ci.sh live` @281168b | 1 | **통과 232 · 실패 0 · 건너뜀 0**(최소 232), [로그](p4-qa2/ci-live-281168b.txt) |
| 6 | 범위 3 보안 API | [probes/security.mjs](p4-qa2/probes/security.mjs) | 1 | 52확인 중 3 FAIL, 모두 **도구 오류**(재시도에 Idempotency-Key 누락 400. 기회가 견적 발송 불가 단계여서 발송·수락 409). 나머지 49 PASS |
| 7 | 〃 재실행 | [security-d2.mjs](p4-qa2/probes/security-d2.mjs) | 1 | 10확인 중 4 FAIL, **도구 오류**(수락 시각을 발송 전으로 줌 → 422 ACCEPTED_AT_OUT_OF_RANGE, 제품 정상) |
| 8 | 〃 재실행 | [security-d3.mjs](p4-qa2/probes/security-d3.mjs) | 2 | 1회: 로그인 429 RATE_LIMITED로 중단. 같은 IP 분당 20회를 넘긴 것으로 **제품 정상 동작**이다 · 2회: **10/10 PASS** |
| 9 | 필수 시나리오 수치 재확인 | [probes/required-recheck.mjs](p4-qa2/probes/required-recheck.mjs) | 1 | **6/6 PASS** |
| 10 | 로그인 잠금·IP 제한(실서버) | [probes/lockout.mjs](p4-qa2/probes/lockout.mjs) | 1 | **8/8 PASS** |
| 11 | 유휴 세션 만료(실서버) | api를 `CRM_SESSION_IDLE_TIMEOUT_MINUTES=1`로 임시 재기동 → [session-idle.mjs](p4-qa2/probes/session-idle.mjs) → 원래 api 복구 | 1 | **3/3 PASS** |
| 12 | prod 가드 | [prod-guard.txt](p4-qa2/prod-guard.txt): `compose run --rm --no-deps` api·worker × CRM_ENV·어댑터 10조합 + 재확인 1 | 11 | 기대 조합 모두 일치, 관찰 1(§5 OBS-1, 수용·후속) |
| 13 | 로그 비밀값 검사 | api·worker·db 컨테이너 로그에서 비밀번호·증빙·연락처·쿠키 문자열 grep([결과](p4-qa2/log-secret-scan.txt)) | 1 | **0건** |
| 14 | 백엔드 보안 시험 부분 | `compose --profile test run test pytest tests/f04 tests/f03 tests/f06 tests/rbac tests/admin tests/test_erp_adapter_prod_guard.py tests/customer/test_contacts.py` | 1 | **2549 passed · 818 skipped · 0 failed**(450초). 건너뜀은 모두 rbac 교차 스위트의 설계상 매개변수 건너뜀("권한 없는 역할은 403 (위 테스트)") |

합계: 위 표의 실행 42회(도구 오류·재시도 포함. 데이터 준비 스크립트 setup·add-admin2·flow-data-r2 3회는 별도). 도구 오류로 다시 돌린 실행은 5회다(summary-scope 2, security·d2 각 1, d3 1). 판정에 쓴 최종 실행에서 **제품 실패 0**, 스크립트 실패 3(r1)이다. ci.sh 전체(백엔드 전 단계·화면 점검)는 다시 돌리지 않았다. AGENTS §4-1 "검증 1회 원칙"에 따라 병합 시 결과([p4-day1/ci.txt](p4-day1/ci.txt), 9921b3e 3607 passed)는 참고로만 두었고 판정 근거로 쓰지 않았다.

## 3. 범위별 판정

### 3.1 범위 1 · SUMMARY 권한 — PASS

근거: [summary-scope.txt](p4-qa2/summary-scope.txt) · [jsonl](p4-qa2/summary-scope.jsonl), [화면 결과](p4-qa2/ui/summary-ui.txt) · [스크린샷·DOM](p4-qa2/ui/). rep1 소유 고객 `01a26d8e-2431-…`, 담당자 `01a26d8e-2470-…`, 기회 `01a26d8e-24f5-…`. 대상자는 같은 기업 다른 영업 담당자 rep2, 연동 운영자 op, 영업 관리자 mgr이다. 기대 근거는 api-conventions §3.2·§5(D-11), architecture §6.3, FR G1이다.

| 구분 | 확인 | 결과 |
|---|---|---|
| 노출 필드 | 고객 단건·목록·검색 = `accessLevel,id,accountNumber,name,status` 5필드, ETag 없음. 담당자 = `accessLevel,id,name,businessEmail,businessPhone`(직함·소유자 없음). 전화·주소·등록번호·도메인·소유자 문자열 부재. 중복 확인 응답도 요약만 | PASS (S1-1~6) |
| 고객·담당자 행위 | 수정·보관·담당자 수정·비활성화 → **404**(존재 비노출), 이관·재활성화 → **403**(권한 없음). 거부 후 version·값 불변 | PASS (S2-1~8) |
| 하위 레코드 | 타 소유 기회 단건·수정·단계 이동·Lost·단계 이력, 견적 단건·개정·제출, Task 단건·완료, 활동 단건, Lead → 모두 404. 목록(고객·기회 필터)은 0건. 공유 고객을 거쳐도 활동 비노출(V-06) | PASS (S3-1~7) |
| 연결(허용) | rep2가 공유 고객에 자기 기회·활동 생성 201(소유자 rep2). rep1은 그 기회를 볼 수 없다(404). rep1 고객의 `relatedCounts`는 rep1 범위만 센다(openOpportunities=1) | PASS (S4-1·2·5·6) |
| 보관 고객 | 소유자 보관 후 rep2 단건 404·목록 미노출 | PASS (S5-1) |
| 집계 | rep2 파이프라인 집계에 rep1 기회 금액 미포함 | PASS (S6-1) |
| 연동 운영자(S) | 고객·담당자 SUMMARY. 고객 수정·생성, 기회·견적 조회 403 | PASS (S7-1·2) |
| 대조 | 영업 관리자 FULL(전화·직함·ETag). 운영 관리자 고객 FULL이며 영업 키 relatedCounts null, 기회 403 | PASS (S8-1·2) |
| 화면 | rep2 고객 상세에 "요약 보기 · 편집은 소유자만 할 수 있습니다" 표시, 고객 코드·담당자(이름·업무 전화·이메일)만 보이고 행위 버튼은 이전·다음 두 개뿐이다. 담당자 상세에 직함·수정 버튼이 없다. 타 소유 기회 URL은 내용 없이 API 404. 목록 행에 전화 값 없음. 영업 관리자는 같은 화면 FULL | PASS (U1~U6) |

S4-3·S4-4 **PASS**(PM 판정 2026-12-13: 결정 D-11 A-1안에 따른 의도된 동작 — 조회·연결 범위 COMPANY, Contact는 자체 소유권. 근거 [owner-decisions.md D-11](../../architecture/owner-decisions.md), [ADR-013](../../architecture/adr/ADR-013-rbac-data-scope.md)): rep2가 rep1 고객 아래에 **자기 소유 담당자**를 만들 수 있다(201). 자기 기회의 주요 담당자로 rep1 소유 담당자를 연결할 수도 있다(201). D-11 "연결"과 B-4 "Contact 자체 소유권"에 부합한다. 결과적으로 고객 소유자 rep1은 자기 고객 아래에 편집할 수 없는(SUMMARY) 담당자를 보게 된다. 1일차부터 이어진 "다른 담당자 고객 조회 시 SUMMARY 필드·행위 검증"은 이 절로 마무리한다.

### 3.2 범위 2 · 역할 4종 E2E — PASS(제품), 스크립트 결함 3건

| 흐름(역할) | r1 @5f4706d | r2 | 비고 |
|---|---|---|---|
| customer(영업 담당자·운영 관리자) | PASS 10 | | |
| customer-lookups(담당자·관리자) | PASS 9 | | 이관 뒤 FULL → SUMMARY 화면 전환 포함 |
| lead(담당자·관리자) | **FAIL** 7/8 | — | QA2-01. 전환 결과 단계에서 중단되어 이후 고객 링크 이동·부적격·관리자 재개 UI는 미실행(API는 ci live live-lead 26건 PASS). **재확인(§12): 911ab19 수정 후 새 시드에서 PASS 10/10**(부적격·관리자 재개 UI 포함) |
| opportunity(담당자·관리자) — **V3 재검** | PASS 26 | | 영업 담당자 ⋯ 메뉴: 견적 작성 있음, 이관·재개 없음. 관리자 재개·이관 |
| kanban-move / row-move(담당자) | PASS 22 / 19 | | |
| activity(담당자) — **V4 재검** | PASS 27 | | 탭·패널 건수 1→2 조건 대기 단언 통과(1회 실행. 간헐성 해소의 통계적 확인은 아님) |
| catalog(관리자·담당자) | PASS 20 | | |
| quotation(담당자·관리자) | PASS 37 | | 화면 행 공급가·세액 = 서버 계산 |
| quotation-transition(담당자·관리자·운영 관리자) — **V6 재검** | PASS 33 | | Worker 가동 중 견적 PENDING → 기회 WON + 같은 requestId, ACTION_REQUIRED 허용 상태 |
| integration(4역할 + 연동 운영자) | PASS 42 | | 412 후 입력 유지·재저장, 영업 담당자 requestId 403 |
| dashboard(4역할) | **FAIL** 49/52 | PASS 52/52 | QA2-02. rep2에 견적·12월 기회를 만든 뒤 통과. **재확인(§12): 업무 데이터 0건 DB에서 REP2 지정 PASS 53/53, REP2 미지정(자동 생성) FAIL → QA2-04** |
| admin(운영 관리자) | **FAIL**(30초 대기 초과) | PASS 30 | QA2-03. 관리자 이메일에 `ci-admin`이 들어가게 한 뒤 통과 |
| ci.sh live(12+1 파일) @281168b | 232/0/0 | | **V1 live-customer-rep 3/3 PASS**(develop 반영 확인: b31ba84, ci.sh 편입·L87 기대 목록 수정) |

수정 4건 반영 상태: V6(3c5b9d8)·V3(3c5b9d8)·V4(d33cf8a)·V1(b31ba84)은 모두 develop에 있고, 위 실행에서 PASS를 확인했다.

### 3.3 범위 3 · 보안 — PASS

| 항목 | 근거 | 결과 |
|---|---|---|
| 역할별 접근(직접 API) | [security.txt](p4-qa2/security.txt) A-*: 18개 GET × 4역할이 표 §3.2와 일치(허용 200, 나머지 403). 쓰기 4종(품목·고객·Lead·사용자 생성) 허용 역할 201·나머지 403, 거부된 쓰기로 생긴 행 0건. 연동 재시도·매핑 정정은 연동 운영자만 권한 통과(없는 ID 404), 나머지 403([d3](p4-qa2/security-d3.txt)). 견적 승인은 영업 관리자만 권한 통과 | PASS |
| 기업 간 격리(A↔B) | B-*: B의 3역할이 A 레코드 10종 단건 모두 404. 없는 ID와 다른 기업 ID의 404 본문 동일. B 목록·검색·고객 필터·중복 후보 0건. A 레코드 수정·보관·이관·하위 생성·연결, A 소유자 지정, A 사용자 조회·수정·비활성·역할 변경, A 품목 수정 모두 4xx이며 A 쪽 version·값 불변. 같은 등록번호는 기업마다 독립. A 4역할 → B 고객 404. B 감사·집계에 A 데이터 0건 | PASS |
| CSRF·세션 | 토큰 없는 상태 변경 403 CSRF_FAILED. 다른 Origin 로그인 거부. 무세션 401. 로그아웃 후 같은 쿠키 401. 역할 변경 후 기존 세션 401. 사용자 비활성화 후 기존 세션 401·재로그인 401 | PASS |
| 민감 정보 가림 | [security-d3](p4-qa2/security-d3.txt): 소유자·영업 관리자는 증빙 참조를 보고, 다른 담당자는 404, 운영 관리자·연동 운영자는 403. 감사 조회 응답 전체(엔터티별 + 최근 200건)에 증빙 참조·업무 이메일·전화·비밀번호 원문이 없고 `quotation.accept` 항목의 증빙 필드는 `***`. 연동 운영자의 요청 목록·상세에 증빙 원문 없음. 컨테이너 로그 비밀값 0건 | PASS |
| 로그인 잠금 | [lockout.txt](p4-qa2/lockout.txt): 연속 19회 실패 뒤 정답 200. 연속 20회 실패 뒤 정답 429 ACCOUNT_LOCKED, 약 50초에도 429, 약 62초에 200. 같은 IP 20회까지 401, 21번째 429 RATE_LIMITED, 창 경과 후 200 | PASS |
| 세션 만료 | 실서버 유휴(1분으로 축소): 20초 간격 활동 세션 유지, 무활동 100초 세션 401. 30분 실값·절대 12시간은 pytest 고정 시계(`test_c2_idle_timeout_30_minutes`, `test_c7_absolute_timeout_12_hours_regardless_of_activity`) PASS | PASS(12시간 실서버는 미실행, 시간상) |
| CRM_ENV=prod + mock | api·worker 모두 `ErpAdapterNotAllowedError`로 종료 코드 1. 어댑터 미지정(기본 mock)과 mock 명시 둘 다. 대조 dev+mock은 정상 기동. 대소문자 오입력은 설정 검증 오류로 시작 거부 | PASS. 관찰 OBS-1(수용·후속) |

## 4. 필수 시나리오 11종 · 현재 SHA 재확인

| # | 시나리오 | 판정 | 근거(이번 실행) |
|---|---|---|---|
| 1 | 고객·담당자 CRUD | PASS | customer 흐름 10, ci live live-backend 37 |
| 2 | 중복 고객 | PASS | customer 흐름(확정 키 중복 경고·저장 불가), live-customer-rep(restrictedMatch·DUPLICATE_REQUIRES_ADMIN), B-dup-independent |
| 3 | Lead → 기회 전환 | PASS | lead 흐름 전환 단계 ✓, ci live live-lead 26 |
| 4 | 금지 전이 거부 | PASS | lead 흐름 "적격 건너뛰기 불가" ✓, 견적 발송 불가 단계 409 STAGE_NOT_ALLOWED(security.jsonl) |
| 5 | 세금·반올림 | PASS | R5: 1.25 × 1,001 × 90% → 공급가 1126, 세액 113, 합계 1239 |
| 6 | 개정·이력 | PASS | quotation-transition 33, ci live live-quotation-flow 20 |
| 7 | 권한 없는 접근 차단 | PASS | §3.3 역할별 접근 |
| 8 | 기업 간 격리 | PASS | §3.3 기업 간 격리 |
| 9 | 단계 이동·집계 일치 | PASS | dashboard r2 52(단계 건수·금액 = 목록 total = Kanban 열), kanban-move 22 |
| 10 | 연동 중복 방지 | PASS | R10: 같은 수락 재전송 200, 다른 증빙 409 ALREADY_ACCEPTED, 연동 요청 1건 유지 |
| 11 | 동시 수정·실패 응답 | PASS | R11: 같은 v1에서 후행 저장 412 VERSION_CONFLICT, 재조회는 선행 값, If-Match 없으면 428. integration 흐름 412 입력 유지 |

## 5. 결함·관찰

심각도 기준은 [test-plan](../test-plan.md) "결함과 인수"이다. **확인된 사실**과 **추정**을 구분했다.

### QA2-01 · live-lead-flow 전환 결과 단언이 화면 변경을 따라가지 못함 · Low · 테스트(Frontend)
- 재현: 백엔드 기동 → `CRM_DEV_API=… CRM_LIVE_DEV_PASSWORD=… npm run live-lead-flow`(HEAD frontend).
- 기대: 전환 결과 카드에서 고객사 링크를 눌러 고객 상세로 이동한다.
- 실제(사실): `getByRole('link', { name: /<회사명>/ })`가 2개에 일치해 strict mode 위반으로 실패했다. 이후 단계(고객·담당자 링크 이동, 부적격, 관리자 재개)는 실행되지 않았다. 화면에는 고객사 링크와 영업기회 링크(`O-2026-000006 <회사명>`)가 함께 있다.
- 원인(사실): 6bfea43(2026-12-05 11:54)에서 전환 결과의 영업기회를 링크로 바꿨다. 스크립트(2192b6e, 같은 날 11:05)는 "영업기회는 텍스트"를 전제로 한다. 기회명 기본값이 회사명과 같아 두 링크가 같은 이름 패턴에 걸린다.
- 증거: [lead.r1.log](p4-qa2/e2e/lead.r1.log), [lead-check__live-flow.md](p4-qa2/e2e/lead-check__live-flow.md). [전환 결과 화면](p4-qa2/e2e/lead-converted.png)에서 고객사·담당자·영업기회 세 링크가 보인다. API 경로는 ci live live-lead PASS.
- 담당 추정: Frontend(스크립트). CI 대상 아님(수동 흐름).
- **상태: 수정 확인(재검증 PASS)** — 835858d(develop 911ab19). 새 시드에서 10/10 PASS(§12).

### QA2-02 · live-dashboard-flow가 데이터 존재를 전제함 · Low · 테스트(Frontend)
- 재현: 새로 시드한 서버에서 다른 흐름 실행 후 `npm run live-dashboard-flow`(REP2 = 견적 없는 영업 담당자).
- 기대: 데이터가 없는 영역은 empty 상태로 인정하거나, 스크립트가 필요한 데이터를 직접 만든다.
- 실제(사실): rep2 견적 영역 `empty` → "네 영역 모두 정상" FAIL, 같은 영역 ⓘ 미표시 → "정의 본문" FAIL. 12월 예상 수주일 기회가 없어 파이프라인 `empty` → "직접 입력 12월: 네 영역 정상" FAIL(49/52). rep2 견적 1건과 12월 기회를 만든 r2는 52/52 PASS. 빈 상태 표시는 화면 명세의 정상 상태다.
- 증거: [dashboard.r1.log](p4-qa2/e2e/dashboard.r1.log), [dashboard.r2.log](p4-qa2/e2e/dashboard.r2.log), [flow-data-r2.mjs](p4-qa2/probes/flow-data-r2.mjs).
- 담당 추정: Frontend(스크립트).
- **상태: 수정 확인(재검증 PASS)** — 835858d(develop 911ab19). 업무 데이터 0건 DB에서 스크립트가 고객·기회·견적을 직접 만들고 53/53 PASS(REP2 지정, §12). 함께 들어온 "REP2 미지정 시 담당자2 자동 생성" 경로는 실패하며 별도 결함 QA2-04로 기록했다.

### QA2-04 · live-dashboard-flow의 담당자2 자동 생성 경로가 첫 로그인 비밀번호 변경 강제와 충돌 · Low · 테스트(Frontend)
- 재현: 새 시드(업무 데이터 0건) + `CRM_LIVE_REP2_EMAIL` 미지정 → `npm run live-dashboard-flow`(d5c7a5d).
- 기대: 스크립트 머리말대로 운영 관리자 API로 두 번째 영업 담당자를 만들고 그 담당자로 시드·확인을 이어 간다.
- 실제(사실): `Error: 시드 rep2 고객 실패 403 []`로 종료 코드 1, 확인 단계 0개 실행([dashboard.fix1.log](p4-qa2/e2e/dashboard.fix1.log)). DB에서 만든 사용자 `must_change_password=t`, API 로그 `POST /api/v1/accounts 403`. 같은 조건을 API로 재현하면 `403 PASSWORD_CHANGE_REQUIRED`다([recheck-prep-rep2.txt](p4-qa2/recheck-prep-rep2.txt) P-rep2-blocked).
- 원인(사실): 835858d는 87f4b66 위에서 작성됐고, 4cf1b4b(P4-C)부터 관리자가 만든 사용자는 첫 로그인 뒤 비밀번호를 바꾸기 전까지 업무 API가 막힌다. 스크립트는 만든 뒤 바로 업무 API를 부른다. 제품 동작은 P4-C 명세대로다. 오류 메시지의 `[]`는 `r.body?.errors ?? r.body?.code`가 빈 배열에서 멈춘 것이라 원인 코드가 보이지 않는다.
- 우회(확인함): 비밀번호 변경까지 마친 담당자를 `CRM_LIVE_REP2_EMAIL`로 주면 53/53 PASS.
- 담당 추정: Frontend(스크립트). CI 대상 아님(수동 흐름).
- **상태: 수정 확인(재검증 PASS)** — f0e3cc0·480558a(develop ca75753). 8a88585, 업무 데이터 0건 DB, REP2 미지정에서 53/53 PASS(§13.6).

### QA2-03 · live-admin-flow가 본인 검색어 `ci-admin`을 고정함 · Low · 테스트(Frontend)
- 재현: `CRM_LIVE_ADMIN_EMAIL`을 `ci-admin`이 들어가지 않는 관리자로 주고 `npm run live-admin-flow`.
- 기대: 본인 서랍 확인은 `CRM_LIVE_ADMIN_EMAIL`로 검색한다.
- 실제(사실): `/admin/users?q=ci-admin` 결과가 0행이라 `tr[data-row-id] [data-row-link]` 30초 대기 초과로 종료 코드 1(스크립트 140행). 이메일에 `ci-admin`이 들어간 관리자로 실행한 r2는 30단계 PASS.
- 증거: [admin.r1.log](p4-qa2/e2e/admin.r1.log), [admin.r2.log](p4-qa2/e2e/admin.r2.log).
- 담당 추정: Frontend(스크립트).

### OBS-1 · CRM_ENV=prod + CRM_ERP_ADAPTER=http에서 api는 기동, Worker만 실패 · 수용·후속 · Backend/PM
- 사실: api는 `Application startup complete`로 기동했다(45초 유지). Worker는 가드가 아닌 `RuntimeError: ERP 어댑터 'http'는 아직 구현되지 않았다`로 종료했다([prod-guard.txt](p4-qa2/prod-guard.txt)).
- 영향(추정): 이 조합으로 배포하면 api는 견적 수락을 받아 연동 요청을 PENDING으로 쌓지만 전달 Worker가 없어 진행되지 않는다. 가드 문구 "ERP 연결 전에는 운영을 시작할 수 없다"와 api 동작이 다르다. 1b4a534의 범위(prod + mock 거부)는 충족한다.
- 판정: **수용·후속**(PM 결정). MVP는 운영 배포 범위 밖이므로 현재 동작(prod+http에서 api만 기동, Worker만 실패)을 수용한다. 실제 ERP 어댑터 작업 때 api도 일관되게 거부할지 결정한다(MVP 이후 백로그 PM item 136).

### 이전 결함 재검

| 1일차 | 수정 | 이번 결과 |
|---|---|---|
| QA4-01 V6 PENDING 고정 단언 | 3c5b9d8 | PASS(quotation-transition 33, Worker 가동) |
| QA4-02 V3 더보기 단언 | 3c5b9d8 | PASS(opportunity 26) |
| QA4-03 V4 Task 건수 단언(간헐) | d33cf8a | PASS 1회(activity 27). 간헐 해소를 확정하려면 반복 실행 필요 → 잔여 위험 |
| V1 live-customer-rep L87 | b31ba84(281168b 병합) | PASS(ci.sh live 232, customer-rep 3/3) |

## 6. 미실행과 이유

| 항목 | 이유 |
|---|---|
| 비밀번호 변경 오입력 제한: 24시간 창 경계(연속 실패가 24시간 지나 초기화되는지) | 실서버로 24시간을 기다릴 수 없음. 60초 잠금·해제·성공 초기화는 §13에서 직접 확인 |
| 비밀번호 변경 화면 390px·다크 테마의 429 표시 | 1440 라이트만 실행(§13.5). 전 화면 디자인·접근성과 같은 미실행 묶음 |
| 성능 DE-2(1만/5만/20만, 25명 p95 ≤ 2초) | QA 실행 안 함. 2834c5e에 perf 보고서가 있으나 다른 담당 실행이라 근거로 쓰지 않음 |
| 감사·증빙 1년 보존·자동 삭제 없음(F-06) | 해당 시험을 찾지 못했고 실서버로 1년을 재현할 수 없음 |
| 절대 12시간 세션 실서버 | 설정 최소 단위가 1시간이라 시간 부족. pytest 고정 시계 PASS로 대체 |
| 전 화면 디자인·대비·390px·키보드 초점(FE-03 인수표) | 이번 범위 밖 |
| ci.sh 전체(백엔드 전 단계·화면 점검) | 검증 1회 원칙. 제품 코드 변경 없음. live 단계만 직접 실행 |

## 7. 잔여 위험

1. 수동 흐름 스크립트는 CI 밖이라 깨져도 알 수 없다. QA2-01~04는 모두 수정 확인했지만, QA2-04처럼 다른 기능 병합 뒤에 새로 깨질 수 있다. 병합 뒤 실서버 재실행 없이는 같은 일이 반복된다.
2. V4 Task 건수 단언은 1회 통과만 확인했다. 부하 중 간헐 실패 재발 여부는 모른다.
3. OBS-1(수용·후속): prod+http 조합에서 api만 기동해 연동 요청이 쌓일 수 있다. MVP는 운영 배포 범위 밖이라 현재 동작을 수용하고, 실제 ERP 어댑터 작업 때 api 일관 거부 여부를 결정한다(PM item 136). OBS-2(수용·후속, PM item 136): 감사 화면에서 일괄 이관 요약을 보려면 traceId로 레코드별 항목을 세야 한다.
4. (해소) 공유 고객 아래 타 담당자 소유 담당자가 생기는 동작(S4-3)은 D-11 A-1안의 의도된 동작으로 PM이 판정했다(PASS).
5. (갱신) MVP 추가 ② 병합 뒤 세션·로그인 경로는 4cf1b4b에서 pytest f04·f06·admin·rbac(2549/0)와 ci.sh live(238/0/0)로 재확인했다. §3.3의 QA 직접 보안 프로브 전체는 다시 돌리지 않았다. 비밀번호 변경 오입력 제한(429)은 8a88585에서 검수했고(§13), 로그인 잠금·IP 제한 회귀도 그때 다시 실행했다(8/8).
7. 비밀번호 변경 API에는 IP 기준 제한이 없다(문서대로, 사용자 기준만). 사용자마다 60초에 20회까지 현재 비밀번호를 추측할 수 있다. 하루에 최대 약 2만 8천 회다(1,440분 × 20회, 계산값). 세션을 탈취해야 가능하며, 한도·창 값을 정하는 것은 설계 결정이다. 결함이 아니라 위험으로 남긴다.
6. 대시보드 흐름의 기간 상수(직접 입력 2026-12-01~31, 시드 예상 수주일 2026-12-20)는 고정이다. 2027년 이후 실행에서는 "이번 달" 기본 단계의 파이프라인이 시드 기회를 기간 밖으로 둘 수 있다(추정, 미실행).

## 8. Quality Gate 권고

**CONDITIONAL PASS**(최종, 8a88585 기준 · MVP 추가 2건과 오입력 제한 포함): 범위 1~3과 필수 11종(2834c5e)이 PASS이고, MVP 추가 ①(87f4b66, §10)·②(4cf1b4b, §11)·②a 비밀번호 변경 오입력 제한(8a88585, §13)도 PASS다. 8a88585 회귀는 ci.sh live 238/0/0, 로그인 잠금·IP 제한 8/8이다. 미해결 Critical·High·Medium 제품 결함은 없다. 흐름 스크립트 결함 QA2-01~04는 모두 수정 확인(재검증 PASS, §12·§13)이다. 남은 조건은 두 가지다. ① QA 미실행 항목: 성능(DE-2), 감사 1년 보존, 전 화면 디자인·접근성(390px·다크의 429 표시 포함), 오입력 제한 24시간 창 경계. 별도 증거로 판정한다. ② 수용된 예외: 재활성화 시 소유자 재지정(MVP 이후). 관찰은 판정을 마쳤다(OBS-1·OBS-2 수용·후속 PM item 136, OBS-3 수용·변경 없음). 남은 위험으로 비밀번호 변경에 IP 기준 제한이 없는 설계(§7-7)를 적어 둔다.

## 9. RTM

[rtm-template.md#p4-qa2](../rtm-template.md#p4-qa2)에 요구사항별 통과·실패·미실행(이유)과 근거 파일을 연결했다.

## 10. MVP 추가 ① · 구성원 비활성화 시 이관(P4-B) — PASS

2026-12-13 KST · 대상 `87f4b66`(develop. 브랜치를 ff로 맞춤, 12c7630 위). Compose `qa2` 재기동(db 55727·api 18727·Worker 1, 이미지는 87f4b66로 다시 빌드). 시드는 §1과 같은 README 절차를 따랐고, 관리자 API로 사용자 12명(A 11·B 1)을 만들었다. ci.sh live는 `qa2ci-live`에서 실행했다. 기대값은 **문서 기준**([api-conventions v1.0.22 §3.3·§6.2](../../architecture/api-conventions.md), [rules v1.0.22 §3.2·§4](../../architecture/transaction-and-consistency-rules.md))으로 정했다. DB 대조는 부트스트랩 계정 SELECT만 쓰는 [dbcount.sh](p4-qa2/probes/infra/dbcount.sh)로 했다.

### 10.1 실행과 횟수

| # | 무엇 | 실행 | 결과 |
|---|---|---|---|
| M1 | 실서버 API 검수 [deactivation.mjs](p4-qa2/probes/deactivation.mjs) → [txt](p4-qa2/mvp1-deactivation.txt)·[jsonl](p4-qa2/mvp1-deactivation.jsonl) | 1 | 33확인 중 **32 PASS · 1 FAIL**. FAIL은 D3-audit-main이며 내 기대 설정 오류다(아래 10.3 OBS-2). 제품 결함이 아니다 |
| M2 | 감사 context DB 확인 [audit-context.sh](p4-qa2/probes/infra/audit-context.sh) → [결과](p4-qa2/mvp1-audit-context-db.txt) | 1 | 일괄 이관 3건 모두 `transferToUserId`·종류별 `transferred` 기록 |
| M3 | 화면 흐름 `live-admin-flow`(87f4b66) | 2 | 1회 FAIL: Node 쪽 관리자 API 로그인이 403이었다. 스크립트 머리 주석의 전제 `CRM_AUTH_ALLOWED_ORIGINS`(vite 출처)를 내가 빠뜨린 **환경 오류**다. 2회는 api를 그 값으로 다시 만든 뒤 **35단계 PASS**([결과](p4-qa2/e2e/admin-check__live-flow.mvp1b.md), [선택 화면](p4-qa2/e2e/live-admin-user-transfer-light-1440.png), [완료 화면](p4-qa2/e2e/live-admin-user-transfer-done-light-1440.png)) |
| M4 | pytest `tests/admin tests/rbac tests/f04`(test_deactivation_guard.py 24건 포함) | 1 | **2366 passed · 818 skipped · 0 failed**(321초). [로그](p4-qa2/mvp1-pytest-deactivation.txt) |
| M5 | 회귀 `CRM_CI_PROJECT=qa2ci bash scripts/ci.sh live` @87f4b66 | 1 | **통과 235 · 실패 0 · 건너뜀 0**(최소 235), [로그](p4-qa2/mvp1-ci-live.txt) |

합계 6회 실행, 최종 제품 실패 0. 기대 설정 오류 1건, 환경 오류로 인한 재실행 1회.

### 10.2 시나리오별 판정

| # | 시나리오 | 판정 | 관측(사실) |
|---|---|---|---|
| 1 | 열린 레코드 0건 비활성화 | PASS | 본문 없이 200·INACTIVE. 0건이면 `transferToUserId`(없는 ID)도 무시하고 200(문서 그대로) |
| 2 | 종류별 보유 → 409 + 6키 = DB | PASS | U1: Lead 2(NEW·CONTACTING)·고객 2·담당자 2(타 담당 고객 소속 1 포함)·기회 2·견적 1(DRAFT)·Task 1. 닫힌 것(부적격 Lead, 보관 고객과 그 아래 담당자, 비활성 담당자, 실패 기회, 완료 Task)은 세지 않는다. 409 `OPEN_RECORDS_OWNED`·`nextAction` CHOOSE_ASSIGNEE, `openRecords` 6키가 DB와 같고 `transferLimit`은 없다. 거부 후 사용자 version이 그대로라 같은 If-Match를 다시 쓸 수 있다 |
| 3 | 정상 이관 | PASS | 200(119ms), U1 INACTIVE, U1 열린 레코드 DB 0, 닫힌 레코드는 U1에 남음. T1 증가분 = 이관 전 열린 건수(견적 포함). 기회에 딸린 견적 소유자 T1로 동기화, 타 담당 고객 아래 U1 담당자만 T1로(고객 소유자는 그대로). 감사: 레코드마다 `lead.transfer`·`account.transfer`·`contact.transfer`·`opportunity.transfer`·`quotation.owner_sync`·`task.reassign`(행위자 = 관리자, `changes.owner_user_id` = [U1, T1], 같은 traceId). `membership.deactivate` 행 context에 `transferToUserId`·`transferred`(DB). 감사 응답에 U1 담당자 업무 이메일·전화 원문 없음 |
| 4 | 대상 거부 | PASS | 자기 자신·영업 역할 없음(연동 운영자, 관리자 전용) → 422 `transferToUserId` INVALID_VALUE. 비활성·다른 기업·없는 ID → 409 `INACTIVE_ASSIGNEE`(다른 기업과 없는 ID 응답 동일). 6건 거부 후 DB 소유 건수(열린·전체)·상태·version 불변 |
| 4b | 상한 경계 | PASS | 정확히 500건(Lead) → 200, 500건 모두 이동(966ms). 501건 → 409 `OPEN_RECORDS_OWNED` + `transferLimit` 500, `openRecords.leads` 501, 이동 0. 본문 없이도 같은 409 + `transferLimit` |
| 5 | 롤백 | PASS(pytest) · 실서버 근사 PASS | 실서버에서 단계 중간 실패를 만들 수 없어 pytest `test_failure_in_any_stage_rolls_back_everything`(LEAD·ACCOUNT·OPPORTUNITY·QUOTATION_SYNC·LEAF_CONTACT·LEAF_TASK·DEACTIVATE 7단계 실패 주입)로 대체해 PASS를 확인했다(M4). 실서버 근사로 U3→T2 이관과 T2 비활성화를 동시에 보냈다. 관측된 순서는 T2 비활성 200 → U3 409 `INACTIVE_ASSIGNEE`, 변경 0이다. 부분 이관이나 비활성 소유자에게 남은 레코드는 없었다(반대 순서는 관측하지 못함, pytest `test_transferee_deactivated_concurrently_does_not_strand_records` PASS) |
| 6 | 권한·기업 | PASS | 영업 담당자·영업 관리자·연동 운영자 → 403, B 관리자가 A 사용자 대상 → 404. 거부 후 DB 불변 |
| 7 | 중복·동시 | PASS | 같은 Idempotency-Key 재전송은 첫 결과 재생 200, 새 키는 409 `INVALID_STATE_TRANSITION`이고 T1 건수 변화 없음. 같은 If-Match로 동시 2건을 보내면 200 1건 + 412/409 1건이며 T1 증가분 = U2 열린 건수(이중 이관 없음) |
| 8 | 세션·로그인 | PASS | 비활성화 전 200이던 U1 세션은 비활성화 후 401, 재로그인도 401 |
| 9 | 회귀 | PASS | ci.sh live 235/0/0, pytest admin·rbac·f04 0 failed |
| 화면 | 관리자 서랍 | PASS | 열린 레코드 건수 안내("고객사 1건"), 이관 대상 목록은 영업 역할 보유자만·자기 제외, "이관하고 비활성화" 뒤 비활성 칩, 이관된 고객사 담당자 = 선택한 사용자, 비활성 필터에 표시 |

**수용된 예외**: 재활성화 때 소유자 재지정은 MVP 이후로 미룬 사항이다(PM 수용). 검수하지 않았다.

### 10.3 PM 요약과 문서의 차이(문서 기준 판정)

1. "대상은 영업 역할만, 자기 자신 불가": 문서·실제는 **자기 자신·영업 역할 없음 = 422 `INVALID_VALUE`**, 비활성·다른 기업·없는 ID = 409 `INACTIVE_ASSIGNEE`로 코드가 둘로 나뉜다.
2. "상한 500건": 문서·실제는 **견적을 뺀 합계**가 기준이고, 초과는 별도 코드가 아니라 같은 409 `OPEN_RECORDS_OWNED` + `transferLimit`이다(이관 대상이 있어도 마찬가지).
3. 견적은 "세기만 하고 기회 이관으로 함께 옮긴다". 그래서 `membership.deactivate` context의 `transferred.quotations`는 0이다. 실제 동기화는 `quotation.owner_sync` 감사로 남는다(DB 확인).
4. 열린 레코드가 0건이면 `transferToUserId`는 검증 없이 무시한다(PM 요약에는 없음).

### 10.4 결함·관찰

- 제품 결함 **0건**.
- **OBS-2 · 일괄 이관 요약이 감사 조회 API에 나오지 않음 · 관찰(Low) · 수용·후속(PM 결정: 현재 동작 수용, 백로그 PM item 136) · Backend/PM**
  - 사실: `membership.deactivate`의 `transferToUserId`·`transferred`는 DB `audit_log.context`에만 있다. `GET /audit-logs` 항목에는 context 필드가 없다(문서 §3.3의 항목 목록과 일치).
  - 감사 화면에서 "누구에게 몇 건"을 보려면 같은 traceId의 레코드별 이관 항목을 세야 한다.
  - 문서 위반이 아니다. 요약 노출이 필요한지는 PM이 판단한다.
- **QA2-03 상태 갱신(사실)**: `live-admin-flow`의 `q=ci-admin` 고정은 87f4b66에서 `CRM_LIVE_ADMIN_EMAIL` 앞부분으로 바뀌었다. 이번 실행에서 `ci-admin`이 들어가지 않은 관리자로 PASS → **수정 확인**.

## 11. MVP 추가 ② · 첫 로그인 비밀번호 변경 강제(P4-C) — PASS

2026-12-13 KST · 대상 `4cf1b4b`(develop. 브랜치를 ff로 맞춤, f4780d5 위). Compose `qa2` 재기동(db 55727·api 18727·Worker 1, 이미지는 4cf1b4b로 다시 빌드). 시드는 §1 README 절차를 따랐다. api는 `CRM_AUTH_ALLOWED_ORIGINS=["http://localhost:17727","http://127.0.0.1:18727"]`로 다시 만들었다(화면 흐름의 vite 출처 + 직접 API 호출 출처). ci.sh live는 `qa2ci-live`에서 실행했다. 기대값은 **문서 기준**([api-conventions v1.0.23 §3.3·§6.1·§8·§9](../../architecture/api-conventions.md), [data-model v1.0.22 §3.1](../../architecture/data-model.md), [rules v1.0.23 §7](../../architecture/transaction-and-consistency-rules.md))이다.

### 11.1 실행과 횟수

| # | 무엇 | 실행 | 결과 |
|---|---|---|---|
| P1 | API 1단계 [must-change.mjs phase1](p4-qa2/probes/must-change.mjs) | 2 | 1회: 첫 로그인 403 `CSRF_FAILED`로 중단. **환경 오류**다(내가 허용 출처를 vite 출처 하나로만 줘서 직접 호출 출처가 막힘, [기록](p4-qa2/mvp2-mustchange-phase1.run1-env-error.txt)). 2회: **31확인 30 PASS · 1 FAIL**([txt](p4-qa2/mvp2-mustchange-phase1.txt)·[jsonl](p4-qa2/mvp2-mustchange.jsonl)). FAIL F4-both는 내 기대 오류다(아래 OBS-3) |
| P2 | 422 보강 [must-change-extra.mjs](p4-qa2/probes/must-change-extra.mjs) | 1 | 1확인 FAIL. **내 기대 오류**다(아래 OBS-3. 서버가 "같음"을 입력한 현재 비밀번호와 비교하므로 비밀번호 추측 단서를 주지 않는다) |
| P3 | CLI 재설정 [reset-cli.sh](p4-qa2/probes/infra/reset-cli.sh) → phase2 | 1 | 재설정 출력 "세션 2개 무효화"([기록](p4-qa2/mvp2-reset-cli.txt)), **5/5 PASS**([txt](p4-qa2/mvp2-mustchange-phase2.txt)) |
| P4 | 보안 이벤트·원문 검사 [mvp2-db-logs.sh](p4-qa2/probes/infra/mvp2-db-logs.sh) | 1 | `PASSWORD_CHANGED` 3·`PASSWORD_CHANGE_FAILED`(WRONG_PASSWORD) 2·`PASSWORD_RESET` 1. 사용한 비밀번호 5종의 원문이 security_event·audit_log·api/worker/db 로그 어디에도 0건([결과](p4-qa2/mvp2-db-logs.txt)) |
| P5 | 화면 [must-change-ui.mjs](p4-qa2/probes/must-change-ui.mjs) | 1 | **15/15 PASS**([결과](p4-qa2/ui-mc/ui-mc-result.txt), [화면·네트워크](p4-qa2/ui-mc/)) |
| P6 | 화면 흐름 `live-admin-flow`(4cf1b4b) | 1 | **51단계 PASS**(생성 서랍의 "비밀번호 변경 필요" 표시 → 첫 로그인 변경 화면 → 422 두 필드 동시 표시·초점 → 변경 뒤 표시 해제, [결과](p4-qa2/e2e/admin-check__live-flow.mvp2.md)) |
| P7 | pytest `tests/f04 tests/f06 tests/admin tests/rbac`(test_must_change_password 13건 포함) | 1 | **2549 passed · 818 skipped · 0 failed**(446초), [로그](p4-qa2/mvp2-pytest.txt) |
| P8 | 회귀 `ci.sh live` @4cf1b4b | 1 | **통과 238 · 실패 0 · 건너뜀 0**(최소 238), [로그](p4-qa2/mvp2-ci-live.txt) |

합계 실행 9회. 환경 오류 1회, 기대 오류 2확인. 최종 제품 실패 0.

### 11.2 시나리오별 판정

| # | 시나리오 | 판정 | 관측(사실) |
|---|---|---|---|
| 1 | 플래그 설정 경로 | PASS | 관리자 생성 6명(4역할 포함)은 생성 응답·관리자 목록 모두 `true`. 생성 감사 `changes`에 `mustChange [null,true]`, 비밀번호 값 없음. 시드 4명(최초 관리자·개발 3명)은 `false`. CLI 재설정(sales-rep)은 기존 세션 401, 새 비밀번호 로그인 시 `true`, 업무 API 차단, 관리자 목록 `true`. 본인 변경 뒤 해제. **관리자 화면·API 재설정 경로는 없다**(문서: P1). 그래서 대상이 없다 |
| 2 | 차단 범위·우회 | PASS | 대표 API 14종(고객 조회·생성·수정, 기회, Lead 생성, 품목, 조회 목록, 보고서, 연동, 사용자 목록·역할 변경, 코드 삭제, 감사, 단계) → 모두 403 `PASSWORD_CHANGE_REQUIRED`(`nextAction` null). 권한 없는 역할에도 같은 코드라 CSRF·권한보다 앞이다. `/auth/me` 200(true). 우회 14종에서 업무 데이터 2xx 0건: 끝 슬래시 307(리다이렉트 후 차단), 대소문자·이중 슬래시·`..`·인코딩·접두사 없음 404, 쿼리 끼우기 403, HEAD·OPTIONS·메서드 바꾸기 405, CSRF 없는 POST도 403 `PASSWORD_CHANGE_REQUIRED`. 같은 사용자의 두 번째 세션도 차단 |
| 3 | 변경 성공 | PASS | 새 비밀번호 정확히 12자 → 204. 현재 세션 유지(`/auth/me` false, 업무 API 200), 같은 사용자의 다른 세션 401. 새 비밀번호 로그인 200(false), 옛 비밀번호 401. 관리자 단건 false. 플래그 없는 사용자의 자발적 변경도 204. 기록은 보안 이벤트 `PASSWORD_CHANGED`(행위자·세션·IP·traceId, 비밀번호 원문 없음) |
| 4 | 422 | PASS | 현재 틀림 → `currentPassword` INVALID_VALUE. 새 11자 → `newPassword` TOO_SHORT. 새 = 현재 → `newPassword` INVALID_VALUE. 1025자·필드 누락 → 422. CSRF 없음 403 `CSRF_FAILED`, 무세션 401. 실패 후 플래그 유지·계속 차단. 현재 틀림은 `PASSWORD_CHANGE_FAILED`로 기록 |
| 5 | 화면 | PASS | 영업 담당자·운영 관리자 각각: 로그인 직후 `/password-change`, 주소 8개(`/`·고객·관리·Kanban·대시보드·없는 고객·연동·없는 페이지) 직접 입력 → 모두 변경 화면, 뒤로가기·새로고침도 변경 화면. 변경 전 업무 API 호출 0건. 틀린 현재 비밀번호 → 오류 문구·화면 유지. 올바른 변경 → 셸 진입·새로고침 유지. 콘솔은 로그인 전 `/auth/me` 401과 의도한 422 자원 오류만 |
| 6 | 역할 4종 | PASS | 영업 담당자·영업 관리자·연동 운영자·운영 관리자 모두 2번과 같은 결과 |
| 7 | 기업 간 | PASS | B 관리자가 만든 사용자는 B에서만 `true`. A 목록·플래그에 영향 없음, B 관리자가 A 사용자 조회 시 404 |
| 8 | 회귀 | PASS | ci.sh live 238/0/0, pytest 2549/0 |
| — | 오입력 제한(429) | PASS(8a88585) | §13에서 검수 |

### 11.3 PM 요약과 문서의 차이(문서 기준 판정)

1. **"감사 기록"**: 문서·실제 모두 비밀번호 변경 기록은 감사(audit_log)가 아니라 **보안 이벤트 `PASSWORD_CHANGED`·`PASSWORD_CHANGE_FAILED`**(security_event)다. 감사 조회 화면에는 나오지 않는다. 감사에 남는 것은 사용자 생성의 `mustChange`다.
2. **허용 목록**: 문서는 `GET /auth/me`·`POST /auth/password`·`POST /auth/logout` 셋뿐이다(인증 밖 `/health`, 세션을 만드는 `/auth/login`은 원래 해당 없음).
3. **422 "한 번에 모든 필드 오류"**: 스키마 검증(길이·필수)이 먼저 끝나면 업무 검증(현재 불일치·같음)은 그 응답에 없다. 또 "같음"은 저장된 비밀번호가 아니라 **입력한 현재 비밀번호와 비교**한다(OBS-3).
4. **관리자 재설정 경로**: 문서상 관리자용 재설정 API는 없다(P1). 플래그를 켜는 경로는 생성과 CLI 둘뿐이다.

### 11.4 결함·관찰

- 제품 결함 **0건**.
- **OBS-3 · 비밀번호 변경 422가 두 단계로 나뉨 · 관찰(Low) · 수용(PM 결정: 현재 동작 수용, 변경 없음) · Backend/Domain**
  - 사실: 현재 틀림 + 새 비밀번호 5자는 `newPassword` TOO_SHORT 하나만 돌려준다. 고친 뒤 다시 보내야 `currentPassword` 오류가 나온다.
  - 판단: 문서의 "한 번에"를 업무 오류 묶음으로 읽으면 맞다. 화면에서 길이를 미리 막는지는 확인하지 않았다. 사용자 영향은 다시 보내는 한 번으로 작다(추정). 현재가 틀릴 때 새 비밀번호를 저장된 값과 비교하지 않는 것은 안전한 쪽이다.

## 12. 흐름 스크립트 수정 재확인(QA2-01·02 + 이관 라벨) — PASS, 새 결함 1건(QA2-04)

2026-12-13 KST · 대상 `d5c7a5d`(origin/develop, `911ab19` fix/qa2-flow-scripts 포함, fast-forward) · 실서버 Compose `qa2`(API 18727, 매 실행 전 `down -v` 후 시드) · 화면은 HEAD `frontend` 사본에서 실행(추적 파일 덮어쓰기 방지). 실행 기록 [runs.log](p4-qa2/e2e/runs.log).

### 12.1 수정 diff 판단(911ab19 = 835858d + de48df1) — 단언 약화 없음

| 스크립트 | 바뀐 것 | 판단 |
|---|---|---|
| live-lead-flow | "영업기회는 텍스트" 단언 → 영업기회 **링크**의 `O-연도-번호`를 단언하고, 그 링크를 눌러 `/opportunities/<id>` 상세와 제목(회사명)을 기다린다. 고객사 링크는 이름이 회사명으로 **시작**하는 링크로 좁혔다 | **강화**. 기존 단언(번호 형식·고객 상세 이동·담당자 링크)은 그대로이고 영업기회 상세 이동 확인이 새로 붙었다. 선택자를 좁힌 것은 strict mode 다중 일치 해소용이며 다른 링크를 허용하지 않는다 |
| live-dashboard-flow | 시작 시 두 영업 담당자가 각자 고객·영업기회(예상 수주일 2026-12-20, 200만/300만)·견적을 API로 만든다. 직접 입력 기간을 상수로 묶었다. `CRM_LIVE_REP2_EMAIL`을 선택으로 바꾸고 없으면 관리자 API로 만든다 | **유지**. 기존 `check()` 단언은 하나도 빠지거나 바뀌지 않았다(diff는 추가와 기간 상수 치환뿐). 시드는 단언 대상이 빈 상태가 아니게 할 뿐 기대값을 바꾸지 않는다. 확인 수는 52 → 53(시드 확인 1 추가). 단, 자동 생성 경로는 P4-C와 충돌(QA2-04) |
| live-admin-flow | 이관 선택지 라벨에서 이름을 `split(' · ')[0]` → 마지막 ` · ` 앞까지로 자른다 | **정확도 개선**. 이름에 ` · `가 들어간 사용자(`영업 관리자(개발용 · sales-manager)`)를 고르면 예전 방식은 이름을 잘라 담당자 일치 단언이 틀린 값과 비교된다. 단언 자체(이관된 고객 담당자 = 고른 사람)는 그대로 |

### 12.2 실행 결과(모든 실행을 적는다)

| # | 흐름 · 조건 | 결과 | 증거 |
|---|---|---|---|
| R1 | lead · 새 시드 | **환경 오류**(실패 2: 로그인 403). 스크립트가 고정 포트 5173을 쓰는데 허용 출처에 5173을 넣지 않았다. 제품·스크립트 판정에서 뺀다 | [lead.fix1-env-error.log](p4-qa2/e2e/lead.fix1-env-error.log) |
| R2 | lead · 허용 출처 수정, `down -v` 후 새 시드(업무 데이터 0건) | **PASS 10/10**. 전환 결과 영업기회 링크 → 상세, 고객사·담당자 링크, 부적격, 관리자 재개 포함(QA2-01로 미실행이던 UI 단계 첫 실행) | [lead.fix2.log](p4-qa2/e2e/lead.fix2.log), [결과](p4-qa2/e2e/lead-check__live-flow.fix2.md), [영업기회 상세](p4-qa2/e2e/lead-opportunity-from-conversion.png) |
| R3 | dashboard · 새 시드(업무 데이터 0건), REP2 미지정 | **FAIL**(확인 0, 시드 단계 중단) → QA2-04 | [dashboard.fix1.log](p4-qa2/e2e/dashboard.fix1.log) |
| R4 | 보조 API · 새 시드에 담당자2 생성 → 첫 로그인 → 변경 전 차단 → 비밀번호 변경 → 재로그인 | 6확인 6 PASS(변경 전 `POST /accounts` 403 PASSWORD_CHANGE_REQUIRED로 R3 원인 재현) | [prep-rep2.mjs](p4-qa2/probes/prep-rep2.mjs), [recheck-prep-rep2.txt](p4-qa2/recheck-prep-rep2.txt) |
| R5 | dashboard · R4 DB(업무 데이터 0건), REP2 지정 | **PASS 53/53**. 시드 후 rep1 1건 200만·rep2 1건 300만·관리자 2건 500만, 견적 1/1/2, 빈 기간 empty, 직접 입력 12월 | [dashboard.fix2-rep2.log](p4-qa2/e2e/dashboard.fix2-rep2.log), [결과](p4-qa2/e2e/dashboard-check__live-flow.fix2-rep2.md) |
| R6 | admin · R5 DB | PASS 51단계. 단 이관 대상 이름에 ` · `가 없어 라벨 수정은 행사되지 않았다 | [admin.fix1.log](p4-qa2/e2e/admin.fix1.log), [결과](p4-qa2/e2e/admin-check__live-flow.fix1.md) |
| R7 | admin · `down -v` 후 새 시드 | **PASS 51단계**. 이관 대상 `영업 관리자(개발용 · sales-manager)` = 이관된 고객 담당자(라벨 수정 행사) | [admin.fix2.log](p4-qa2/e2e/admin.fix2.log), [결과](p4-qa2/e2e/admin-check__live-flow.fix2.md) |
| R8 | `ci.sh live` 전체(qa2ci, d5c7a5d) | **238 통과 · 0 실패 · 0 건너뜀**, 종료 코드 0 | [recheck-ci-live.txt](p4-qa2/recheck-ci-live.txt) |

합계: 흐름·보조 실행 7회(환경 오류 1, 실패 1 = QA2-04, 통과 5) + ci.sh live 1회(통과). 종료 시 `qa2` `down -v`, `qa2ci`는 ci.sh가 정리했다.

### 12.3 판정

- QA2-01: **수정 확인(재검증 PASS)**.
- QA2-02: **수정 확인(재검증 PASS)** — 데이터 0건 DB에서 스크립트가 필요한 데이터를 스스로 만든다(R5).
- 이관 라벨(de48df1): **수정 확인**(R7).
- QA2-04(신규, Low, 테스트): REP2 미지정 자동 생성 경로 실패(R3). 우회 R5. → ca75753 수정, §13.6에서 수정 확인.

## 13. MVP 추가 ②a · 비밀번호 변경 오입력 제한(429) + QA2-04 재확인 — PASS

2026-12-13 KST · 대상 `8a88585`(origin/develop, `ca75753` QA2-04 수정·`e9dca98` 오입력 제한 BE 포함, fast-forward) · 실서버 Compose `qa2`(API 18727·DB 55727, 시작 전 사용 중 포트 확인: 다른 작업 `dashp` 컨테이너, 5173 사용 중. qa2·qa2ci 포트와 겹침 없음) · 마이그레이션 0022 · 기업 A·B 시드. 기본 설정값(한도 20·잠금 60초·로그인 IP 60초 20회) 그대로.

### 13.1 기대 동작(문서 기준)

[api-conventions v1.0.24](../../architecture/api-conventions.md) §6(429 표)·§9(`POST /auth/password` 오입력 제한), OpenAPI `POST /auth/password` 429.

| 항목 | 기대 |
|---|---|
| 대상·기준 | `POST /auth/password`의 **현재 비밀번호 틀림만** 센다. **사용자 기준**이고 로그인 잠금과는 다른 키(HMAC 이름공간)를 쓴다. IP 기준은 없다. 스키마 오류와 "새 비밀번호 = 현재"는 세지 않는다 |
| 횟수·시간 | 로그인과 같은 설정값: 24시간 창에서 연속 20회 → 1분 잠금. 20번째까지 422, **21번째부터 429** |
| 응답 | 429 `ACCOUNT_LOCKED` + `Retry-After`(남은 초) + `nextAction` `RETRY_LATER`. `detail`은 비밀번호 변경용 문구 |
| 잠금 중 | 올바른 현재 비밀번호도 429. 다른 세션은 폐기하지 않는다 |
| 성공 | 카운터 초기화 |
| 검사 순서 | 인증(변경 강제 허용 경로) → CSRF → 제한 확인 → 스키마 → 현재 비밀번호 |
| 보안 이벤트 | 틀림 `PASSWORD_CHANGE_FAILED`/`WRONG_PASSWORD`, 한도 도달 `ACCOUNT_LOCKED`/`TOO_MANY_FAILURES`(`detail.scope=PASSWORD_CHANGE`), 잠금 중 거부 `PASSWORD_CHANGE_FAILED`/`ACCOUNT_LOCKED` |
| 화면 | 변경 화면에 전용 잠금 문구(로그인 잠금 문구 아님), 남은 시간, 비밀번호 칸 비움 |

### 13.2 실행 기록(모든 실행)

| # | 실행 | 결과 | 증거 |
|---|---|---|---|
| T-1 | 실서버 API [pw-throttle.mjs](p4-qa2/probes/pw-throttle.mjs) | 32확인 중 **31 PASS · 1 FAIL**. FAIL T5-login-lock은 **내 하네스 오류**다. 로그인 IP 창 계산을 잘못해 21번째 로그인이 IP 제한 429 `RATE_LIMITED`에 걸렸다(계정 잠금 확인 전). 제품 결함이 아니다. 같은 항목을 T-2로 다시 확인했다 | [txt](p4-qa2/pw-throttle.run1.txt)·[jsonl](p4-qa2/pw-throttle.run1.jsonl) |
| T-2 | 로그인 잠금 ↔ 변경 상호 간섭 [pw-throttle-login.mjs](p4-qa2/probes/pw-throttle-login.mjs)(10 + 61초 + 10) | **5/5 PASS** | [txt](p4-qa2/pw-throttle-login.txt)·[jsonl](p4-qa2/pw-throttle-login.jsonl) |
| T-3 | 로그인 잠금·IP 제한 회귀 [lockout.mjs](p4-qa2/probes/lockout.mjs)(기존 probe 그대로) | **8/8 PASS** | [txt](p4-qa2/lockout-8a88585.txt)·[jsonl](p4-qa2/lockout-8a88585.jsonl) |
| T-4 | 기록 확인(보안 이벤트·원문 검색·api 로그) | 기대와 일치 | [pw-throttle-records.txt](p4-qa2/pw-throttle-records.txt) |
| T-5 | 화면 [pw-throttle-ui.mjs](p4-qa2/probes/pw-throttle-ui.mjs)(HEAD frontend 사본, 1440 라이트) | **9/9 PASS** | [txt](p4-qa2/ui-thr/pw-throttle-ui.txt)·[json](p4-qa2/ui-thr/pw-throttle-ui-result.json)·[429 화면](p4-qa2/ui-thr/pw-throttle-ui-429-1440.png)·[해제 뒤](p4-qa2/ui-thr/pw-throttle-ui-after-unlock-1440.png) |
| T-6 | QA2-04: `down -v` 후 새 시드(업무 데이터 0건), REP2 미지정 live-dashboard-flow | **53/53 PASS** | [dashboard.qa204.log](p4-qa2/e2e/dashboard.qa204.log)·[결과](p4-qa2/e2e/dashboard-check__live-flow.qa204.md)·[runs.log](p4-qa2/e2e/runs.log) |
| T-7 | `ci.sh live` 전체(qa2ci, 8a88585) | **238 통과 · 0 실패 · 0 건너뜀**, 종료 코드 0 | [ci-live-8a88585.txt](p4-qa2/ci-live-8a88585.txt) |

합계: 실행 7회, 확인 54건(API 32·5·8, 화면 9. 흐름 53과 ci.sh live 238은 별도), 실패 1건(T-1 하네스 오류, T-2로 대체 확인). 제품 결함은 0건이다. 종료 시 `qa2` `down -v`, `qa2ci`는 ci.sh가 정리했고 남은 컨테이너·볼륨이 없음을 확인했다.

### 13.3 시나리오별 결과(사실)

| 시나리오 | 결과 | 근거(확인 ID) |
|---|---|---|
| 1. 경계값 | **PASS**. 1~19회(N-1) 422 `currentPassword INVALID_VALUE`. 사이에 넣은 스키마 오류(새 5자)와 "올바른 현재 + 새=현재" 422는 세지 않았다. 20번째(N) 422, 21번째(N+1)·22번째 429 `ACCOUNT_LOCKED`. `Retry-After: 60`, `nextAction RETRY_LATER`, `detail` "현재 비밀번호를 여러 번 잘못 입력해 잠시 변경할 수 없습니다. 잠시 후 다시 시도해 주세요." | T1-1..19, T1-schema, T1-same, T1-20, T1-21, T1-22 |
| 2. 잠금 중 차단·해제 | **PASS**. 올바른 현재 비밀번호 429, 스키마 오류 본문도 429(제한 확인이 스키마보다 앞), CSRF 없는 요청은 403 `CSRF_FAILED`(CSRF가 제한보다 앞). 기존 세션 2개 유지(/auth/me 200). 약 50초에 429(`Retry-After` 10), 약 62초에 204. 해제·성공 뒤 첫 틀림은 422 | T2-correct, T2-order, T2-csrf-first, T2-no-revoke, T2-50s, T2-62s, T2-post |
| 3. 성공 시 초기화 | **PASS**. q가 19회 틀림 → 성공 204 → 다시 1~20회 모두 422 → 21번째 429. 초기화되지 않았다면 성공 뒤 두 번째 틀림에서 429가 나왔어야 한다 | T3-19, T3-success, T3-reset, T3-relock |
| 4. 범위 분리 | **PASS**. p가 잠긴 동안 같은 기업·같은 IP의 q는 틀림 422, 변경 204. 기업 B 사용자 r 변경 204. q의 시도 뒤에도 p는 계속 429. 같은 IP에서 비밀번호 변경 요청 60여 회에 `RATE_LIMITED` 0건(IP 기준 없음, 문서대로) | T4-* |
| 5. 로그인과 상호 간섭 | **PASS**. 변경 잠금 중에도 로그인 200. 로그인 20회 실패로 계정이 잠긴 동안(올바른 로그인 429 `ACCOUNT_LOCKED`) 기존 세션의 변경은 204이고 틀림은 422다. 로그인 회귀: 19회 뒤 200, 20회 잠금 429, 50초 429, 62초 200, IP 21번째 429 `RATE_LIMITED` | T5-login-during, TL-*, L-* |
| 6. 기록 | **PASS**. p: `WRONG_PASSWORD` 20건 뒤 같은 시각에 `ACCOUNT_LOCKED`/`TOO_MANY_FAILURES` `{"scope":"PASSWORD_CHANGE"}` 1건. 잠금 중 거부 `PASSWORD_CHANGE_FAILED`/`ACCOUNT_LOCKED` 9건(= 받은 429 수). 만료 뒤 첫 시도에 `ACCOUNT_UNLOCKED`/`LOCK_EXPIRED`(scope) → `PASSWORD_CHANGED`. 스키마 오류·새=현재는 이벤트가 없다. 변경 범위 잠금 이벤트의 `email_hmac`·`email_masked`는 비어 있다(로그인 키와 분리). `login_throttle` 키 23행에 이메일 원문 0. 비밀번호 원문(관리자·개발·시험 값 3종 접두사)은 security_event·audit_log·api/worker 로그 모두 0건 | T-4 |
| 7. 화면 | **PASS**. 화면에서 20회 틀림은 "맞지 않습니다", 21번째(올바른 값)에서 서버 429 → 전용 문구 배너 1개(로그인·전역 문구 겹침 없음, 요청 참조 traceId), "59초 후 다시 시도할 수 있습니다." → 3초 뒤 56초로 감소, 세 칸 비움, 변경 화면 유지. 약 62초 뒤 변경 성공 → 화면 이탈. 콘솔은 브라우저 리소스 줄(401 1·422 20·429 1)뿐이고 앱 오류·경고 0 | V0~V8 |
| 8. 우회 시도 | **PASS**. 같은 사용자의 다른 기존 세션 429, 잠금 중 새로 로그인한 세션 429, `X-Forwarded-For`·`X-Real-IP`·`Forwarded` 조작 429(키가 사용자 id라 IP·세션과 무관) | T8-* |

### 13.4 판단

- 오입력 제한은 문서(v1.0.24)의 한도·순서·응답·초기화·기록과 모두 일치한다. **PASS**, 제품 결함 0.
- (사실) 잠금 판정은 "20번째 실패가 잠금을 걸고 21번째부터 429"다. 문서의 "20번째까지 422, 그다음 429"와 같다.
- (관찰, 결함 아님) 비밀번호 변경에는 IP 기준 제한이 없어 사용자마다 분당 20회 추측이 가능하다(§7-7). 문서가 정한 설계다.

### 13.5 미실행

- 24시간 창 경계(연속이 끊기는 시점): 실서버로 24시간을 기다릴 수 없다. pytest `tests/f04/test_password_change_throttle.py`가 있으나 이번에 따로 돌리지 않았다(ci.sh live 범위 밖).
- 화면 390px·다크 테마의 429 표시: 1440 라이트만 실행했다.

### 13.6 QA2-04 재확인(ca75753)

- diff 판단(f0e3cc0·480558a): 자동 생성한 담당자2가 첫 로그인 뒤 실행마다 무작위 값으로 비밀번호를 바꾸고(출력 안 함), `/auth/me`의 `mustChangePassword=false`가 아니면 중단한다. 고정 대기 3곳(600ms·1500ms·800ms)은 조건 대기(경고 문구·422 응답·권한 없음 문구)와 `networkidle`로 바뀌었다. 422 본문은 `page.on('response')` 대신 `waitForResponse`로 받는다. 기존 `check()` 단언은 하나도 빠지거나 느슨해지지 않았다. 조건 대기가 끝내 실패해도 false를 돌려줄 뿐이고, 판정은 뒤의 같은 `check`가 한다. **단언 약화 없음**.
- 실행(T-6): 업무 데이터 0건 DB, `CRM_LIVE_REP2_EMAIL` 미지정 → **53/53 PASS**. DB에 스크립트가 만든 `dashboard-rep2-…` 사용자가 `must_change_password=f`로 남아 있다(자동 생성 경로를 실제로 탔음).
- 판정: **수정 확인(재검증 PASS)**.
