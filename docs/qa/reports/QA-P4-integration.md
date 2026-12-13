# PHASE 4 통합 QA · 2차(인수)

2026-12-13 KST · 브랜치 `qa/p4-integration-qa2` · 독립 검수(제품·시험 코드 무변경). 1일차 원문은 [QA-P4-integration-day1.md](QA-P4-integration-day1.md).

**권고: CONDITIONAL PASS.** 이 문서의 PASS는 이번 작업에서 직접 실행한 결과만 근거로 한다. 범위 1~3(SUMMARY 권한, 역할 4종 E2E, 보안)에서 제품 결함은 0건이다. 결함 3건은 모두 수동 실서버 흐름 스크립트의 결함(Low)이며 제품 동작에는 영향이 없다. 조건은 다음과 같다. ① MVP 추가 2건 중 구성원 비활성화 이관(①)은 87f4b66에서 검수해 PASS다(§10). 첫 로그인 비밀번호 변경 강제(②)는 develop에 병합되지 않아 미검수다. ② 성능(DE-2), 감사 1년 보존, 전 화면 디자인·접근성은 이번 검수에서 실행하지 않았다. ③ prod+http 기동 관찰 1건(OBS-1)은 수용·후속(PM 결정: MVP는 운영 배포 범위 밖, 실제 ERP 어댑터 작업 때 결정 — PM item 136).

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
| lead(담당자·관리자) | **FAIL** 7/8 | — | QA2-01. 전환 결과 단계에서 중단되어 이후 고객 링크 이동·부적격·관리자 재개 UI는 미실행(API는 ci live live-lead 26건 PASS) |
| opportunity(담당자·관리자) — **V3 재검** | PASS 26 | | 영업 담당자 ⋯ 메뉴: 견적 작성 있음, 이관·재개 없음. 관리자 재개·이관 |
| kanban-move / row-move(담당자) | PASS 22 / 19 | | |
| activity(담당자) — **V4 재검** | PASS 27 | | 탭·패널 건수 1→2 조건 대기 단언 통과(1회 실행. 간헐성 해소의 통계적 확인은 아님) |
| catalog(관리자·담당자) | PASS 20 | | |
| quotation(담당자·관리자) | PASS 37 | | 화면 행 공급가·세액 = 서버 계산 |
| quotation-transition(담당자·관리자·운영 관리자) — **V6 재검** | PASS 33 | | Worker 가동 중 견적 PENDING → 기회 WON + 같은 requestId, ACTION_REQUIRED 허용 상태 |
| integration(4역할 + 연동 운영자) | PASS 42 | | 412 후 입력 유지·재저장, 영업 담당자 requestId 403 |
| dashboard(4역할) | **FAIL** 49/52 | PASS 52/52 | QA2-02. rep2에 견적·12월 기회를 만든 뒤 통과 |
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

