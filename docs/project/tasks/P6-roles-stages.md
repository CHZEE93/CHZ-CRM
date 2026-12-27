# P6 역할 권한 수정 · 파이프라인 단계 관리 — 설계

- 작성: 2026-12-25 · 기준 커밋 develop 50b86b3 · **설계만**(구현 착수 금지, 코드·마이그레이션·다른 문서는 바꾸지 않았다)
- 2026-12-27 · P6 문서 묶음 — A-5(조회끼리 묶는 규칙·판정 방법·복사 전제 보강), B-1(새 단계의 견적 발송 기본값을 B-8·구현과 맞춤), E(PHASE 7 backlog) 추가. 기준 구현 b7bcd38.
- 2026-12-28 · P7 문서 묶음 — A-6(조회 결과를 버리는 규칙의 예외), E(P7에서 처리한 항목 표시). 기준 구현 eba55f2.
- 근거 결정: 오너 2026-12-25(PM item 175) — 역할 화면은 "권한 수정까지", 파이프라인 단계 관리 화면 추가. Domain Expert(DE) 답변 2026-12-25(§D).
- 표기: **[사실]** 코드·문서로 확인 · **[제안]** 이 설계의 제안 · **[DE 확정]** DE 답변으로 확정.
- 오류 코드 중 "설계안"은 새 코드 초안이다. 등록부(`shared/error_codes.py`, api §6.2)는 구현 Task에서 바꾼다.
- 줄임: api = api-conventions.md, dm = data-model.md, rules = transaction-and-consistency-rules.md. 코드 경로는 `backend/src/chz_crm/` 기준.

## 0. 코드 확인 결과

### 0.1 반드시 확인할 두 가지

**권한은 요청마다 DB에서 읽는다. 세션 캐시는 없다.** [사실]
- `iam/application/authorization.py` `load_authorization`이 `membership_role`·`role`·`role_permission`을 조회한다. 조회 라우트는 `permissions.py` `request_authorization`, 명령은 `context_authorization`이 부른다. 결과는 그 요청의 `request.state`·`CommandContext`에만 남는다.
- `/auth/me`도 같은 함수를 쓴다(`rbac_provider.py`). 따라서 역할 권한을 바꾸면 **다음 요청부터** 적용된다.

**`stage_key`로 업무를 분기하는 코드는 없다. 대신 값 집합을 5개로 고정한 곳이 있다.** [사실]

| 위치 | 쓰임 | 새 키(`CUSTOM_n`)의 영향 |
|---|---|---|
| DB `ck_pipeline_stage_stage_key`(0010), `sales/infrastructure/models.py` | 5개 값 CHECK | INSERT 실패 → CHECK 확장 필요 |
| `sales/application/opportunity_dto.py` `StageKey` | 응답 형 `Literal` 5개 | 단계 목록·기회·이력·요약 응답이 만들어지지 않는다 → 문자열로 |
| `frontend/src/api/generated/types.gen.ts` | 위의 생성 타입 | 재생성 |
| DB `ck_pipeline_stage_category_matches_key` | WON·LOST 키 ↔ 범주 일치 | 그대로 맞다(그 밖의 키 = OPEN) |
| `sales/domain/opportunity_rules.py` `plan_stage_change`, `stages.py`, `stage_reference.py` | `sort_order` 동률일 때 보조 정렬 | 순서 값이 겹치지 않으면 영향 없음 |
| `sales/application/pipeline_seed.py` | 시드가 빠진 기본 키를 찾음 | 새 키는 건드리지 않는다 |
| `sales/application/dashboard.py`, `reporting`, `iam/public.py` `StageSummary`, `frontend/src/dashboard/DashboardPage.tsx` | 값 전달·`data-stage` 표시 | 영향 없음 |

업무 판단은 `category`·`allows_quote_send`·`is_active`·`sort_order`에 걸려 있다(ADR-007대로). Kanban 열도 `category = OPEN`과 `isActive`로 만든다(`frontend/src/opportunity/KanbanBoard.tsx`).

### 0.2 기준안과 달라진 점

| # | 기준안 | 코드에서 확인한 것 | 이 설계 |
|---|---|---|---|
| 1 | A-9 시드는 기존 권한을 고치지 않는다 | `rbac_admin.seed_company_roles`는 기존 역할에도 **빠진 권한 행을 다시 넣는다**. 관리자가 뺀 권한이 `provisioning` 재실행 때 되살아난다 | 시드 수정 필요. ADMIN만 예외로 빠진 행을 채운다(A-9) |
| 2 | A-2 새 역할 추가 | 역할 코드가 4종 열거형으로 고정: `RoleCode`를 쓰는 DTO·조회·필터. 사용자 화면은 모르는 역할을 **조용히 빼고**(`admin_users._roles_of`), 담당자 후보 조회는 `RoleCode(r)` 변환에서 **실패한다**(`iam/api/lookups.py`) | 역할 코드를 문자열로 바꾸는 작업을 선행(A-2) |
| 3 | A-2 새 역할 추가 | 비활성화 이관 대상 검사가 역할 코드로 분기한다(`admin_users._SALES_ROLES`). 복사한 영업 역할은 이관을 못 받는다 | 권한 기준으로 바꾼다(A-2) |
| 4 | A-5 범위 변경 허용 | 행위 대상은 **행위 권한의 범위**로만 정한다(`ResourceScope.get(…, permission)`). 조회는 OWN인데 수정이 COMPANY면 남의 레코드 전체가 응답으로 나간다 | "행위 범위 ≤ 조회 범위" 규칙 추가(A-5) |
| 5 | A-5 범위 변경 허용 | `integration.*`는 OWN이면 아무 행도 안 보이고, `catalog.*`는 범위를 보지 않는다. `report.read`의 범위도 쓰지 않고 영업기회 조회 범위를 따른다(`sales/application/dashboard.py`) | 권한마다 허용 범위를 정한다(A-5) |
| 6 | A-3 `admin.*`만 고정 | `/audit-logs`는 기업의 모든 감사 행을 돌려준다(행 범위 없음). 요구사항 G는 감사 조회를 운영 관리자에게만 준다 | `audit.read`도 ADMIN에 고정(A-3) |
| 7 | B-1·B-2 이름 변경 | 시드가 표시명이 `검증`·`수주`·`실주`인 단계를 새 이름으로 **되돌린다**(`pipeline_seed.py` `previous_label`). 관리자가 성공을 `수주`로 바꾸면 재실행 때 `성공`이 된다 | 시드의 이름 갱신 제거(B-9) |
| 8 | B-6 대시보드 과거 집계에 "(비활성)" | 단계별 집계는 **현재 열린 기회만** 센다(`dashboard.open_by_stage`). 비활성 단계는 열린 기회가 0이라 나올 것이 없다 | "(비활성)"은 단계 이력·재개 화면에만(B-6) |
| 9 | B-7 단계 행 잠금 | 단계 행만 잠그면 서로 다른 단계 둘을 동시에 끌 때 "최소 1개"가 깨진다. 지금 기회 생성·이동·재개는 단계를 잠그지 않는다 | `pipeline` 행 하나로 직렬화(B-7) |
| 10 | B-9 런타임 쓰기 권한 추가 | `pipeline`·`pipeline_stage`는 0002 기본 권한으로 두 런타임 역할이 **이미 쓸 수 있다**(회수한 적 없음) | 추가가 아니라 좁히기(B-9) |

