# ADR-013: RBAC × 데이터 범위 × 접근 수준

- 상태: **Accepted · 2026-11-30 (오너 결정 반영)** · 제안 2026-11-29 · 오너 결정 D-11 (v0.3 개정: 접근 수준 FULL/SUMMARY, 활동 조회 근거 한정, TEAM P1, 이관 행위, 역할표 DE 기준)
- v1.0.37 · 2026-12-28 · P7 문서 묶음 — 이관 대상 자격, 연결 이름의 범위 확인(아래 "v1.0.37 변경"). 근거: owner-decisions §8 C-7·C-8, docs/project/tasks/P7-security-usability.md §5·§6.
- v1.0.33 · 2026-12-27 · P6 문서 묶음 — 역할 권한 수정·복사로 새 역할, 역할 테이블 런타임 쓰기 범위 변경(아래 "v1.0.33 변경"). 근거: 오너 결정 2026-12-25, docs/project/tasks/P6-roles-stages.md A.
- v1.0.14 · 2026-12-09 · 문서 묶음 p3-batch-2 — 활동 조회 근거에 원본 Lead 활동(조회자가 보는 영업기회의 `source_lead_id`) 추가, 견적 철회 주체 = 견적 소유자. 근거: V4-BE(계약 de45e33), V6-BE.
- v1.0.8 · 2026-12-02 · PHASE 2 검수 판단 일괄 반영(DOC-P2) — `role_permission.access_level`, scope CHECK, 역할 테이블 런타임 쓰기 범위, 소유자 지정 응답, live-contract. 근거: F-05.

## 맥락
- [사실] master-prompt §5-G RBAC·데이터 접근 범위, §8 권한 없는 접근 차단.
- `[DE G1, 인수 기준 G, v0.2 검토 A-1]`: 역할 4종과 행 범위·허용 업무, 공유 고객은 코드·표시명·활성·업무 연락처만, 타 담당 거래·활동·증빙 거부, 운영 관리자는 영업 권한이 따로 있을 때만 견적 본문·증빙 조회. A-1(조회 COMPANY·편집 OWN)에 조건부 동의.
- Backend V-06(활동 전사 공개 위험), V-07(노출 필드), V-25(TEAM 미사용), V-26(이관·소유자 FK).

## 결정
- 권한 = `resource.action`, `role_permission(role, permission, scope)`. 범위 OWN / COMPANY (TEAM은 P1, 컬럼만 예약).
- 리소스별 **단일 스코프 함수**가 행 조건과 **접근 수준(FULL / SUMMARY / NONE)**을 돌려준다. 목록·상세·검색·집계·중복 후보·연동 조회가 모두 이 함수를 거친다.
- 다른 담당자의 활성 고객·연락처: SUMMARY(코드·표시명·활성 / 이름·업무 이메일·업무 전화) — 찾기·연결 가능, 편집 불가. 보관 고객은 소유자·관리 권한자만.
- 견적은 기회 소유자를 따른다(동기 훅). 활동은 자기 소유 + **OWN 범위 기회·Lead에 연결된 것**만. SUMMARY로 보이는 고객은 근거가 아니다.
  - (v1.0.14, V4-BE) 활동 근거에 **조회자가 OWN(영업 관리자는 COMPANY) 범위로 보는 영업기회의 `source_lead_id`에 연결된 활동**을 더한다(기회 타임라인이 원본 Lead 활동을 포함하므로). 공유 고객(SUMMARY) 경유 노출은 없고, 기회 이관 시 새 소유자를 따른다. 목록·상세·`relatedCounts` 활동 건수가 같은 스코프 함수를 쓴다.
  - (v1.0.14, V6-BE) 견적 철회(`withdraw`)는 **견적 소유자**가 한다 — 권한 `quotation.withdraw` + 행 범위(영업 담당자 OWN, 영업 관리자 COMPANY). 견적 소유자 = 기회 소유자(이관 시 새 소유자). 고객 거절(`decline`)은 `quotation.accept`.
- 기본 역할(시드 기본값 — v1.0.33부터 운영 관리자를 뺀 역할은 수정 가능): 운영 관리자(설정·계정·고객 관리·감사 요약, 영업 거래·증빙은 영업 역할 별도 부여 시만), 영업 관리자(COMPANY, 승인·반려·이관·재개·증빙), 영업 담당자(영업 레코드 OWN, 고객·연락처 SUMMARY COMPANY, 본인 열린 Task 기한 변경), 연동 운영자(연동 요청·매핑, 증빙·메모 불가).
- 소유자 변경은 `transfer` 행위(영업 관리자). 소유자 FK는 `company_membership` 복합 FK.
- 응답: 없음·범위 밖은 같은 404, 권한 없음 403, 자기 결정 금지 등 규칙은 409.
- 테스트: 2개 기업 × 역할별 사용자로 모든 엔드포인트 교차 호출 + 응답 본문 필드 검사(SUMMARY에 다른 필드가 섞이지 않는지).

