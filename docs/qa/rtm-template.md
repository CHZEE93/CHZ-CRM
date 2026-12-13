# 요구사항 추적표

버전 1.0 · 2026-12-01 · 화면 명세 v1.1 반영

[`functional-requirements.md`](../requirements/functional-requirements.md) 및 같은 폴더의 [`business-scenarios.md`](../requirements/business-scenarios.md) (2026-11-29). 승인 근거는 PM 통합 계획 v1 §4 및 2026-11-30 오너 결정 회신이다. 화면 인수 기준은 [CRM 레이아웃 원칙](../ux/crm-layout-principles.md), [화면 명세 v1.1](../ux/screen-spec-draft.md), [핵심 사용자 흐름](../ux/user-flows.md)을 따른다. 제품 실행 증거는 미확인이다.

요구사항별 연결은 검증 설계를 뜻한다. 한 사례가 요구사항의 일부만 다루면 세부 조건별로 행을 분리하고, 미결 조건은 승인 전까지 NOT VERIFIED로 유지한다. S는 DE 업무 원문 ID, Q는 QA 보강 ID다. 기대값은 [업무 인수 시나리오](test-scenarios.md)에서 확인한다.

| DE 기능 ID | DE 업무 사례 | QA 보강 | 승인 버전·세부 조건 | 환경·SHA·실행일 | 판정 | 증거·결함·재검증 |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | S03, S11, S13 | Q01 | v1.0 | — | NOT VERIFIED | — |
| A2 | S02, S11 | — | v1.0 | — | NOT VERIFIED | — |
| A3 | S02, S11, S13 | — | v1.0 | — | NOT VERIFIED | — |
| A4 | S11 | Q01 | v1.0 | — | NOT VERIFIED | — |
| B1 | S01 | Q02 | v1.0 | — | NOT VERIFIED | — |
| B2 | S01, S03, S14 | — | v1.0 | — | NOT VERIFIED | — |
| B3 | S01, S04 | Q02 | v1.0 | — | NOT VERIFIED | — |
| B4 | S04, S12, S14 | Q02 | v1.0 | — | NOT VERIFIED | — |
| B5 | S10 | Q02 | v1.0 | — | NOT VERIFIED | — |
| C1 | S01 | Q01 | v1.0 | — | NOT VERIFIED | — |
| C2 | S01, S05, S14 | — | v1.0 | — | NOT VERIFIED | — |
| D1 | S01, S07 | — | v1.0 | — | NOT VERIFIED | — |
| D2 | S01, S07, S08, S15 | — | v1.0 | — | NOT VERIFIED | — |
| D3 | S07, S08, S15 | — | v1.0 | — | NOT VERIFIED | — |
| D4 | S06, S16 | Q03 | v1.0 | — | NOT VERIFIED | — |
| D5 | S06, S16 | Q03 | v1.0 | — | NOT VERIFIED | — |
| D6 | S01, S08, S09, S12, S15, S16 | — | v1.0 | — | NOT VERIFIED | — |
| E1 | S06 | — | v1.0 | — | NOT VERIFIED | — |
| E2 | S06, S09, S16 | — | v1.0 | — | NOT VERIFIED | — |
| F1 | S10, S17 | — | v1.0 | — | NOT VERIFIED | — |
| F2 | S04, S17 | Q04 | v1.0 | — | NOT VERIFIED | — |
| F3 | —, S17 | Q04 | v1.0 | — | NOT VERIFIED | — |
| G1 | S07, S10, S11, S13, S17 | Q05 | v1.0 | — | NOT VERIFIED | — |
| G2 | S04, S07, S09 | Q05 | v1.0 | — | NOT VERIFIED | — |
| G3 | S03, S08, S11, S12, S14 | — | v1.0 | — | NOT VERIFIED | — |
| G4 | — | Q05 | v1.0 | — | NOT VERIFIED | — |

## 화면 명세 v1.1 인수 추적