---

## A. 역할 권한 수정

### A-1. 수정 가능한 역할
- **추천 [제안]**: ADMIN은 이름·권한·상태 모두 변경 불가. SALES_MANAGER·SALES_REP·INTEGRATION_OPERATOR와 새 역할은 권한 추가·제거·범위 변경 가능.
- **버린 안**: ADMIN도 수정 — 관리 권한을 빼면 화면으로 복구할 수 없고, 영업 권한을 넣으면 관리자가 스스로 거래·견적 증빙을 보게 된다(요구사항 G와 어긋남).
- **오류**: 409 `SYSTEM_ROLE_PROTECTED`(설계안).

### A-2. 새 역할 추가와 비활성화
- **추천**: 새 역할은 기존 역할 복사로만 시작한다 [DE 확정: 허용]. 복사는 권한만 가져오고, **사용자 배정은 따로** 한다(`PUT /admin/users/{id}/roles`) [DE 확정].
  - 복사 원본은 ADMIN을 뺀 활성 역할 [제안]. ADMIN에는 다른 역할에 줄 수 없는 권한이 섞여 있다.
  - 코드는 시스템이 만든다: `CUSTOM_<n>`. 이름은 관리자가 정하고(1~100자) 새 역할에 한해 나중에 바꿀 수 있다.
  - 삭제는 없다. 시스템 역할 4종은 비활성화 불가(409 `SYSTEM_ROLE_PROTECTED`).
  - **활성 구성원**에게 배정된 역할은 비활성화 불가: 409 `ROLE_IN_USE`(설계안) + `assignedCount`.
- **비활성 구성원만 가진 역할은 비활성화를 허용한다** [제안]. 비활성 구성원의 역할은 바꿀 수 없어서(`admin_users.assign_roles` 409) [사실], 이들까지 세면 그 역할은 영영 끌 수 없다. 안전장치로 `load_authorization`에 `role.is_active` 조건을 넣어, 그 사람이 재활성화돼도 꺼진 역할의 권한은 생기지 않게 한다.
- **역할 코드 문자열화** [제안]: `RoleCode`는 시드·ADMIN 판정용으로만 남긴다. 사용자 생성·역할 배정·목록 필터·담당자 후보·`GET /admin/roles`는 DB의 역할(코드·이름)을 쓴다. 역할 배정의 `is_system` 조건과 `roles` 최대 4개 제한도 바꾼다. 없는 코드·꺼진 역할 배정은 422 `roles`·`INVALID_CHOICE`.
- **이관 대상 검사** [제안]: 역할 코드 대신 "`lead.read`와 `opportunity.read`를 FULL로 가진 사람"으로 판정한다. 기본 4종의 결과는 지금과 같다.
- **버린 안**: ① 빈 역할에서 시작 — 조회 권한이 빠진 쓸 수 없는 역할이 만들어지기 쉽다. ② 물리 삭제 — 감사와 과거 배정이 가리킬 대상이 사라진다.

### A-3. 다른 역할에 줄 수 없는 권한
- **추천 [제안]**: 부여 가능한 권한 = **api §3.2 권한 목록 − `admin.*` − `audit.read`**. 범위 TEAM은 제외.
  - `admin.*`: 관리자를 만드는 길을 막는다.
  - `audit.read`: 전사 감사 행에 다른 담당자의 거래 변경 내용이 들어 있다(§0.2-6). **기준안에 없던 추가 제한**이다.
- **DE 조건의 해석** [제안, Architect 해석]: DE는 "복사·편집은 관리자에게 부여된 권한 범위 안에서만"이라는 조건을 붙였다. 여기서 "부여된 범위"는 위의 **부여 가능한 권한 목록**으로 읽는다.
- **버린 안**: 관리자 **본인이 가진 권한**으로 제한(엄격안) — 운영 관리자에게는 Lead·영업기회·견적 권한이 없으므로 [사실: `iam/domain/rbac.py` `_TABLE`] 영업 담당자·영업 관리자 역할을 고칠 수 없어 이번 기능의 목적이 사라진다. 업무상 의미가 큰 해석이라 오너 결정 ③으로 올린다.
- **오류**: 422 `errors[].code` `PERMISSION_NOT_ASSIGNABLE`(설계안), 필드 경로는 `permissions[n]`. 입력을 고치면 풀리므로 409가 아니라 422다(api §6.1 구분 원칙).

### A-4. 권한 상승 방지
- **추천 [제안]**:
  1. 요청한 관리자가 지금 배정받은 역할은 수정·복원·비활성화 불가: 409 `SELF_CHANGE_FORBIDDEN`(기존).
  2. 목록에 없는 권한 문자열은 422 `INVALID_CHOICE`(기존).
  3. 마지막 관리자 보호 `LAST_ADMIN_REQUIRED`(기존)는 그대로다. ADMIN 역할이 고정이라 역할 수정으로는 관리자 수가 줄지 않는다.
