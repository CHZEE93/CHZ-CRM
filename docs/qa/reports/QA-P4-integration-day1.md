> 이전 QA Engineer(cunner 워크스페이스, 9921b3e) 작성본을 원문 그대로 이관했다(그 워크스페이스에 미커밋 상태였음). 후속 판정은 [QA-P4-integration.md](QA-P4-integration.md). 아래 "- CI_RESULT" 자리는 원작성자가 채우지 못한 자리로, 결과는 [p4-day1/ci.txt](p4-day1/ci.txt)에 있다.

# PHASE 4 통합 QA · 1일차

2026-12-13 KST · PM 130 · `qa/p4-integration` · 검수 원본 `9921b3e836f54802e205845cce05613c8d4ef5f4`

**[필수 업무 11종](../../project/master-prompt.md#8-필수-규칙) PASS 11/11.** 연결 업무에서 데이터 경계 위반, 금액 불일치, 중복 주문을 관찰하지 않았다. **최초 브라우저 시험은 FAIL 3종**이다. 9c78909에서 V3·V6 수정 재검 PASS, V4는 최초 SHA 재실행 PASS이나 간헐 실패 원인이 남아 있다. 아래 세 건은 화면과 재조회 결과가 기대와 일치해 Frontend 시험 결함으로 분류했다. 전체 MVP 인수는 NOT VERIFIED다. [검증 계획](../test-plan.md) 중 성능·시각 인수와 일부 복합 변형을 남겼다. [RTM](../rtm-template.md#p4-day1)에서 분리했다.

## 재현 환경

- 시작 시 로컬 develop, origin/develop, 원격 refs/heads/develop을 git rev-parse와 ls-remote로 대조했다. 모두 위 SHA였다. 독립 worktree에서 브랜치를 만들었다.
- Windows + WSL Ubuntu, Docker Engine 23.0.5, Compose 2.17.3. Windows 기본 연결이 응답하지 않아 같은 로컬 엔진의 WSL 소켓에서 실행했다. 기동 전 compose config, ps -a, volume/network/image 목록과 양쪽 호스트 수신 포트를 대조했다. 기존 프로젝트와 공유하는 이름·포트가 없었다.
- Compose `qa772665`, 네트워크 `qa772665_default`, 볼륨 `qa772665_db-data`. 저장소 compose.yaml에 임시 이미지명 재정의만 적용했다. PostgreSQL 18.7 (127.0.0.1:57461), Alembic 0019 확인, Python 3.14.10, API 127.0.0.1:18461, Worker 1개, Mock ERP. 런타임 이미지 1b5667406095, 테스트 051f80655b01, DB 71351f08f4be.
- [backend README](../../../backend/README.md)의 provisioning admin → dev-users로 QA-A 관리자(A), 영업 담당(R), 영업 관리자(M), 연동 운영(O)을 만들었다. QA-B는 별도 provisioning admin(B) 후 관리자 사용자 등록으로 영업 담당(S)을 만들었다. 고정 개발 이메일 중복을 피했다. 기업 ID는 A `01a26d20-a611-711c-a49f-2a8d498ae16b`, B `01a26d20-c8bd-712a-ad45-94b4c54cca00`. 실서버 시계와 가상 데이터만 사용했다.
- Node 24.12.0, Vite 8.4.0 localhost:17461, Playwright 1.65.1 Chromium 159.0.8154.6, 1440×960. 역할마다 독립 브라우저 컨텍스트에서 UI 로그인했다. 연결 데이터 조작은 해당 세션의 APIRequestContext로 Vite 프록시를 거쳐 실행했고 같은 레코드를 브라우저에서 열었다. 추가 클릭 시험은 원본 SHA의 frontend를 임시 디렉터리에 풀어 17462·17463에서 실행했다. 제품과 저장소 시험 소스는 변경하지 않았다.
- H는 [http.jsonl](p4-day1/http.jsonl) 행 번호다. 경로는 /api/v1 기준이다. 중복 로그인, 인증 정보, 키, 일부 표시용 필드와 감사 목록 일부를 생략했다. H20은 첫 실행에서 사유를 빠뜨려 받은 422다. 사유를 입력해 H21에서 성공했다. H96–97은 메뉴 관측이다. [브라우저 요청과 DOM 관측](p4-day1/browser.jsonl), [클릭 시험 발췌](p4-day1/ui.txt), [pytest 사례별 결과](p4-day1/tests.txt)를 함께 보관한다. 시각의 Z는 UTC다.

## 필수 11종

| # | 검증 | 판정 | 관측 결과와 근거 |
|---|---|---|---|
| 1 | 고객·담당자 CRUD | PASS | H9–24,75. 이름 변경 후 Orion P4, Kim P4 재조회. 별도 고객 ARCHIVED·담당자 INACTIVE 확인. 열린 기회 보관은 H95 409. |
| 2 | 중복 고객 | PASS | H18,23–25. 보관한 001-23-45670을 0012345670으로 재등록하면 409 DUPLICATE_ACCOUNT. |
| 3 | Lead 전환 | PASS | H33,35–39. CONTACTING → QUALIFIED → CONVERTED, 기존 고객·담당자와 새 기회 ID 일치. |
| 4 | 금지 전이 | PASS | H34 NEW에서 바로 적격 처리하면 409 LEAD_STEP_SKIPPED. 같은 버전으로 정상 접촉 시작 성공. |
| 5 | 세금·반올림 | PASS | H47. 1.25 × 1,001 × 90% = 1,126.125 → 1,126원, 10% 세액 112.6 → 113원, 합계 1,239원. USD 0.05 두 행의 세액 0.01씩, 합계 0.12도 test_usd_line_tax_rounding_from_acceptance_criteria 통과. |
| 6 | 개정·이력 | PASS | H48–56. 1차 REJECTED와 금액 보존, 같은 계보 2차 DRAFT 복사 후 별도 승인 요청. H73에 반려·개정·승인 이력. |
| 7 | 역할 거부 | PASS | H32,76,94. R의 사용자 관리, O의 견적 상세·보고서 모두 403. R의 연동 단건 403은 ui.txt. |
| 8 | 기업 격리 | PASS | H9,26–28,77,85,91–93. B에서 A와 동일 등록번호 생성 가능. 다른 기업 고객·견적·기회 단건 404. B의 700은 A 검색과 집계에 없음. |
| 9 | 단계 이동·집계 | PASS | H41–43,71,82–93. 100 이동 직후 자격 확인 2건/140 → 1건/40, 제안 1건/20 → 2건/120. [보드](p4-day1/board.png)·[표](p4-day1/list.png) 일치. |
| 10 | 연동 중복 방지 | PASS | H60–70,78. 같은 수락 요청 재전송은 동일 개정, sourceRevisionId 조회 1건. test_lost_response_then_lookup_returns_same_order, test_mock_one_order_per_key_and_conflict_on_other_hash도 통과. |
| 11 | 동시 수정 | PASS | H10–14. R과 M이 v1을 읽고 R 저장 후 M의 v1 저장은 412 VERSION_CONFLICT. 새로 읽은 v2는 R의 값. 연동 정정 화면 412 입력 복구도 ui.txt에서 확인. |

## 연결된 거래

| 순서 | 실서버 식별자 | 증거 |
|---|---|---|
| R 고객 / 담당자 | `01a26d22-5965-70da-b3da-e81b7f5f56a8` / `01a26d22-5af5-7558-a90c-cfb1f2453c4d` | [고객](p4-day1/account.png) H9,15 |
| R Lead / 기회 | `01a26d23-1a4c-778f-a191-7e0ab2bd477d` / `01a26d23-1c25-77cd-aa23-1cad51f1015e` | [전환](p4-day1/lead.png) H37–38 |
| R 통화 / A 품목 | `01a26d23-b038-75f1-bd1d-79f2acdabb6a` / `01a26d23-b152-7260-acb8-a8770f3a6f26` | [기회](p4-day1/opportunity.png) H39,45 |
| R 견적 / M 승인 / R 발송·수락 | Q-2026-000001 `01a26d23-b19e-737d-89ed-6446b7eeb4be` / 개정 2 `01a26d23-b321-7470-a69e-79ddb5ce0bae` | [승인 대기](p4-day1/approval.png) → [수락](p4-day1/quote.png) H46–63 |
| O ERP | `01a26d23-b9ed-731b-aec7-4ff2c2b0ff87` / SO-MOCK-000001 | H64–70. AUTO → [미매핑](p4-day1/mapping.png), 고객·품목·BOX 정정 → MANUAL_RESUME → [성공](p4-day1/success.png). H78 동일 요청 유지. |
| M 대시보드 / A 관리 | WON 1건, 수락 공급가 1,126원, Lost 0건, 수락 계보 1개. 관리자 감사의 quotation.accept entityId가 위 개정 2와 일치 | H71–74 [집계](p4-day1/dashboard.png) · [사용자 4명](p4-day1/users.png) · [감사](p4-day1/audit.png) |

### 범위와 마스킹

- H8,30–31,79–81. R은 타 소유 고객·담당자를 SUMMARY로, M은 FULL로 조회했다. 담당자 요약에는 ID·이름·업무 이메일·업무 전화·접근 수준만 포함됐다. 이는 [담당자 응답 계약 시험](../../../backend/tests/customer/test_contacts.py)의 허용 필드다. H73 감사에서 business_email, business_phone, acceptance_evidence_ref 변경값은 모두 `***`였다. 소유자의 수락 화면에는 가상 증빙 참조가 보였다. 운영자의 견적 상세는 403이다.
- H89–94. [R OWN](p4-day1/own.png) 2건/120, [M COMPANY](p4-day1/company.png) 3건/160, S 1건/700. 같은 기간과 데이터에서 비교했다.
- H1–8 정상 로그인. 기존 test_auth_criteria의 고정 시계 fixture로 유휴 30분, 절대 12시간, 로그아웃·역할 변경, 잠금 20회/1분 및 만료 후 초기화 통과. 실계정 잠금 시도는 하지 않았다.

## 결함 대장

심각도는 [검증 계획](../test-plan.md)의 영향 기준을 시험 신뢰도에 적용했다. P2는 다음 인수 재실행 전, P3는 다음 시험 정비 시 수정을 권고한다. 아래 최초 분석은 9921b3e에서 수행했다. 수정 후 재검 결과는 별도 절에 기록했다.

### QA4-01 · FAIL · Medium / P2 · Frontend 시험

[견적 전이 시험](../../../frontend/scripts/live-quotation-transition-flow.mjs) 256·259행. Worker 가동, 고객과 품목 미매핑 상태에서 발송한 견적을 수락하고 기회로 이동한다. 기대는 수락과 성공을 유지하며 동일 요청이 대기·처리 중·조치 필요로 진행하고 화면이 해당 조회 상태를 반영하는 것이다. 실제 제품은 이를 충족했으나 시험은 두 지점 모두 대기만 허용했다. 가동 상태에서 2회 모두 같은 두 단언이 실패했다.

| 재검 UTC | 조회 | 결과 |
|---|---|---|
| 02:13:03.643 | 견적 Q-2026-000007 | ACCEPTED / PENDING |
| 02:13:34.972 | 기회 API | WON / ACTION_REQUIRED / UNMAPPED_CUSTOMER |
| 02:13:36.440 | 같은 기회 화면 GET | WON / ACTION_REQUIRED, 패널에 ERP 조치 필요 |

[관측 4·5·7행](p4-day1/browser.jsonl)의 requestId는 모두 `01a26d2c-d0ac-7487-9484-db8b38e4e7cc`다. [수락 시점](p4-day1/v6-11-accepted.png)과 [기회 패널](p4-day1/v6-12-opportunity-won.png) 대조. [시험 기록](p4-day1/ui.txt)의 paused는 소유 Worker를 정지한 별도 실행으로 32단계 PASS했다. 보조 근거로만 사용했다. Worker를 재가동해 위 결과를 확인했다. 단언을 요청 ID 연속성, 허용 전이, API와 패널 일치로 나눌 것을 권고한다.

### QA4-02 · FAIL · Low / P3 · Frontend 시험

[기회 시험](../../../frontend/scripts/live-opportunity-flow.mjs) 109행. R이 소유한 OPEN 기회 상세를 연다. 기대는 재개와 이관 미제공이다. 실제 시험은 더보기 버튼 자체가 없어야 통과한다. H96의 [직접 메뉴 확인](p4-day1/deal100-menu.png)에서 더보기 1개에 견적 작성만 있고 재개 버튼은 0개였다. H97 WON에는 둘 다 없었다. [클릭 시험](p4-day1/ui.txt)에서도 LOST 재개는 관리자만 가능했다. 메뉴를 열어 금지된 동작의 유무를 판별해야 한다.

### QA4-03 · FAIL(간헐) · Low / P3 · Frontend 시험

[활동 시험](../../../frontend/scripts/live-activity-flow.mjs) 171행. 열린 Task가 없는 고객에 첫 Task를 등록하고 제목이 표시되는 즉시 건수를 단회 판독한다. 기대는 갱신 완료 시 1건이다. 최초 단언은 실패했지만 바로 뒤 [화면](p4-day1/task-first.png)에 제목과 1건이 보였다. 관측을 추가한 동일 시험 재실행은 27단계 PASS. [관측 17–23행](p4-day1/browser.jsonl)에서 제목 표시 시 0건, 36ms 뒤 1건, 두 번째 등록 후 2건이었다. 목록과 건수 모두 갱신될 때까지 제한 시간 내 재확인하도록 권고한다. 재검의 401·409는 로그인 전 세션 확인과 종결 대상 등록 거부였다.

## 실행 범위

- 별도 Compose test 컨테이너에서 pytest -v --tb=no로 tests/f04/test_auth_criteria.py, tests/admin/test_audit_mask_registry.py, tests/{quotation,integration,reporting,customer,lead,activity,sales} 실행. **660 PASS, 1 SKIP, 실패 0**, 429.12초. SKIP은 열린 기회와 보관 고객을 동시에 요구하는 test_available_actions.py:187이다. 해당 조합이 성립하지 않는 근거는 H95다. TestClient의 httpx 사용 중단 예정 경고 1건.
- 추가 실서버 UI 시험 [실행 기록](p4-day1/ui.txt)에서 live-integration-flow는 PASS했다. 별도 거래로 412 후 입력 유지, 중복 ERP ID 거부, 품목 정정과 SO-MOCK-000002 성공, 영업 담당자의 운영 메뉴 제한을 확인했다. 나머지 3종은 위 결함 대장에 실패와 재검을 구분했다.
- CI_RESULT
- SKIP 범위는 실제 외부 ERP 주문·메일 등 MVP 밖의 연동이다. NOT VERIFIED 범위는 25명 부하와 p95, 전 화면 디자인·모바일 접근성, RTM에 표시한 미실행 조합이다. 이번 검수는 기능 연결과 데이터 무결성에 집중했다.

## 수정 후 재검 · 9c78909

2026-12-13 11:26 KST에 fetch한 원격 develop과 로컬 develop, origin/develop, FETCH_HEAD가 모두 `9c78909ef94787990f14374185f2df9dd1b65906`이었다. 최초 검수 브랜치의 기준은 유지했다. git diff로 두 시험 스크립트와 관련 결과 문서 2개만 달라졌음을 확인했다. git archive로 해당 SHA의 frontend를 분리해 npm ci 후 localhost:17464에서 실행했다. Compose 구성과 포트를 다시 확인하고 같은 QA 전용 DB·API·Worker를 재가동했다. 새 거래를 만들었으며 Worker는 두 시험 내내 가동했다.

| 원 결함 | 수정 시험 | 재검 결과 |
|---|---|---|
| QA4-02 | live-opportunity-flow | **PASS** 26개 확인, 종료 0. 영업 담당자의 더보기 안에 견적 작성 1개, 이관·재개 없음. 관리자 재개·이관 성공. |
| QA4-01 | live-quotation-transition-flow | **PASS** 33단계, 종료 0. 견적과 기회에서 동일 요청 ID를 확인했고 상태 전환 후 화면에 조치 필요가 표시됐다. |
| QA4-03 | live-activity-flow | **NOT VERIFIED** 수정 대상에 포함되지 않았다. 최초 SHA의 간헐 실패를 유지한다. |

[실행 결과 및 Worker 시각](p4-day1/recheck-9c78909.txt) · [응답 관측](p4-day1/recheck-9c78909.jsonl) · [기회 화면](p4-day1/recheck-9c78909.png). 02:29:03–04Z 견적 `01a26d3a-6282-7766-96cb-f5eb8c87a167` ACCEPTED/PENDING → 02:29:34–35Z 기회 `01a26d3a-5706-72e2-8279-478309a79e7d` WON/ACTION_REQUIRED. 네 응답의 요청은 `01a26d3b-7656-75ed-9213-1cb8971aa38d` 한 건이다. 재검 종료 후 전용 컨테이너를 정지하고 볼륨은 보존했다. 수정 SHA에서는 두 시험만 재실행했다.