## 대안
- DE 원안(명시 공유된 고객만): 노출은 최소지만 공유 설정 기능이 필요하고 고객을 못 찾아 중복 등록 위험. 오너 결정표에 병기.
- 상위 레코드 완전 상속: 쿼리 복잡, 전사 공개 위험(V-06).
- 레코드 공유 규칙·조직 계층: MVP 과함.

## 결과
- (+) 한 곳에서 범위·노출 필드를 강제, 공유 설정 기능 불필요.
- (−) 고객·연락처 응답이 두 형태(+약 1단위). 스코프 함수의 접근 수준 계산 테스트 필요.

## v1.0.8 변경 (F-05 검수 판단, DOC-P2)
- `role_permission`에 **`access_level`(`FULL|SUMMARY`)** 추가 — 권한표의 "COMPANY 요약"(S)을 데이터로 둔다. `/auth/me` permissions 항목에 `accessLevel`(api-conventions §3.2·§9).
- `role_permission.scope` CHECK는 **`OWN`·`COMPANY`만**. TEAM은 P1에서 마이그레이션으로 추가.
- 런타임 역할은 `role`·`role_permission`에 쓰기 없음(MVP 역할 정의 고정, 시드) — **v1.0.33에서 바뀜**(아래). **`membership_role` 쓰기는 `crm_app`에 유지**(역할 배정).
- `company_membership`에 `UNIQUE(company_id, id)`(`membership_role` 복합 FK 대상).
- 다른 기업 사용자·없는 사용자를 소유자로 지정해도 **409 `INACTIVE_ASSIGNEE`** — 비활성 사용자와 같은 응답으로 존재를 드러내지 않는다(위 "없음·범위 밖은 같은 404"와 같은 원칙).
- 교차 테스트(F-05 스위트)와 함께 **실제 백엔드 대조 테스트(live-contract)가 F-05부터 CI 필수 단계**이고 PHASE 3 수직 단위 병합 조건이다(api-conventions §1).

## v1.0.33 변경 (P6, 오너 결정 2026-12-25)
- **수정 범위**: 운영 관리자(`ADMIN`) 역할은 이름·권한·상태 모두 고정. 나머지 역할은 권한을 바꿀 수 있고, 새 역할은 기존 역할 복사로만 만든다. 역할은 지우지 않고 끈다(시스템 역할 4종은 끌 수 없다).
- **권한 상승 방지**: `admin.*`·`audit.read`는 다른 역할에 줄 수 없다. 요청자가 배정받은 역할은 스스로 바꿀 수 없다.
- **노출 범위 유지**: `account.read`·`contact.read`는 고정(D-11 공개 범위). 행위 범위는 같은 리소스 조회의 FULL 범위 이하. 응답에 다른 레코드 정보가 실리는 조회(`task.read`·`activity.read`·`quotation.read`·`quotation.evidence.read`)는 그 레코드의 조회 권한에 묶는다. 규칙 전체는 api-conventions §3.3.
- **DB 권한**: `crm_app`에 `role` INSERT·UPDATE, `role_permission` INSERT·UPDATE·DELETE를 준다(data-model §3.1). v1.0.8의 "역할 정의에 쓰기 없음"을 대체한다. `crm_worker`는 계속 쓰지 못한다.
- **반영 시점**: 권한은 요청마다 DB에서 읽으므로 바뀐 권한은 다음 요청부터 적용된다. 역할 권한 수정은 세션을 끊지 않는다(역할 *배정* 변경은 지금처럼 끊는다).
- 버린 안과 자세한 근거는 docs/project/tasks/P6-roles-stages.md A-1~A-11.

## v1.0.37 변경 (P7, 오너 결정 2026-12-27 C-7·C-8)
- **이관 대상 자격**: Lead·영업기회의 단건 이관과 재개에서 새 담당자는 활성 구성원이고, 활성 역할로 그 리소스의 조회 권한(`lead.read` 또는 `opportunity.read`)을 **FULL**로 가져야 한다(범위는 묻지 않는다). "단건 이관은 역할을 보지 않는다"는 기존 결정을 대체한다. 비활성화와 함께 하는 일괄 이관은 지금처럼 두 권한을 모두 요구한다. 판정 원천은 `authorization.owner_read_permissions` 한 곳이다. 응답 코드는 api-conventions §3.3.
- **연결 이름의 범위 확인**: Task·활동·홈 응답에 실리는 Lead·영업기회의 이름과 번호는 요청자의 조회 범위로 확인하고, 읽을 수 없으면 비운다(`restricted: true`). Task·활동 자체의 노출 규칙과 고객·연락처 참조는 그대로다. 멱등 재응답도 재응답 시점의 범위로 다시 확인한다(api-conventions §5·§8).
- **조회 권한을 잃은 담당자**: 역할 변경을 막지 않고 응답에 사람별 건수만 경고한다(거래명 없음).
- 버린 안과 근거는 docs/project/tasks/P7-security-usability.md §5·§6.