- **남는 한계**: 운영 관리자는 지금도 새 사용자를 만들어 영업 역할을 줄 수 있다 [사실]. 이 설계가 새로 여는 길은 아니며, 역할 변경·배정·사용자 생성이 모두 감사에 남는 것으로 관리한다.
- **버린 안**: 수정에 다른 관리자의 승인을 요구 — 관리자가 한 명인 기업은 쓸 수 없고 승인 엔진은 범위 밖이다.

### A-5. 범위와 접근 수준
- **추천**:
  1. **`account.read`·`contact.read`는 고정** [DE 확정]. 접근 수준과 범위 모두 바꿀 수 없고, 복사한 역할은 원본 값을 그대로 가진다. 영업 담당자가 다른 담당자의 고객 전체 정보를 보게 하는 것은 A-1 공개 범위(D-11) 확대라 별도 오너 승인이 필요하다. 범위도 묶는 이유: OWN을 COMPANY·FULL로 바꾸면 접근 수준 변경과 결과가 같다.
  2. 나머지 권한은 FULL만 쓴다. 요약(SUMMARY)은 위 두 권한에만 있다.
  3. 행 범위는 OWN·COMPANY. TEAM은 P1이라 거부.
  4. **행위 범위 ≤ 조회 범위** [제안]: 같은 리소스의 `.read`를 FULL로 가진 범위까지만 행위를 줄 수 있다. `lead.read`가 OWN이면 `lead.update`는 OWN만 된다. 조회가 없거나 요약뿐이면 그 리소스의 행위 권한을 줄 수 없다. 첫 마디가 리소스다(`quotation.evidence.read` → `quotation.read`, `integration.mapping.manage` → `integration.read`). `report.read`의 짝은 `opportunity.read`이고 **같은 범위로 저장**한다. 현재 기본 권한표는 이 규칙을 모두 만족한다 [사실: `_TABLE` 대조].
  5. 회사 단위로만 뜻이 있는 권한은 COMPANY만: `catalog.*`, `integration.*`.
  6. **응답에 다른 레코드 정보가 실리는 조회는 그 레코드의 조회에 묶는다** [Architect 판정, BE-A3 — 조사 근거 P6-BE-A3-leak-survey.md]. 묶는 조회를 **모두 FULL**로 가진 경우에만 줄 수 있고, 범위는 그중 좁은 쪽 이하다.
     - `task.read`·`activity.read`: `lead.read`와 `opportunity.read` 둘 다.
     - `quotation.read`: `opportunity.read`.
     - `quotation.evidence.read`: `opportunity.read`와 `quotation.read` 둘 다.
     - 행위 권한은 4번으로 같은 리소스의 `.read`에 묶이므로 연쇄로 따라온다.
  7. **`integration.read`는 묶지 않는다.** 기본표에서 연동 운영자가 `quotation.read` 없이 C를 가진다. 연동 요청의 견적 내용은 이 권한의 본래 범위이고, 편집표 `notice`로 알린다.
  8. **판정은 교체한 뒤의 전체 집합으로 한다**(고정 권한의 기존 값 포함). 편집표의 `scopeBoundBy`는 배열이다(묶이지 않은 행은 빈 배열).
- **전제** [M4]: 역할 복사는 원본 권한 행을 이 규칙으로 다시 검사하지 않는다. 묶음 규칙보다 먼저 저장된 새 역할이 없다는 전제다(BE-A2는 배포 전에 BE-A3와 함께 나간다). 이 전제가 바뀌면 기존 역할과 복사 원본을 다시 검사해야 한다.
- 1번과 4번 때문에 영업 담당자 계열은 고객·담당자 **수정 계열도 OWN까지만** 줄 수 있다. 의도한 결과다.
- **오류**: 위반은 422 `PERMISSION_NOT_ASSIGNABLE`. 여러 건이면 한 응답에 모두 담는다.
- **주의**: 영업 담당자 역할의 `opportunity.read`·`quotation.read`·`activity.read`를 COMPANY로 넓히면 다른 담당자의 거래·활동이 보인다. 요구사항 G 표의 기본 역할 정의(타 담당 거래·활동·증빙 거부)보다 넓지만 오너가 허용한 "권한 수정"의 범위로 보고 **막지 않는다**. 화면이 저장 전에 "다른 담당자의 기록까지 볼 수 있게 됩니다"를 확인받는다.
- **버린 안**: 서버가 행위 범위를 조회 범위로 조용히 줄이기 — 저장한 값과 실제 동작이 달라진다.

### A-6. 이미 로그인한 사용자에게 반영
- **추천**: 서버는 추가 작업이 없다. 다음 요청부터 새 권한이 적용된다(§0.1). 세션은 끊지 않는다.
- 화면은 `/auth/me`를 앱 시작·로그인 때만 읽으므로 [사실: `frontend/src/auth/AuthProvider.tsx`] 메뉴가 옛 상태로 남는다. **403 `FORBIDDEN`을 받으면 기존 `refresh()`로 `/auth/me`를 다시 읽는다** [제안]. `onPasswordChangeRequired`와 같은 방식의 신호를 하나 더 두고, 반복 호출을 막기 위해 최소 간격(예: 10초)을 둔다.
- 권한이 줄면 이미 받은 조회 캐시도 비운다(`/auth/me`의 권한이 달라졌을 때만). 권한이 늘어난 경우는 403이 나지 않으므로 새로 고침이나 재로그인 때 메뉴가 나타난다. 역할 화면 저장 안내에 이 점을 적는다.
- **예외 — 줄어든 권한이 행위 권한뿐일 때 [Architect 결정, P7]**: 열린 화면을 비우면 상세가 "불러오는 중"이 되어 그 위의 창과 입력이 사라지므로, 조회에 영향이 없으면 비우지 않는다.
  - **이름 규칙**: 조회 범위나 보이는 값을 좌우하는 권한은 키의 끝 낱말이 `read` 또는 `manage`다. 행위 동사로 끝나는 권한은 GET이나 가림 판단에 쓰지 않는다. 새 권한도 이 규칙으로 이름을 짓는다.
  - **판정**: 줄어든 권한이 모두 행위 동사 목록(`frontend/src/auth/writeActions.ts` `WRITE_ACTIONS`)에 있으면 열린 화면은 비우지 않고 다시 읽기만 한다(열려 있지 않은 화면의 캐시는 지금처럼 버린다). 목록에 없는 낱말(`read`·`manage`·`approve`·새 권한)이 하나라도 있으면 조회에 영향이 있는 것으로 보고 비운다.
  - 이 목록은 "화면 로직에 권한 이름을 적지 않는다" 원칙의 **문서화된 예외**다. `frontend/tests/write-actions.test.ts`가 서버 권한 목록과 맞대어, 모르는 끝 낱말이 생기면 실패한다.
  - **미저장 안내**: 조회 범위가 줄어 창이 내려가면 입력이 저장되지 않았다는 안내만 띄운다. 가려진 값은 문구에 넣지 않고 입력도 되살리지 않는다. 창이 내려가지 않고 입력이 화면에 남으면 이 안내는 없고, 오류(404·403)는 창 안에 보인다.