[계획의 화면 폭별 인수 및 FE-01 이관 기준](test-plan.md)과 [업무 흐름 실행 변형](test-scenarios.md#화면-명세-v11--업무-흐름-실행-변형)을 적용한다. 아래 판정은 제품 실행 기준이며, 과거 목업 결과와 이관 분류는 검증 계획에 기록한다.

| 화면 기준 | 연결 사례·작업 | 판정 증거 | 제품 판정 |
|---|---|---|---|
| §11 폭별 배치와 문서형 견적 | D01·D02 / FE-03d 레코드 상세 틀·서랍, FE-03e 폼·모달 | 양 테마 1280/1281·1099/1100·719/720px, 390px의 내비·본문·스크롤 폭 및 관련 패널 위치. 1100px 미만에서 본문 아래 배치 및 품목 입력 0개·안내, 1100px에서 편집·저장·재조회 기록 | NOT VERIFIED |
| §§1·5·8·12 목록 복귀·서랍 초점 | N01 이관 / D06 제품 회귀 / FE-03d 레코드 상세 틀·서랍, FE-03e 폼·모달 | 브레드크럼으로 온 보기·필터·정렬·스크롤·행 초점 복원. 서랍 닫기 및 확인 창·사유 모달 취소 후 초점 기록. Kanban 서버 거부 후 카드 위치·건수·금액·재조회 일치 | NOT VERIFIED |
| §§7.2·9.2 승인함 | D2·G1·G2 / S01·S07·Q05 | 목록 행 → 견적 헤더 승인·반려, 사유·자기 제출본·권한 차단, 이력 및 복귀 후 처리 행 제거 | NOT VERIFIED |
| §9.3 ERP 연동 요청 | D6·E2·G1·G2 / S09·S16·S17 | 상태 프리셋 → 행 → 서랍의 배너·시도 이력·매핑. 운영자만 정정·재시도, 같은 요청 및 키·스냅샷·금액 보존, 접근 제한 | NOT VERIFIED |
| §5와 흐름 2 단계 진행 바 | B3·B4·B5·F1 / S10·S17·Q02 | 상세의 다음 단계 확인 창에서 취소·확정·거부 및 이전 단계 사유 검증. 전이 요청과 단계·이력·목록·집계 대조 | NOT VERIFIED |

## 승인 결정별 인수 기준

| 결정 | 검증 위치 | 승인 기준 |
|---|---|---|
| D-9·D-9a | S06·S16·Q03 | 수량 999,999.9999 / 단가 999,999,999.9999까지 허용하고 각각 1,000,000.0000 / 1,000,000,000.0000에서 거부한다. 두 최대값은 독립 fixture로 확인한다. 통화 반올림 후 행 및 문서 공급가·세액·세포함액의 상한은 각각 999,999,999,999 통화 단위다. KRW 1,000,000,000,000, USD 999,999,999,999.01, 개별 행은 유효하지만 문서 합계가 초과하는 경우를 거부한다. 200행 저장·201행 거부를 비교한다. 할인율은 0~100%, 율 소수 2자리, 수량·단가 소수 4자리다. 기업 기본 부가세 10%는 행에서 읽기 전용이며 면세·혼합세는 확장 범위다. |
| A-4·D-12 | S04·S01 | Lost 사유 충족 시 유효 DRAFT 자동 철회와 Lost를 함께 기록. 유효 Sent 견적은 한 다이얼로그에서 철회·Lost 사유를 각각 확인하고 원자적으로 반영. Won은 수락으로만 전이 |
| B-2·B-3 | S09·S15 | 증빙은 참조 문자열, 수락 시 ERP 요청 동시 저장. 최초 실패 후 자동 재시도 최대 3회(총 4시도), 소진 시 ACTION_REQUIRED·운영자 수동 재개 |
| D-10·D-11·B-4 | S10·S11·S13·F-05 | 기업 전환 UI 제외. 동일 기업 활성 공유 고객은 요약 조회·연결, 편집은 각 레코드 소유자. Contact 자체 소유권, TEAM은 P1 |
| B-5 | F-08 | 견적 번호만 결번 없음 |
| DE-1 | F-04·F-06 | 유휴 30분·절대 12시간, 계정 연속 실패 20회 시 1분 잠금, 감사 이력·증빙 참조 최소 1년 보관·자동 삭제 없음 |
| DE-2 | F-03·S17 | 기업당 고객 1만·기회 5만·활동 20만, 동시 25명, 대표 목록·집계 각각 p95 ≤ 2초 |
| UI | Q05·FE-01~04 | 라이트·다크 각 5개 상태, 본문 4.5:1 필수. Primary 색 유지 예외와 업무 전이 되돌리기 제외 승인 |

검증 변형은 독립 fixture로 실행한다. DE-1은 고정 시계로 유휴 29분 59초 요청과 30분 도달 요청을 별도 세션에서 비교하고, 감사·증빙 참조가 1년 보존기간 안에 조기 삭제되지 않는지 확인한다. 1년 경과 후에도 자동 삭제되지 않아야 한다. Q05는 라이트와 다크 각각 로딩·빈 목록·검색 결과 없음·오류·성공 5종을 재현하고 상태 식별자·접근성 트리·대비·스크린샷을 남긴다. 그리드 행·Kanban 카드 클릭으로 상세를 열고, 브레드크럼으로 목록에 복귀하면 필터·정렬·스크롤·행 또는 카드 초점을 복원한다. 좁은 화면은 조회·활동·Task, 1100px 이상은 견적 행 편집·관리까지 확인한다. 화면 구성 설정은 MVP 제외다.

F-04 계정 잠금·IP 제한 및 세션 경계, F-06 보존, F-07 페이지 크기, Q05 색 글자·예외 검증은 test-scenarios.md의 최종 결정 검증 변형에 연결한다. 모두 NOT VERIFIED다.

<a id="p4-day1"></a>
## PHASE 4 통합 QA 1일차 · 실행 결과

2026-12-13 KST · `qa/p4-integration` · `9921b3e` · Compose qa772665 / Chromium. 위 설계표의 전체 승인과 아래 조건별 검증을 구분한다. [보고서](reports/QA-P4-integration-day1.md) · H = [실서버 요청·응답 행](reports/p4-day1/http.jsonl) · T = [pytest 시험명 일부](reports/p4-day1/tests.txt) · U = [클릭 시험](reports/p4-day1/ui.txt). PASS는 명시한 조건에 한한다.

| 사례 | DE | 실행 조건과 판정 | 근거 / 남은 조건 |
|---|---|---|---|
| S01 | B1–3 C1–2 D1–2 D6 | PASS 기존 고객 전환·기회 통화·견적·승인·수락·연동 | H33–78. NOT VERIFIED 같은 Lead에 전환 전 Task까지 묶은 변형은 별도 활동 시험으로 분리 |
| S02 | A2–3 | PASS 선행 0·구분자·보관 중복, 약한 후보 사유와 감사 | H18–25, T weak_candidates_need_a_reason |
| S03 | A1 B2 G3 | PASS 기존 연결, 타 고객 담당자 거부, 재생, 중간 실패 롤백 | H37, T contact_must_belong, same_input_returns, failure_at_opportunity_step |
| S04 | B3–4 F2 G2 | PASS 실패·재개·이력 및 철회 롤백 | U 기회, T lose_failure_rolls_back. NOT VERIFIED 발송본 철회와 실패를 한 다이얼로그에서 처리한 뒤 집계 비교는 미실행 |
| S05 | C2 | PASS 기한 정각·날짜 다음 자정·취소 | T timed_due, date_only_due, cancel_needs. NOT VERIFIED 비활성 신규 배정까지 동일 시계로 묶지 않음 |
| S06 | D4–5 E1–2 | PASS KRW 반올림·스냅샷 유지·비활성 복사 제출 거부 | H47,53,56, T line_snapshot, copied_inactive_line |
| S07 | D1–3 G1–2 | PASS 자기 결재 금지·발송 후 즉시 개정·구버전 거부 | H48–60, T submitter_cannot, immediate_revision_from_sent, non_sent_and_old |
| S08 | D2–3 D6 G3 | PASS 기업 시간대 만료 및 수락·철회 경합 | T accept_until_last_valid_day, expiry_boundary, concurrent_accept_and_withdraw |
| S09 | D6 E2 G2 | PASS 응답 유실 재조회·미매핑 정정과 주문 유일성 | H60–78, T lost_response_then_lookup, U 연동 |
| S10 | B5 F1 G1 | PASS 140/20 → 40/120, 기업별 검색·상세와 OWN/COMPANY | H82–94. NOT VERIFIED 타 기업 연동 변경은 읽기 중심 경계 검수에서 제외 |
| S11 | A1–4 G1 G3 | PASS 구버전 412·재조회, 보관 편집 차단·후보 제한 | H9–14, T archive_blocks_edits, restricted_weak_candidate |
| S12 | B4 D6 G3 | PASS 요청 삽입 실패 시 롤백 | T failure_in_request_insert. NOT VERIFIED 해당 fixture는 롤백 직후 종료해 같은 거래 재시도는 미확인 |
| S13 | A1 A3 G1 | PASS 열린 기회 보관 금지·보관 후 연결 거부 | H95, T archive_blocks_edits, archived_account_cannot_be_linked |
| S14 | B2 B4 C2 G3 | PASS 전환 재생·변경 충돌, 직전 단계 재개·자정·취소 거부 | T same_input_returns, reopen_returns, date_only_due, cancel_needs. NOT VERIFIED 동일 기한 두 건 ID 정렬은 별도 비교하지 않음 |
| S15 | D2–3 D6 | PASS 만료 이력 1건 및 증빙 오류 시 무변경 | T expiry_is_recorded_once, evidence_errors, each_evidence_rule |
| S16 | D4–6 E2 | PASS 계산 한도·200/201행·매핑 재개·다른 스냅샷 충돌 | T line_count_boundary, amount_limit_boundary, conflict_on_other_hash, H66–70. NOT VERIFIED 200행 실서버 저장은 계산 시험으로 한정 |
| S17 | F1–3 G1 | PASS 수락·종료 담당자, 운영자 증빙 거부·범위 합계 | H71–94, T owner_performance_attributes. NOT VERIFIED X/Y/Z 원본 수치 대신 S10 금액 사용 |
| Q01 | A1 A4 C1 | PASS CRUD·연결 제한·열린 기회 보관 차단 | H9–24,75,95, T contact_of_another_account. SKIP 열린 기회+보관 고객은 생성 불가. UI 시험 FAIL QA4-03 |
| Q02 | B1 B3–5 | PASS 관리자 재개·단계 이력·이관 | T reopen_by_manager, U 기회. UI 시험 FAIL QA4-02. NOT VERIFIED 참조 중 단계 변경은 별도 수행하지 않음 |
| Q03 | D4–5 | PASS USD 행별 반올림·수량 0·소수 5자리·세율 상한 | T usd_line_tax_rounding, invalid_field_rejected |
| Q04 | F2–3 | PASS 기간 경계·빈 기간·Won 공급가와 최신 계보 | H72, T close_performance_period, empty_period, quotation_summary. NOT VERIFIED 같은 기간 신규 고객 1개 집계는 별도 대조하지 않음 |
| Q05 | G1–2 G4 | PASS 관리 권한 거부·감사 마스킹·오류 포커스 | H32,73,76,94, U 연동. NOT VERIFIED 전 구간 키보드 및 감사 수정은 조회 중심 검수에서 제외 |
| S01/S09 | D6 | FAIL Worker 가동 시 대기 고정 UI 시험 | QA4-01. 동일 요청의 정상 진행 PASS, Worker 정지 재실행은 보조 근거 |

**별도 재검** · 2026-12-13 · `9c78909ef94787990f14374185f2df9dd1b65906` · Worker 가동. [실행 근거](reports/p4-day1/recheck-9c78909.txt)와 [상태별 응답](reports/p4-day1/recheck-9c78909.jsonl)에서 Q02 QA4-02(V3) PASS, S01/S09 QA4-01(V6) PASS. Q01 QA4-03(V4)은 이 수정에 포함되지 않아 수정 후 판정 NOT VERIFIED.

<a id="p4-qa2"></a>
## PHASE 4 통합 QA 2차 · 요구사항별 판정

2026-12-13 KST · `qa/p4-integration-qa2` · 제품 코드 `5f4706d`(= 281168b = 2834c5e의 backend/src·frontend/src) · Compose qa2 + ci.sh live(qa2ci-live, 281168b). [보고서](reports/QA-P4-integration.md). 이 표는 이번 작업에서 직접 실행한 결과만 PASS로 적는다. 근거 약호와 파일은 다음과 같다. SS = [summary-scope](reports/p4-qa2/summary-scope.txt), UI = [summary-ui](reports/p4-qa2/ui/summary-ui.txt), SEC = [security](reports/p4-qa2/security.txt)·[d3](reports/p4-qa2/security-d3.txt), RR = [required-recheck](reports/p4-qa2/required-recheck.txt), LK = [lockout](reports/p4-qa2/lockout.txt), ID = [session-idle](reports/p4-qa2/session-idle.txt), PG = [prod-guard](reports/p4-qa2/prod-guard.txt), E2E = [흐름 로그](reports/p4-qa2/e2e/), LIVE = [ci.sh live 232](reports/p4-qa2/ci-live-281168b.txt), PY = [pytest 보안 부분](reports/p4-qa2/pytest-security.txt).

| ID | 요약 | 판정 | 근거 / 미실행 이유 |
|---|---|---|---|
| A1 | Account·Contact 관리, 기업 범위 | PASS | E2E customer 10·customer-lookups 9, LIVE live-backend, SS S1–S2, SEC B-* |
| A2 | 확정 키 중복 | PASS | E2E customer(중복 경고·저장 불가), LIVE live-customer-rep(restrictedMatch·DUPLICATE_REQUIRES_ADMIN), SEC B-dup-independent(기업 간 독립) |
| A3 | 약한 후보 신호 | PASS(조건부) | 유사 이름 신규 등록 시 422 duplicateOverrideReason REASON_REQUIRED 관측([SS 2회차](reports/p4-qa2/summary-scope.run2-harness-error.jsonl)). 도메인·전화 신호별 변형은 미실행(1일차 T weak_candidates 참고) |
| A4 | 검색·정렬·필터·고객별 이력 | PASS | E2E customer-lookups(분류 필터), SS S4-6 relatedCounts 범위, UI U5 |
| A5 | 담당자 비활성·재활성(사유) | PASS | E2E customer-lookups(비활성 사유 필수 → 관리자 재활성), SS S2-6(타 담당 비활성 404) |
| B1 | Lead 상태 흐름·부적격 사유·재개 | PASS | LIVE live-lead 26. E2E lead 접촉→적격 ✓. 부적격·관리자 재개 UI는 QA2-01 수정 후 [재확인 10/10](reports/p4-qa2/e2e/lead-check__live-flow.fix2.md)(d5c7a5d, 보고서 §12) |
| B2 | 전환 검증·재사용 | PASS | E2E lead 전환 ✓(새 고객·담당자·기회), LIVE live-lead |
| B3 | 단계 이동 | PASS | E2E opportunity 26·kanban-move 22·row-move 19 |
| B4 | Won/Lost·재개 | PASS | E2E opportunity(관리자 재개), SEC d3·RR(수락 → Won), E2E quotation-transition |
| B5 | 단일 파이프라인·단계 관리 | PASS(조회) | E2E dashboard r2·kanban. 단계 표시명 수정은 E2E admin 범위 밖 → 미실행 |
| C1 | 활동 기록·조회 범위 | PASS | E2E activity 27, SS S3-6(공유 고객 경유 비노출), S4-2 |
| C2 | Task 상태·기한 | PASS | E2E activity(Task 등록·건수 1→2·종결 대상 409), LIVE live-task 22 |
| D1 | 견적 계보·개정 | PASS | E2E quotation 37·quotation-transition 33, SEC(같은 기회에 두 번째 견적 계보 409 SECOND_QUOTATION_LINEAGE) |
| D2 | 상태 전이·승인 | PASS | SEC d3(제출→승인→발송→수락), 단계 미허용 발송 409 STAGE_NOT_ALLOWED, SEC A-approve |
| D3 | 철회·이력 보존 | PASS(LIVE) | LIVE live-quotation-flow 20. QA 직접 API 변형은 미실행 |
| D4·D5 | 통화·십진 반올림 | PASS | RR R5(1126·113·1239), E2E quotation(화면 = 서버 계산) |
| D6 | 수락·Won·ERP 요청 원자·중복 방지 | PASS | RR R10(재전송 200·다른 증빙 409·요청 1건), E2E quotation-transition·integration 42 |
| E1·E2 | 카탈로그·스냅샷·매핑 | PASS | E2E catalog 20·integration(매핑 정정 → 재개 → 성공), SEC A-mapping |
| F1 | 파이프라인 집계 | PASS | E2E dashboard r2 52(단계 건수·금액 = 목록·Kanban), SS S6-1 |
| F2·F3 | 기간 실적·견적 현황 | PASS(조건부) | E2E dashboard r2(빈 기간·월·분기·전체), QA2-02 수정 후 업무 데이터 0건 DB [재확인 53/53](reports/p4-qa2/e2e/dashboard-check__live-flow.fix2-rep2.md)(d5c7a5d, REP2 지정, 보고서 §12). 고객 현황 신규 수는 별도 대조 안 함 |
| G1 | 역할·범위·SUMMARY·격리·세션 | PASS | SS 35(S4-3 타 담당 고객 아래 자기 담당자 생성 201 = PASS, D-11 A-1안 · [owner-decisions D-11](../architecture/owner-decisions.md)·[ADR-013](../architecture/adr/ADR-013-rbac-data-scope.md)), UI 6, SEC A-*·B-*·C-*, LK 8, ID 3, PY 2549/0 |
| G2 | 감사·민감 정보 가림 | PASS | SEC D-*·d3(증빙 `***`, 연락처·비밀번호 원문 0), [로그 검사](reports/p4-qa2/log-secret-scan.txt) 0건 |
| G3 | 버전 충돌·중복 재사용 | PASS | RR R11(412·428), E2E integration(412 입력 유지), RR R10 |
| G4 | 오류 메시지·요청 참조·UI 상태 | PASS(부분) | E2E integration·dashboard(오류·빈 상태). 두 테마 5상태 전수·대비는 미실행(범위 밖) |
| DE-1 | 유휴 30분·절대 12시간·잠금 20회/1분·보존 1년 | PASS(보존 제외) | LK·ID 실서버, PY test_c2·test_c7·test_c6_*. **1년 보존 미실행**(시험 없음) |
| DE-2 | 성능 p95 ≤ 2초 | NOT VERIFIED | QA 미실행. 2834c5e perf 보고서는 다른 담당 실행이라 근거로 쓰지 않음 |
| 운영 가드 | CRM_ENV=prod + Mock ERP 거부 | PASS | PG(api·worker 종료 코드 1). OBS-1(prod+http에서 api만 기동) 수용·후속 — PM 결정: MVP는 운영 배포 범위 밖, 실제 ERP 어댑터 작업 때 api 일관 거부 여부 결정(PM item 136) |
| MVP+1 | 구성원 비활성화 시 이관 | PASS (87f4b66) | [보고서 §10](reports/QA-P4-integration.md) — [실서버 API 33확인 32 PASS·1 기대 설정 오류](reports/p4-qa2/mvp1-deactivation.txt)(409·6키 = DB, 대상 거부 422/409, 상한 500 통과·501 거부, 권한 403/404, 재전송·동시 이중 이관 없음, 세션 401), [감사 context DB](reports/p4-qa2/mvp1-audit-context-db.txt), 화면 [live-admin-flow 35](reports/p4-qa2/e2e/admin-check__live-flow.mvp1b.md), 롤백은 [pytest 7단계 실패 주입](reports/p4-qa2/mvp1-pytest-deactivation.txt)으로 대체(2366 passed/0 failed), 회귀 [ci.sh live 235/0/0](reports/p4-qa2/mvp1-ci-live.txt). 관찰 OBS-2(일괄 이관 요약은 DB context에만 있음, 수용·후속 PM item 136). 재활성화 시 소유자 지정은 수용된 예외(MVP 이후) |
| MVP+2 | 첫 로그인 비밀번호 변경 강제 | PASS (4cf1b4b) | [보고서 §11](reports/QA-P4-integration.md) — [API 1단계 31확인 30 PASS·1 기대 오류](reports/p4-qa2/mvp2-mustchange-phase1.txt)(생성·CLI 경로 true, 시드 false, 역할 4종 대표 API 14종 403 PASSWORD_CHANGE_REQUIRED, 우회 14종 2xx 0, 422 현재 틀림·11자·같음·1025자, 12자 경계 204, 다른 세션 401·현재 유지), [CLI 경로 5/5](reports/p4-qa2/mvp2-mustchange-phase2.txt), [보안 이벤트·비밀번호 원문 0](reports/p4-qa2/mvp2-db-logs.txt), 화면 [15/15](reports/p4-qa2/ui-mc/ui-mc-result.txt)·[live-admin-flow 51](reports/p4-qa2/e2e/admin-check__live-flow.mvp2.md), 회귀 [ci.sh live 238/0/0](reports/p4-qa2/mvp2-ci-live.txt)·[pytest 2549/0](reports/p4-qa2/mvp2-pytest.txt). 관찰 OBS-3(422 단계 검증, 수용·변경 없음) |
| MVP+2a | 비밀번호 변경 오입력 제한(429) | PASS (8a88585) | [보고서 §13](reports/QA-P4-integration.md) — [실서버 API 32확인 31 PASS·1 하네스 오류](reports/p4-qa2/pw-throttle.run1.txt)(경계 19·20 422 / 21·22 429 ACCOUNT_LOCKED·Retry-After 60·RETRY_LATER, 스키마 오류·새=현재 미계산, 잠금 중 올바른 값·다른 세션·새 세션·XFF 조작 429, CSRF→제한→스키마 순서, 50초 429·62초 204, 성공 시 초기화, 같은 기업·다른 기업 사용자 무영향, IP 기준 없음), [로그인 잠금 상호 간섭 5/5](reports/p4-qa2/pw-throttle-login.txt), [로그인 잠금·IP 회귀 8/8](reports/p4-qa2/lockout-8a88585.txt), [보안 이벤트·원문 0](reports/p4-qa2/pw-throttle-records.txt), 화면 [9/9](reports/p4-qa2/ui-thr/pw-throttle-ui.txt), 회귀 [ci.sh live 238/0/0](reports/p4-qa2/ci-live-8a88585.txt). 미실행: 24시간 창 경계, 390px·다크 |

결함: QA2-01(live-lead-flow), QA2-02(live-dashboard-flow), QA2-03(live-admin-flow)은 **수정 확인(재검증 PASS)**이다(QA2-01·02는 911ab19, d5c7a5d에서 재실행. QA2-03은 87f4b66). 재확인에서 새로 나온 QA2-04(live-dashboard-flow의 REP2 미지정 담당자2 자동 생성 경로가 P4-C 첫 로그인 비밀번호 변경 강제로 403)도 ca75753에서 고쳐 **수정 확인**했다(8a88585, 빈 DB·REP2 미지정 [53/53](reports/p4-qa2/e2e/dashboard-check__live-flow.qa204.md)). 모두 Low이고 테스트 스크립트 결함이다. 제품 결함은 0건이다. 관찰: OBS-1·OBS-2 수용·후속(PM item 136), OBS-3 수용(변경 없음). 재확인 회귀 [ci.sh live 238/0/0](reports/p4-qa2/recheck-ci-live.txt)(d5c7a5d). 1일차 QA4-01·02·03과 V1은 수정 후 PASS다(QA4-03은 1회 실행).
