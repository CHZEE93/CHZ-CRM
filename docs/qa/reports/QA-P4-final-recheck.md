# PHASE 4 독립 최종 재검수

2026-12-13 KST · `qa/p4-final-codex` · **필수 기능 PASS 11/11, 종합 CONDITIONAL PASS**. 실행 범위에서 제품 결함 0건. 출시 여부는 별도 인수 판단에 맡긴다.

## 1. 실행 전 고정한 기준

로컬 develop, origin/develop, 원격 develop이 모두 `8a8858564499142e7ab2786af34f2056903d960a`였다. 이 커밋에서 바로 분기했다. 8a88585 포함 검사와 검수 종료 시 원격 재조회도 일치했다. 1일차 브랜치는 병합하지 않았다.

먼저 [QA2 §3·4·8·10~12](QA-P4-integration.md)를 읽고 d5c7a5d의 조건부 통과와 다음 대조 기준을 정했다.

- 필수 11종의 기존 판정은 모두 PASS. SUMMARY 필드·행위, 기업 경계, 반올림, 수락 중복과 동시 저장의 응답값을 비교한다.
- MVP 이관과 첫 로그인 변경은 PASS, 변경 제한은 미검수. QA2-01~03은 닫혔고 QA2-04는 두 번째 담당자를 자동 생성하면 첫 업무 요청에서 막혔다. 당시 담당자를 지정한 경로만 53/53이었다.
- CI live 기준은 238/0/0. QA4-04는 QA2 §3.2에서 설명한 V1 두 담당자 시험 누락·행위 목록 수정(b31ba84)으로 대조했다. 대시보드 QA2-04와 구별했다.
- 성능·보존·화면 전수 검증, 수용된 예외와 관찰은 §5에서 별도로 판정한다.

## 2. 환경과 증거

Windows + WSL Ubuntu, Docker Compose `p4fc36667` 전용 db-data, DB 55966, API 18966, Worker 1개, Mock ERP. 최초 관리자 A/B와 개발 시드 3역할, 추가 가상 사용자만 사용했다. CI는 `CRM_CI_PROJECT=p4fc36667ci`, DB 55967, live 전용 프로젝트 `p4fc36667ci-live` DB 55968·API 18968에서 `bash scripts/ci.sh live`를 실행했다. Node 24.12.0, HEAD의 frontend 임시 사본에서 npm ci 후 Playwright Chromium과 Vite 17966을 사용했다. 종료 후 전용 컨테이너·네트워크·볼륨·이미지와 임시 사본을 정리했다.

| 실행 단위 | 최종 결과와 증거 |
|---|---|
| [CI live 발췌](p4-final/live.txt) | 13파일 238 통과, 실패·건너뜀 0, exit 0, 92초. live-customer-rep 3/3, live-admin 31/31, live-quotation-flow 20/20 포함 |
| [브라우저 기록](p4-final/browser.txt) | dashboard 53, lead 10, admin 51, kanban-move 22, 합계 136단계 통과. 대시보드 관찰 3줄은 단계에서 제외 |
| [API 요청·응답 발췌](p4-final/api.txt) | UTC, 가상 역할, 메서드, /api/v1 이하 경로, If-Match, 상태, 응답 일부, traceId 순서. QA2 probes 임시 사본으로 새 데이터에서 summary-scope 35/35, security-d3 10/10, required-recheck 6/6. 이외 별도 CRUD·기업 경계·개정·단계 이동 직접 대조 |
| [pytest 기록](p4-final/pytest.txt) | Python 3.14.10, pytest 9.2.0. test 컨테이너에서 f04 20건과 admin 12건 모두 통과. 두 실행에 동일한 Starlette TestClient 사용 중단 예정 경고 각 1건 |

## 3. [master-prompt §8](../../project/master-prompt.md) 실서버 재실행

아래 행은 모두 PASS다. 번호는 QA2 §4와 같고, 괄호 속 이름은 API 발췌의 구간이다.