- **버린 안**: 그 역할의 모든 세션 강제 종료(역할 *배정* 변경은 지금 이렇게 한다) — 역할 하나에 전원이 걸려 있어 작성 중인 내용을 잃는다.

### A-7. 감사
- **추천 [제안]**: `AUDIT_ACTIONS`에 `role.create`·`role.rename`·`role.update_permissions`·`role.deactivate`·`role.reactivate`·`role.restore_defaults`(소유 모듈 `iam`, 대상 `role`)를 추가한다.
- 변경 내용은 차이만 `{"permissions": [[뺀 것…], [더한 것…]]}`로 남기고, 항목은 `"quotation.send:OWN:FULL"` 같은 **문자열 값**으로 쓴다.
- **주의**: 권한 이름을 `changes`의 **키**로 쓰면 안 된다. 감사 조회가 이름에 `evidence`가 든 키의 값을 가리므로(`audit/application/audit_logs.py` `MASKED_NAME_PARTS`) `quotation.evidence.read` 변경이 `***`로 나온다 [사실].
- 권한 행은 일괄 교체라 ORM 자동 감지에 맡기지 않고 `changes=`로 직접 넘긴다.
- **버린 안**: 변경 전후 전체 목록 저장 — 50여 개 중 무엇이 바뀌었는지 읽기 어렵다.

### A-8. 기본값 복원
- **추천 [제안]**: ADMIN을 뺀 시스템 역할 3종에 `restore-defaults`. 코드의 `ROLE_GRANTS`로 되돌린다. `If-Match` 필수, 자기 역할이면 409. 이미 기본값이면 200으로 답하고 version·감사는 그대로 둔다.
- 새 역할은 기본값이 없으므로 409 `INVALID_STATE_TRANSITION`(기존). `availableActions`에서는 항목을 뺀다.
- **버린 안**: 복사 원본 값으로 복원 — 원본도 바뀔 수 있어 "기본값"의 뜻이 흔들린다.

### A-9. provisioning 재실행
- **추천 [제안]**: `seed_company_roles`를 바꾼다(§0.2-1).
  - 없는 역할: 만들고 기본 권한을 넣는다.
  - 이미 있는 SALES_MANAGER·SALES_REP·INTEGRATION_OPERATOR·새 역할: **아무것도 고치지 않는다**.
  - 이미 있는 **ADMIN: 빠진 행만 채운다**. 관리자가 수정할 수 없는 역할이라 덮을 변경이 없고, 채우지 않으면 앞으로 생기는 `admin.*` 권한을 받을 방법이 없다.
- **운영 규칙**: 앞으로 권한 문자열을 새로 만드는 릴리스는 기존 기업의 다른 역할에 자동으로 들어가지 않는다. 기존 기능의 권한을 쪼개는 경우처럼 자동 반영이 꼭 필요하면 그 릴리스에 데이터 마이그레이션을 명시한다.
- **버린 안**: 기본 정의와 달라지면 자동 동기화 — 관리자의 변경을 덮는다.

### A-10. RLS와 DB 권한
- **추천 [제안]**: 세 테이블의 기업 범위 RLS와 정책 식은 바꾸지 않는다. 0011이 회수한 쓰기를 **`crm_app`에만** 되돌린다: `role` INSERT·UPDATE, `role_permission` INSERT·UPDATE·DELETE. `role` DELETE와 `crm_worker`의 쓰기는 계속 없다.
- 이 변경은 F-05 결정("런타임 역할은 역할 정의에 쓰기 없음", ADR-013 v1.0.8·dm §3.1)을 바꾼다. 오너의 "권한 수정까지" 결정이 근거다.
- **버린 안**: DB 정책·트리거로 `admin.*` 쓰기를 한 번 더 차단 — 정책 식 고정 규칙(rules §2)과 충돌한다. 또 `crm_app`은 지금도 `membership_role`에 써서 ADMIN을 배정할 수 있어 [사실] 실제로 늘어나는 보호가 거의 없다. 서비스 검사와 테스트로 막는다.

### A-11. 동시 수정과 잠금
- **추천 [제안]**: `role.version`을 추가한다. 권한 교체·이름·상태 변경·복원은 `If-Match` 필수(428/412). 권한 행만 바뀌어도 version이 오르게 한다(`admin_users._touch` 방식).
- 잠금 순서에 `role`을 `company_membership` **바로 다음**에 넣는다. 지금은 목록에 없어 잠그면 `UnregisteredLockTarget`이 난다 [사실: `shared/locking.py`].

| 규칙 | 변경하는 쪽 | 경쟁하는 쪽 |
|---|---|---|
| 배정된 역할은 끌 수 없다 | 비활성화: `role FOR UPDATE` → 활성 배정 수 확인(잠금 뒤 새 문장) | 역할 배정·사용자 생성: `company_membership FOR UPDATE` → `role FOR SHARE`(활성 재확인) |
| 자기 역할은 수정 불가 | 권한 교체·복원: `role FOR UPDATE` → 요청자 배정 확인 | 위와 같음 |
| 복사 중 원본 변경 | 복사: 원본 `role FOR SHARE` → 새 역할 삽입 | 권한 교체: `role FOR UPDATE` |