### QA2-02 · live-dashboard-flow가 데이터 존재를 전제함 · Low · 테스트(Frontend)
- 재현: 새로 시드한 서버에서 다른 흐름 실행 후 `npm run live-dashboard-flow`(REP2 = 견적 없는 영업 담당자).
- 기대: 데이터가 없는 영역은 empty 상태로 인정하거나, 스크립트가 필요한 데이터를 직접 만든다.
- 실제(사실): rep2 견적 영역 `empty` → "네 영역 모두 정상" FAIL, 같은 영역 ⓘ 미표시 → "정의 본문" FAIL. 12월 예상 수주일 기회가 없어 파이프라인 `empty` → "직접 입력 12월: 네 영역 정상" FAIL(49/52). rep2 견적 1건과 12월 기회를 만든 r2는 52/52 PASS. 빈 상태 표시는 화면 명세의 정상 상태다.
- 증거: [dashboard.r1.log](p4-qa2/e2e/dashboard.r1.log), [dashboard.r2.log](p4-qa2/e2e/dashboard.r2.log), [flow-data-r2.mjs](p4-qa2/probes/flow-data-r2.mjs).
- 담당 추정: Frontend(스크립트).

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
| MVP 추가 ②: 첫 로그인 비밀번호 변경 강제(task/P4-must-change-password, P4-C-FE) | 87f4b66 기준 develop 미병합 → **병합 대기**. MVP 추가 ①(구성원 비활성화 이관)은 87f4b66에서 검수 완료(§10) |
| 성능 DE-2(1만/5만/20만, 25명 p95 ≤ 2초) | QA 실행 안 함. 2834c5e에 perf 보고서가 있으나 다른 담당 실행이라 근거로 쓰지 않음 |
| 감사·증빙 1년 보존·자동 삭제 없음(F-06) | 해당 시험을 찾지 못했고 실서버로 1년을 재현할 수 없음 |
| 절대 12시간 세션 실서버 | 설정 최소 단위가 1시간이라 시간 부족. pytest 고정 시계 PASS로 대체 |
| 전 화면 디자인·대비·390px·키보드 초점(FE-03 인수표) | 이번 범위 밖 |
| lead 흐름 QA2-01 이후 UI 단계(부적격·관리자 재개) | 스크립트 중단. 같은 규칙은 ci live live-lead에서 API로 PASS |
| ci.sh 전체(백엔드 전 단계·화면 점검) | 검증 1회 원칙. 제품 코드 변경 없음. live 단계만 직접 실행 |

## 7. 잔여 위험

1. 수동 흐름 스크립트 3종은 CI 밖이라 깨져도 알 수 없다(QA2-01~03). 수정 전까지 같은 실패가 반복된다.
2. V4 Task 건수 단언은 1회 통과만 확인했다. 부하 중 간헐 실패 재발 여부는 모른다.
3. OBS-1(수용·후속): prod+http 조합에서 api만 기동해 연동 요청이 쌓일 수 있다. MVP는 운영 배포 범위 밖이라 현재 동작을 수용하고, 실제 ERP 어댑터 작업 때 api 일관 거부 여부를 결정한다(PM item 136).
4. (해소) 공유 고객 아래 타 담당자 소유 담당자가 생기는 동작(S4-3)은 D-11 A-1안의 의도된 동작으로 PM이 판정했다(PASS).
5. MVP 추가 ②(첫 로그인 비밀번호 변경 강제) 병합 뒤 권한·세션 경로가 바뀌므로 §3.1·§3.3 일부(사용자 비활성화·세션 무효화·로그인)는 재실행이 필요하다.

## 8. Quality Gate 권고

**CONDITIONAL PASS**: 범위 1~3과 필수 11종은 현재 develop(2834c5e, 제품 코드 = 5f4706d)에서 PASS다. 미해결 Critical·High는 없다. 조건은 ① MVP 추가 ② 병합 후 해당 기능과 §3.3 세션·사용자 경로 재검수(MVP 추가 ①은 §10 PASS), ② QA2-01~03 스크립트 수정(P3), ③ OBS-1은 수용·후속(PM item 136, 실제 ERP 어댑터 작업 때 결정), ④ 성능·보존·디자인 인수는 별도 증거로 판정이다.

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
- **OBS-2 · 일괄 이관 요약이 감사 조회 API에 나오지 않음 · 관찰(Low, 결정 선택) · Backend/PM**
  - 사실: `membership.deactivate`의 `transferToUserId`·`transferred`는 DB `audit_log.context`에만 있다. `GET /audit-logs` 항목에는 context 필드가 없다(문서 §3.3의 항목 목록과 일치).
  - 감사 화면에서 "누구에게 몇 건"을 보려면 같은 traceId의 레코드별 이관 항목을 세야 한다.
  - 문서 위반이 아니다. 요약 노출이 필요한지는 PM이 판단한다.
- **QA2-03 상태 갱신(사실)**: `live-admin-flow`의 `q=ci-admin` 고정은 87f4b66에서 `CRM_LIVE_ADMIN_EMAIL` 앞부분으로 바뀌었다. 이번 실행에서 `ci-admin`이 들어가지 않은 관리자로 PASS → **수정 확인**.