| # | QA2 기대·비교 대상 | 이번 관찰 |
|---|---|---|
| 1 | 고객·담당자 CRUD | 둘 다 생성 201, GET·PATCH 200. 사유와 함께 담당자 비활성화 200 INACTIVE, 고객 보관 200 ARCHIVED (crud) |
| 2 | 중복 차단 | 동일 등록번호 재등록 409 DUPLICATE_ACCOUNT. live-customer-rep에서 타인 보관 고객 restrictedMatch와 409 DUPLICATE_REQUIRES_ADMIN도 일치 |
| 3 | Lead 전환 및 QA2-01 | live-lead 26/26, 전환 200 CONVERTED. [전환 화면](p4-final/lead.png)에서 기회·고객 링크로 상세 이동, 담당자 링크 확인. 부적격·재개 통과 |
| 4 | 금지 전이 409 | 초안 발송 409 INVALID_STATE_TRANSITION (iso-r2). QA2의 단계 오류 STAGE_NOT_ALLOWED와 거부 사유가 다르다. 신규 Lead 적격 건너뛰기도 불가 |
| 5 | KRW 행별 HALF_UP | 수량 1.25 × 단가 1,001, 할인 10%, 세율 10% → 200 공급가 1,126·세액 113·합계 1,239 일치 (required-recheck) |
| 6 | 개정·이력 보존 | 제출·반려·개정 각각 200. 재조회 시 1번 DRAFT → PENDING_APPROVAL → REJECTED 유지, 2번 DRAFT (more). CI에서 구 개정 NOT_LATEST_REVISION 확인 |
| 7 | 권한·SUMMARY | 다른 담당자 고객 응답 5필드, ETag 없음. 수정 404·이관 403, 원본 버전 유지. 자기 담당자 생성·공유 담당자 연결 각각 201로 D-11 판정 일치. 관리자 FULL (summary-scope) |
| 8 | 기업 경계 | B 관리자가 A 고객·담당자·사용자 조회, 고객 PATCH 모두 404. 임의 미존재 ID도 404. B 고객 목록 0건, A 재조회 v1·전화 불변 (iso-r2) |
| 9 | 단계 이동·집계 | 123,456원 기회 이동 200. 자격 확인 3건 3,623,456원 → 2건 3,500,000원, 제안 3건 45,000,000원 → 4건 45,123,456원. 협상 1건 2천만원 유지. 전후 각 단계 목록 total 일치 (move) |
| 10 | 수락 중복 방지 | 최초 200, 동일 입력 새 멱등 키로 200 및 v5 유지, 다른 증빙 409 ALREADY_ACCEPTED. 전후 요청 ID 동일 1건. 감사 증빙 가림도 일치 (approved·required-recheck) |
| 11 | 동시 수정 실패 처리 | 같은 v1에서 선행 200, 후행 412 VERSION_CONFLICT, 재조회 선행 값 유지, 조건 누락 428. Kanban에서도 충돌 안내 후 서버 단계와 화면 일치 (required-recheck·브라우저 기록) |

## 4. 변경 제한 및 독립성

[API 계약 §6·9](../../architecture/api-conventions.md) v1.0.24와 [기존 회귀 시험](../../../backend/tests/f04/test_password_change_throttle.py)을 대조했다. 두 디렉터리 `tests/f04`, `tests/admin`에서 각각 `test_password_change_throttle.py`와 `test_must_change_password.py`를 함께 pytest -v로 실행했다. 제한 17+2건, 변경 강제 3+10건이다. 시간 경계는 테스트 전용 계정과 고정 시계 fixture의 앱 요청으로 확인했다. 실서버에서 오입력을 반복하거나 실시간 60초를 측정하지 않았다.

| 확인 | 관찰 |
|---|---|
| 24시간 창 내 연속 실패 | 1~19번째 422, DB 19. 19회 뒤 정상 변경 204 및 초기화. 별도 사례 20번째도 422이며 잠금 생성. 21번째 429 ACCOUNT_LOCKED, nextAction RETRY_LATER, Retry-After 60 |
| 복구 | 잠금 중 맞는 현재 값도 429. +59초 Retry-After 1, +60초 정상 변경 204·실패 수 0. 만료 직후 틀리면 422·1회부터 재계수 |
| 변경 → 로그인 | 변경 잠금 429에도 로그인 실패 수 0, 로그인 성공 200 |
| 로그인 → 변경 | 로그인 실패 20회 401 후 잠금 429, 변경 실패 수 0. 기존 세션 변경 오류 422 후 정상 204, 로그인 잠금 유지 |
| 부가 검증 | 스키마 오류·동일 값 제외, 보안 이벤트, 동시 요청, 변경 강제 세션 및 사용자 간 독립성 통과 |

## 5. QA2 조건과 잔여 범위

- 429 병합 대기는 §4로 해소했다. **QA2-04 수정 확인**. 업무 데이터 없는 새 DB에서 REP2 환경 변수 없이 자동 생성하여 53/53 통과. [대시보드](p4-final/dashboard.png)와 [Kanban](p4-final/kanban.png)에서 두 담당자 각 1건 200만·300만원, 관리자 2건 500만원으로 QA2 지정 경로와 일치했다.
- QA2-02 빈 데이터 전제와 QA2-03 관리자 검색 회귀 없음. ci-admin이 없는 관리자로 [이관 후 비활성화](p4-final/transfer.png) 및 선택한 QA2 rep2와 소유자 일치 확인. 신규 사용자 3명의 업무 조회 403 PASSWORD_CHANGE_REQUIRED 후 변경 204 (prep). 화면 422 오류·초점·변경 뒤 표시 해제도 일치했다.
- **별도 증거 필요**. DE-2 성능, 감사 1년 보존, 전 화면 디자인·접근성은 이번에 실행하지 않았다. 재활성화 시 소유자 재지정은 MVP 이후 수용 예외다. OBS-1·2는 PM item 136 후속, OBS-3은 변경 없이 수용한 판정을 유지한다. 전체 ci.sh, QA2 전 보안 행렬·세션 장시간 만료·prod 가드, REP2 지정 경로와 429 브라우저 표시는 재실행하지 않았다.
- 재시도 내역. Lead 최초 실행은 5173 점유로 시작 실패해 임시 사본 포트만 변경했다. 첫 기업 대조와 후속 증빙 검사는 로그인 IP 한도 429로 무효 처리하고 창 경과 후 재실행했다. 초안에서 제출·승인을 누락해 증빙 검사 5/10 실패 및 수락 재전송 검사 중단이 있었다. 제출·승인 후 발송 시각보다 늦게 수락해 재검했다. 담당자 비활성화 사유 누락 422 REASON_REQUIRED는 새 데이터에 사유를 넣어 재확인했다. 모두 검수 환경·절차 문제로 최종 통과 수에 중복 산입하지 않았다.