- 역할 명령은 membership을 잠그지 않으므로 역순 잠금이 생기지 않는다. 새 사용자의 membership은 같은 트랜잭션에서 막 만든 행이다.
- **버린 안**: 권한 행마다 개별 추가·삭제 API — A-5의 조합 규칙을 중간 상태에서 검사할 수 없다.

### A-12. API 초안
모두 `admin.role.manage`(목록만 기존처럼 `admin.user.manage`). 변경은 감사 기록, POST는 `Idempotency-Key` 선택(api §8).

| 메서드·경로 | 요청 | 응답·오류 |
|---|---|---|
| `GET /admin/roles` | `includeInactive?` | 기존 `{ code, name }`에 `id`·`isSystem`·`isActive`·`assignedCount`·`version` 추가. 기본은 활성만(배정 폼이 그대로 쓴다) |
| `GET /admin/roles/{id}` | — | 200 + ETag. 권한 편집표와 `availableActions` |
| `POST /admin/roles` | `{ name, sourceRoleId }` | 201. 이름 중복 422 `name`·`INVALID_VALUE`, 원본이 ADMIN·비활성·없음이면 422 `sourceRoleId`·`INVALID_CHOICE` |
| `PATCH /admin/roles/{id}` | `{ name }`, If-Match | 새 역할만. 시스템 역할 409 `SYSTEM_ROLE_PROTECTED` |
| `PUT /admin/roles/{id}/permissions` | `{ permissions: [{ permission, scope }] }` 전체 교체, If-Match | 200. 422 `PERMISSION_NOT_ASSIGNABLE`, 409 `SYSTEM_ROLE_PROTECTED`·`SELF_CHANGE_FORBIDDEN` |
| `POST /admin/roles/{id}/actions/{deactivate\|reactivate\|restore-defaults}` | If-Match | 200. 409 `ROLE_IN_USE`·`SYSTEM_ROLE_PROTECTED`·`SELF_CHANGE_FORBIDDEN`·`INVALID_STATE_TRANSITION` |

- 상세의 편집표는 권한 목록 전체를 행으로 준다: `{ permission, grants: [{ scope, accessLevel }], allowedScopes, editable, lockedReason }`. 화면이 규칙을 복제하지 않게 하려는 것이다.
- PUT에는 `editable = true`인 권한만 보낸다. 고정 권한(`account.read`·`contact.read`)은 서버가 기존 값을 유지하고, 보내면 422다. `accessLevel`은 받지 않는다.
- 검사 순서: 권한 → 존재(404) → If-Match → 시스템 역할 보호 → 자기 역할 → 상태·사용 중 → 권한 목록 검증(422 한 번에).
- 이름 중복은 `role.name` 유일 제약이 없어 [사실] 새로 둔다(아래).

### A-13. 마이그레이션 개요
1. `role`에 `version int NOT NULL DEFAULT 1`, `is_active boolean NOT NULL DEFAULT true`. CHECK: 시스템 역할은 항상 활성(`NOT is_system OR is_active`).
2. `UNIQUE(company_id, name)`. 기존 행은 시드 이름 4종이라 충돌하지 않는다 [사실: 런타임에 쓰기 권한이 없었다].
3. A-10의 GRANT.
4. 기존 권한 행의 데이터 변경은 없다.

### A-14. 작업 크기 (단위 = PR 1개, integrated-plan 정의)

| 작업 | 단위 |
|---|---|
| BE-A1 마이그레이션·시드 수정·역할 코드 문자열화(사용자·후보 조회·이관 대상 검사)·`GET /admin/roles` 확장 | Backend 1 |
| BE-A2 역할 조회·복사·이름·권한 교체와 검증 규칙(A-3~A-5)·잠금·감사 | Backend 1 |
| BE-A3 비활성화·재활성·복원, 경합 테스트, 바뀐 권한으로 교차 스위트 확장 | Backend 1 |
| FE-A1 사용자 화면의 역할 목록을 서버 값으로, 403 뒤 `/auth/me` 갱신 | Frontend 1 |
| FE-A2 역할·권한 화면(목록·권한 편집표·복사·비활성화·복원·확인 창) | Frontend 1 |

---

## B. 파이프라인 단계 관리

### B-1. 진행 단계
- **추천 [제안]**: 추가·이름 변경·순서 변경·비활성화·재활성화를 허용한다. 새 단계는 `category = OPEN`이고 진행 단계의 맨 뒤에 붙는다. 견적 발송은 만들 때 `allowsQuoteSend`로 고를 수 있고, 보내지 않으면 꺼진 채(기본 `false`)로 시작한다(B-8).
- `stage_key`는 시스템이 `CUSTOM_<n>`으로 만든다. `n`은 그 파이프라인의 최댓값 + 1이고, 단계를 지우지 않으므로 다시 쓰이지 않는다.
- 기존 진행 단계 3종(QUALIFICATION·PROPOSAL·NEGOTIATION)도 같은 규칙으로 끌 수 있다. 이 키에 걸린 로직이 없다(§0.1).
- **문서 영향**: 단계 추가는 ADR-007의 "MVP는 단계 추가·삭제 불가"와 요구사항 B5·화면 명세 §9.6의 범위를 넓힌다. 근거는 오너 결정(item 175)이다.
- **버린 안**: ① 키를 관리자가 입력 — 형식 오류와 중복만 늘고 쓰는 곳이 없다. ② 키를 없애고 id만 사용 — 시드·정렬·응답 계약을 모두 바꿔야 한다.

### B-2. 성공·실패 단계
- **추천 [DE 확정]**: 하나씩 고정, **표시명만** 변경. 추가·비활성화·순서·범주·견적 발송 변경은 409 `STAGE_PROTECTED`(설계안).
- 하나씩이라는 조건은 이미 DB가 보장한다: `UNIQUE(company_id, pipeline_id, stage_key)` + 키·범주 일치 CHECK [사실].
- **화면 영향**: 영업기회 상세가 `성공`·`실패` 글자를 코드에 고정해 두었다 [사실: `OpportunityDetailPage.tsx`]. 표시명을 바꿔도 이 칩은 그대로다. **상태 칩은 고정 용어로 유지**하고 단계 이름이 나오는 곳만 바뀐 이름을 쓴다 [제안]. 관리 화면에 이 차이를 안내한다.
- **버린 안**: 성공 단계를 여러 개로 — 종결 의미와 수주 집계가 갈라진다.

### B-3. 사용 중인 단계
- **추천 [DE 확정]**: 물리 삭제 없음. **열린 기회가 있으면 비활성화 거부**, 관리자·담당자가 먼저 명시적으로 옮긴다. 409 `STAGE_IN_USE`(설계안) + `openOpportunityCount`.
- 건수는 권한 범위와 무관하게 기업 전체로 센다 [제안]. 운영 관리자에게는 영업기회 조회 권한이 없으므로 **건수만** 주고 기회 이름·담당자는 주지 않는다. 화면은 "영업 관리자에게 옮겨 달라고 요청하세요"를 안내한다.
- 성공·실패로 끝난 기회가 직전 단계로 가리키는 것은 막지 않는다(B-6).
- **버린 안 [DE 확정]**: 다른 단계로 일괄 이동하며 끄기 — 기회마다 이력·감사·잠금이 생기고, 역행 이동의 사유 규칙과 충돌한다.

### B-4. 최소 조건
- **추천 [DE 확정]**: 활성 진행 단계 1개 이상, 그중 견적 발송 가능 단계 1개 이상. 발송 가능 단계가 없으면 견적을 보낼 수 없고, 성공은 견적 수락으로만 되므로 수주가 막힌다.
- 비활성화와 견적 발송 끄기 때 검사한다. 409 `OPEN_STAGE_REQUIRED`·`QUOTE_SEND_STAGE_REQUIRED`(설계안).
- **버린 안**: 경고만 하고 저장 — 새 기회 생성(`first_open_stage`)이 실패하는 상태가 된다 [사실].

### B-5. 견적 발송 가능 여부
- **추천 [제안]**: 진행 단계마다 켜고 끈다(B-4 안에서). 끄면 그 단계에 있는 기회의 **발송만** 막힌다. 견적 작성·승인 요청·수락 기록은 그대로다(dm §3.2).
- 끄는 순간 진행 중이던 발송은 먼저 커밋된 쪽 기준으로 정리된다. 막 보낸 견적이 있어도 데이터가 어긋나지 않으므로 추가 잠금은 두지 않는다.
- **버린 안**: 승인된 견적이 있는 단계는 끄지 못하게 — 조건이 늘어나는 데 비해, 단계를 옮기면 바로 풀리는 상황이다.

### B-6. 기존 기회·이력·대시보드
- 기회의 `stage_id`와 이력 행은 바꾸지 않는다. 이력에는 단계 id만 있어 **이름을 바꾸면 과거 이력에도 새 이름이 보인다** [사실: `opportunity_present.py`]. 바꾸기 전 이름은 감사에 남는다.
- 비활성 단계 처리:

| 곳 | 동작 | 변경 필요 |
|---|---|---|
| Kanban 열·이동 메뉴·상세 단계 막대 | 비활성은 이미 빠진다 [사실] | 없음 |
| 대시보드 단계별 집계 | 활성 진행 단계만 나온다. 비활성 단계의 열린 기회는 0이다 [사실] | 없음 |
| 단계 이력 | 이름 뒤에 "(비활성)" [제안] | `StageRef`에 `isActive` 추가 |
| 재개 | 직전 단계가 비활성이면 활성 진행 단계를 지정한다 [사실: `plan_reopen`] | 없음 |
| 목록의 단계 필터 | 비활성 단계는 선택지에서 제외 [제안] | 화면 |

- **순서 변경의 영향**: 전진·역행 판정은 이동 시점의 순서를 쓴다. 이미 기록된 이력의 `ADVANCE`·`REGRESS`는 바뀌지 않는다.
- 단계 목록은 화면에서 5분 캐시된다 [사실: `LOOKUP_STALE_MS`]. 관리 화면은 저장 뒤 캐시를 비운다. 다른 사용자가 꺼진 단계로 옮기면 서버가 422 `stageId`·`INVALID_CHOICE`로 거부하므로(기존), 화면은 이때 단계 목록을 다시 읽는다.
- **버린 안**: 이력에 당시 단계 이름을 복사해 저장 — 기존 이력에는 채울 값이 없고 감사로 확인할 수 있다.

### B-7. 동시 수정과 잠금
- **추천 [제안]**: 단계 설정 전체를 `pipeline` 한 행으로 묶는다.
  - 버전은 `pipeline.version` 하나. 추가·수정·순서·비활성화·재활성화 모두 `If-Match`에 이 값을 쓰고, 성공하면 1 오른다.
  - 단계 설정 변경은 `pipeline FOR UPDATE`를 잡고 열린 기회 수와 최소 조건을 검사한다.
  - 기회를 진행 단계에 놓는 명령(생성·Lead 전환·단계 이동·재개)은 `pipeline FOR SHARE`를 잡고 **단계를 새로 읽은 뒤** 활성 여부를 판정한다.

**rules §3 반영안**
- §3.1: `company_membership → role → lead → account → opportunity → pipeline → quotation → quotation_revision → integration_request → number_sequence`
- §3.2에 추가(역할 행은 A-11):

| 불변식 | 변경하는 쪽 | 경쟁하는 쪽 |
|---|---|---|
| 비활성 단계에 열린 기회 없음 | 단계 비활성화: `pipeline FOR UPDATE` → 열린 기회 건수(잠금 뒤 새 문장) | 단계 이동·재개: `opportunity FOR UPDATE` → `pipeline FOR SHARE`. 생성·전환: `account FOR SHARE` → `pipeline FOR SHARE` → 삽입 |
| 활성 진행 단계·발송 가능 단계 각 1개 이상 | 비활성화·발송 끄기: `pipeline FOR UPDATE` → 단계 전체 확인 | 같은 종류의 변경: `pipeline FOR UPDATE` |

**경합 확인**
- 이동이 먼저: 비활성화가 `FOR UPDATE`에서 기다린 뒤 건수 1을 보고 409.
- 비활성화가 먼저: 이동이 `FOR SHARE`에서 기다린 뒤 비활성을 읽고 422. 지금 코드는 이 재확인이 없어 꺼진 단계에 기회가 들어갈 수 있다. FK 검사는 단계의 존재만 보므로 막아 주지 않는다.
- **교착 없음**: 단계 설정 변경은 `opportunity`를 잠그지 않고 세기만 하므로 기회 쪽을 기다리지 않는다. 성공·실패 처리는 고정 단계로만 가므로 `pipeline`을 명시적으로 잠그지 않는다. 기회끼리는 `FOR SHARE`라 서로 막지 않는다. T-1도 지킨다(기회 명령은 `pipeline`을 갱신하지 않는다).
- 건수 판정은 잠금 뒤 새 문장이 최신 커밋을 보는 READ COMMITTED를 전제로 한다. 코드에 격리 수준 지정이 없어 PostgreSQL 기본값이 쓰인다 [사실].
- **버린 안**: 기준안의 `pipeline_stage FOR UPDATE / FOR SHARE` — 서로 다른 단계 두 개를 동시에 끄면 둘 다 "하나 남는다"고 판단해 최소 조건이 깨진다. 단계와 파이프라인을 모두 잠그면 되지만 잠금만 늘어난다. 대신 치르는 비용은 단계 설정을 저장하는 순간 기회 이동이 잠깐 기다리는 것뿐이다.

### B-8. API 초안
권한은 `admin.pipeline.manage`(기존). 모든 변경은 `If-Match` = `pipeline.version`이고, 응답은 **파이프라인 전체**와 새 ETag다.

| 메서드·경로 | 요청 | 오류 |
|---|---|---|
| `GET /pipeline-stages` | — | 기존 유지. `stageKey`가 문자열로 바뀜 |
| `GET /admin/pipeline` | — | 추가 제안. `{ id, version, stages: [{ …, openOpportunityCount, availableActions }] }` |
| `POST /admin/pipeline/stages` | `{ label, allowsQuoteSend? }` — `allowsQuoteSend`는 선택, 기본 `false`(B-1) | 201. 422 `label` |
| `PATCH /admin/pipeline/stages/{id}` | `{ label?, allowsQuoteSend? }` | 409 `STAGE_PROTECTED`(성공·실패의 발송 변경)·`QUOTE_SEND_STAGE_REQUIRED` |
| `PUT /admin/pipeline/stages/order` | `{ stageIds: [] }` — 진행 단계 전체(비활성 포함) | 빠짐·중복·성공·실패 포함 422 `stageIds`·`INVALID_VALUE` |
| `POST /admin/pipeline/stages/{id}/actions/{deactivate\|reactivate}` | — | 409 `STAGE_IN_USE`·`OPEN_STAGE_REQUIRED`·`QUOTE_SEND_STAGE_REQUIRED`·`STAGE_PROTECTED`·`INVALID_STATE_TRANSITION` |

- `GET /admin/pipeline`이 필요한 이유: `GET /pipeline-stages`는 로그인 사용자 전체용이고 버전·건수가 없다.
- 순서 저장은 서버가 진행 단계를 10, 20, 30…으로 다시 매기고 성공·실패를 그 뒤에 둔다. 값이 겹치지 않아 `stage_key` 보조 정렬이 쓰일 일이 없다.
- 표시명은 1~100자이고 활성 단계끼리 중복되면 422 `label`·`INVALID_VALUE`.
- `availableActions`의 비활성화 사유는 위 409 코드를 그대로 쓴다.

### B-9. 마이그레이션·시드·감사 개요
1. `pipeline.version int NOT NULL DEFAULT 1`. `pipeline_stage`에는 버전을 두지 않는다.
2. `ck_pipeline_stage_stage_key`를 "기본 키 5개 또는 `CUSTOM_` + 양의 정수"로 교체한다. 유일 제약과 키·범주 일치 CHECK는 그대로다.
3. CHECK 추가: 성공·실패 단계는 항상 활성이고 견적 발송은 꺼짐. 시드 값과 맞는다 [사실].
4. DB 권한 좁히기(§0.2-10): `pipeline`은 `crm_app`에 SELECT·UPDATE, `pipeline_stage`는 SELECT·INSERT·UPDATE만 남긴다. `crm_worker`는 SELECT만. RLS 정책은 그대로다. `FOR SHARE`에는 UPDATE 권한이 필요하므로 `crm_app`의 `pipeline` UPDATE는 빼지 않는다.
5. 시드: `previous_label` 이름 갱신을 없앤다(§0.2-7). 옛 이름이 남은 DB가 있으면 이 마이그레이션에서 한 번만 바꾼다. 여러 기업 행을 고치므로 부트스트랩 관리자로 실행한다(rules §11).
6. 감사 행위(소유 모듈 `sales`): `pipeline_stage.create`·`.update`·`.deactivate`·`.reactivate`, `pipeline.reorder_stages`.

### B-10. 작업 크기

| 작업 | 단위 |
|---|---|
| BE-B1 마이그레이션·`stageKey` 문자열화·시드 수정·단계 관리 API·감사 | Backend 1 |
| BE-B2 기회 생성·전환·이동·재개의 `pipeline` 잠금과 경합 테스트 | Backend 1 |
| FE-B1 단계 관리 화면(이름·순서·추가·발송·비활성화), 이력 "(비활성)" 표시, 캐시 갱신 | Frontend 1 |

---

## 공통: 순서·문서·검증

**합계**: Backend 5 + Frontend 3 = **8단위**(QA 검증·사용자 매뉴얼 갱신 제외).

**순서**: BE-A1과 BE-B1을 먼저 한다. 둘 다 OpenAPI 열거형을 문자열로 바꾸고 마이그레이션 번호를 쓰므로 하나씩 병합한다. BE-B2는 단계 비활성화가 사용자에게 열리기 전, 즉 **BE-B1과 같은 배포**에 들어가야 한다. FE-A1도 새 역할 생성이 열리기 전에 필요하다.

**변경 예정 문서**(구현 Task에서 Architect가 묶어 반영): api §3.2(기본 역할은 "시드 기본값"이라는 설명, `admin.role.manage`·`admin.pipeline.manage` 설명)·§3.3·§6.2, dm §3.1·§3.2, rules §3.1·§3.2, ADR-007, ADR-013, owner-decisions, functional-requirements B5·G, screen-spec-draft §9.6, mvp-acceptance의 자리 표시 표.

**검증 요점**(생략 금지 항목)
- 보안: `admin.*`·`audit.read`·TEAM·고객 조회 확대·행위 > 조회 범위 요청이 각각 422. ADMIN·자기 역할 수정 409. 다른 기업의 역할·단계 id는 404. `crm_worker`는 역할·단계 쓰기 불가.
- 반영: 권한을 뺀 직후 같은 세션의 다음 요청이 403.
- 정합성: 역할 비활성화 ↔ 배정, 단계 비활성화 ↔ 이동·생성·재개·전환, 서로 다른 단계 동시 비활성화를 실제 두 트랜잭션으로 확인.
- 시드: 권한을 빼고 단계 이름을 바꾼 뒤 `provisioning`을 다시 실행해도 그대로.
- 기존 테스트 변경: `tests/rbac/test_f05_rbac.py`의 "역할 테이블 런타임 쓰기 불가" 두 건은 `crm_worker` 기준으로 바꾼다.

---

## C. 오너가 정할 것

1. **운영 관리자 역할도 고칠 수 있게 할까요?** 추천: **아니요.** 잘못 고치면 관리 화면에 아무도 들어가지 못할 수 있습니다.
2. **새 역할을 만들 수 있게 할까요?** 추천: **예.** 기존 역할을 복사해서 시작하고, 필요 없어지면 지우지 않고 끕니다.
3. **운영 관리자가 자기에게 없는 영업 권한도 다른 역할에 넣고 뺄 수 있게 할까요?** 추천: **예.** 운영 관리자에게는 영업 권한이 없어서, "아니요"로 하면 영업 담당자·영업 관리자 역할을 고칠 수 없습니다. "예"여도 관리자 권한과 감사 기록 조회는 다른 역할에 줄 수 없고, 자기 역할은 고칠 수 없습니다.

기준안의 ③(열린 영업기회가 있는 단계를 끌 때 막을지)은 DE가 "막기"로 확정해 뺐다. 그 자리에 DE 조건의 해석(A-3)을 올렸다. 기능의 범위와 보안에 더 크게 영향을 주기 때문이다.

## D. Domain Expert 확인 결과 (2026-12-25)

| 질문 | 답 | 반영 |
|---|---|---|
| 성공·실패 단계는 하나씩 고정, 표시명만 변경 | 예 | B-2 |
| 활성 진행 단계 중 견적 발송 가능 단계 1개 이상 | 예 | B-4 |
| 열린 기회가 있는 단계의 비활성화 거부, 먼저 명시적 이동 | 예(일괄 이동은 버림) | B-3 |
| 새 역할 허용 | 예. 권한 복사와 사용자 배정은 별도. "관리자에게 부여된 권한 범위 안에서만" 조건은 Architect 해석을 적용 | A-2, A-3, C-3 |
| 영업 담당자가 다른 담당자의 고객 전체 정보를 보도록 허용 | 아니요. 확대는 별도 오너 승인 | A-5 |

[DE 확인 대기] 항목은 없다.

## E. PHASE 7 backlog (P6에서 하지 않은 것)

**1·5·6번은 P7에서 처리했다**(2026-12-28, 표의 "처리" 열). 2·3·4번은 남아 있다.

근거: P6-BE-A3-leak-survey.md의 판정 결과와 BE-A3 검수(M2·M3). 코드 경로는 `backend/src/chz_crm/modules/` 기준.

| # | 항목 | 지금 동작(P6 당시) | 할 일 | 처리 |
|---|---|---|---|---|
| 1 | Task 배정 시 연결 레코드 참조 공유 | Task를 배정받은 사람은 자기 조회 범위 밖인 Lead·영업기회의 이름·번호를 Task 응답과 홈 요약에서 본다(`activity/application/present.py`, `home.py`). 기본 역할에도 있다 | **현행 유지.** 바꾸려면 계약 변경이라 Domain Expert 확인이 먼저 필요하다 | **완료** — P7-security-usability.md §5(볼 수 없는 거래 이름을 숨김) |
| 2 | 보관 고객·비활성 담당자의 참조 이름 | 연결된 레코드의 응답에 이름이 그대로 나온다(`customer/application/linking.py`) | 노출 여부 검토 | 남음 |
| 3 | 견적 행의 품목 기준가 | `catalog.read` 없이 견적 조회만으로 `lines[].product.basePrice`가 보인다(`quotation/application/present.py`) | 노출 여부 검토 | 남음 |
| 4 | `GET /lookups/assignable-members`의 역할 이름 | 로그인한 모든 사용자가 구성원의 역할 이름을 본다 | 노출 여부 검토 | 남음 |
| 5 | M2: 요청 단위 매핑 정정의 잠금 | `PUT /integration/requests/{id}/mappings`가 부르는 `mappings.apply_changes`에는 마스터 경로(`master_mappings.load_for_update`)와 같은 어드바이저리 잠금이 없다. 그래서 같은 대상의 첫 등록이 두 경로에서 겹치면 서로 직렬화되지 않는다 | 두 경로가 같은 잠금을 쓰게 한다 | **완료** — rules §3.2 |
| 6 | M3: 값이 같은 매핑 PUT | `version`과 감사는 그대로지만 `updated_at`·`updated_by`(와 `linked_at`·`linked_by`)는 바뀐다(`mappings.upsert`). 목록의 마지막 변경 시각·변경자가 달라 보인다 | 값이 같으면 행을 갱신하지 않게 한다 | **완료** — `mappings.upsert` |
