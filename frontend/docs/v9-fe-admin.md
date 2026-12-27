# V9-FE 시스템 관리 화면 (사용자·역할, 기업 설정, 공통 코드, Audit Log)

구현: `frontend/src/admin/`. 계약: c486113 + 89cafd1, 구현 f0a2568(V9-BE). 화면 명세: `docs/ux/screen-spec-draft.md` §9.6.

## 만든 것

| 경로 | 영역 이름 | 내용 |
|---|---|---|
| `/admin/users` | `user-list`, `user-detail`(서랍) | 목록(상태·역할·검색·정렬·page/pageSize, URL이 원천), 서랍 `?user=<id>`, 등록·이름 수정·역할 변경 모달, 비활성·재활성(확인 창) |
| `/admin/company` | `company-settings` | 기업명·시간대·기준 통화 수정(바꾼 필드만 PATCH), 통화·시간대 변경은 확인 창, 소수 자리·로캘은 읽기 전용 표시 |
| `/admin/codes` | `code-values`, `code-sets` | 코드 그룹 선택(`?set=`), 값 표, 추가·수정·사용/사용 안 함·삭제 |
| `/admin/audit-log` | `audit-list` | 읽기 전용 표, 기간·행위자·대상 종류 필터(URL), cursor `더 보기` |

파이프라인 단계(`/admin/pipeline`)는 P6 FE-B1에서 더했다(screen-spec §9.6). 역할·권한(`/admin/roles`)은 P6 FE-A2에서 더했다(screen-spec §9.6, 아래 결정 목록). (비활성화 때 소유 레코드 이관은 P4-B-FE에서 추가 — 아래 결정 목록.)

## 결정 목록 (작은 결정, 근거)

- **공통 코드 트리(P6)**: 왼쪽 그룹 300 + 편집기 720(`c-tree-cols`). 디자인 스킬에 트리 틀이 없어 기존 토큰으로 내비 항목과 같은 톤(hover `--p-surface-box`, 현재 `--p-tint` + `--c-text-selected`)을 썼다. 그룹은 평면 목록이라 방향키 트리(`role=tree`)는 만들지 않고 링크 목록 + `aria-current="page"`. 1099 이하는 기존 두 열 화면(`c-rec-cols`)과 같이 한 열로 쌓되 선택기인 그룹 목록이 위.
- 사용자 상세는 명세에 표시 방식이 없어 Task 목록과 같은 서랍(`?user=<id>`)으로 둔다. 서랍 푸터의 행위는 서버 단건 `availableActions`로 그린다(목록 항목에는 없다).
- 서버가 이미 그 상태라 의미 없는 전환을 `INVALID_STATE_TRANSITION`으로 비활성 표기한 행위(활성 사용자의 재활성 등)는 버튼으로 그리지 않는다.
- 자기 자신·마지막 관리자는 `enabled:false` + 오류 매핑표 문구로 버튼 단계에서 막고, 서버 409도 같은 문구.
- 중복 이메일 409 `EMAIL_ALREADY_REGISTERED`는 이메일 칸 아래(`forms` `fieldForCode`), 모달·입력은 유지. 비밀번호는 보낼 때 폼 값에서 즉시 비운다(오류 때는 다시 입력).
- 감사 기록: 필드 이름(snake_case·camelCase 혼재)과 행위 코드는 한글 이름으로, 값은 `이전 → 이후`, 역할 배열은 역할 이름 나열, 참조 id·uuid 값은 `지정·해제·변경됨`. 모르는 필드·행위는 원문 그대로.
- 민감 키(연락처·비밀번호·토큰·증빙·해시)는 값이 무엇이든 `***`. 서버가 가려 주지 않는 `acceptance_evidence_ref`·`acceptance_input_hash`(quotation_revision)를 확인해 화면에서 이중 차단한다.
- **비활성화 때 소유 레코드 이관(P4-B-FE, 오너 결정·계약 6e41ba8)**: 비활성 확인 창은 본문 없이 요청한다. 409 `OPEN_RECORDS_OWNED`면 같은 자리에서(`useModalFlow.replace`) 이관 단계 모달(`UserDeactivateTransfer.tsx`)로 바뀐다 — 사유 문구 + 종류별 건수(Lead·고객사·담당자·영업기회·견적·Task, 0인 종류는 숨김, 견적에 `영업기회와 함께 이관됩니다.`) + `이관받을 사용자*`(`assignable-members` 중 `transferEligible`만, 대상 자신 제외, 이름·역할 표시) + PM 안내 문구 + `이관하고 비활성화`. 요청은 같은 If-Match(거부는 version을 올리지 않는다) + 새 멱등 키 + `{ transferToUserId }`이고 제출은 공통 폼 경로(이중 제출 방지·같은 입력 재전송만 같은 키)를 쓴다.
- 이관 단계의 오류: 409 `INACTIVE_ASSIGNEE`(`fieldForCode`)·422 `transferToUserId`는 선택 칸 아래, 창·선택·건수 유지. 412는 배너 `최신 내용 불러오기` → 사용자 정보를 다시 읽고 처음 확인 창부터(그사이 비활성이 됐으면 창을 닫는다). 그사이 열린 레코드가 0이 되어 재요청이 성공하면 그대로 성공 처리.
- `transferLimit`가 있으면(상한 초과) 선택 칸·진행 버튼 없이 건수·상한·`단건 이관으로 먼저 줄여 주세요`만 보이는 닫기 전용 창. 합계는 견적을 뺀 건수(서버 정의). 상한은 응답의 `transferLimit` 값을 그대로 쓴다(화면에 숫자 하드코딩 없음 — 서버 상한은 c45a901에서 500건, 가짜 응답·테스트·스크린샷도 500 기준).
- 이관 단계 주 버튼 `이관하고 비활성화`는 일반 주 버튼(`p-btn strong`) + 제목 앞 ⚠로 둔다. 근거: 같은 되돌릴 수 없는 전이를 확인하는 기존 `ConfirmDialog`(비활성·보관·실패 처리 확인 창)가 모두 `strong` 확인 버튼 + 제목 ⚠(`icon`)이고, 위험 행위 표기(`p-btn danger`, 빨강 테두리)는 그 창을 여는 진입 버튼(서랍의 `비활성`)에 쓴다 — 확인 창 안 버튼을 바꾸면 같은 행위의 두 확인 창이 달라진다.
- 서버 확인(c45a901): 이관 대상 오류는 409 `INACTIVE_ASSIGNEE`가 먼저, 이관 대상 아님(권한 없음)·자기 자신 422(`transferToUserId`·`INVALID_VALUE`)는 한 번에 모여 나온다 — 화면은 둘 다 선택 칸 아래. 실서버 대조: `tests/live-admin.test.ts` +3(409 + openRecords 6개 키 / 422 역할 없음·자기 자신 / 같은 If-Match 재요청 200·소유자 변경), `scripts/live-admin-flow.mjs`의 브라우저 흐름(건수 안내 → 대상 선택 → 이관하고 비활성화 → 목록·서랍 → 이관된 고객사의 담당자 확인, 스크린샷 `live-admin-user-transfer*-light-1440.png`).
- `scripts/admin-check.mjs`의 콘솔 409 무시는 요청 주소가 `/admin/users/<id>/actions/deactivate`일 때만 적용한다(이관 단계를 여는 기대한 409). 다른 409 콘솔 오류는 계속 실패.
- 성공 토스트는 건수 없이 `<이름>을(를) 비활성화하고 담당 레코드를 <이관 대상>에게 넘겼습니다.`(그사이 건수가 바뀔 수 있다). 초점은 `useSettleFocus`(서랍의 다음 행위). 단계 전환은 새 모달이 열리며 제목·첫 입력(선택 칸)으로 초점이 간다(기존 연속 모달과 같은 방식). 건수 표는 기존 `c-kv` 표현을 재사용했다(새 스타일 없음). 이관 대상 목록 거름은 `useQuery`의 `select`로 같은 조회 캐시를 쓴다. 화면은 역할 코드를 보지 않는다(P6 FE-A1).
- 행위(action) 필터는 명세의 필터 3종(기간·행위자·대상)에 없어 두지 않았다. 행위는 변경 요약 앞 칩으로 보인다.

## P6 FE-A1 결정 (역할 목록을 서버 값으로)

- 역할 코드·이름은 `GET /admin/roles?includeInactive=true` 한 번으로 받는다(`useRoleChoices`). 선택 창은 `isActive`인 역할만, 이름 표시와 목록 필터는 전부. 선택 창은 열 때마다 다시 읽는다. 조회 중 이름 자리는 `…`, 실패하면 코드 + 필터 옆 `다시 시도`.
- **꺼진 역할을 이미 가진 사용자(설계 문서에 없어 화면에서 정함 — 코디네이터 결정 A)**: 목록·서랍은 이름 뒤 `비활성` 칩. 역할 변경 창은 켜진 역할만 선택지로 두고 저장 전에 항상 `비활성 역할(이름, …)은 저장하면 빠집니다.`를 보이며 켜진 역할만 전송한다. 켜짐 여부는 서버 `isActive`로만 판단한다. 바꾸지 않고 닫으면 아무것도 보내지 않는다. 남는 켜진 역할이 없으면 `역할을 한 가지 이상 선택해주세요.`로 저장을 막는다.
- 422 `INVALID_CHOICE`(`roles`)는 역할 칸 아래(입력 유지)에 보이고 역할 목록을 다시 읽는다.
- 일괄 이관 후보는 서버의 `transferEligible`로만 거른다. 단건 소유자 이관·담당자 지정은 원래 역할로 거르지 않으며 그대로 둔다.
- 403 `FORBIDDEN`(P6 A-6): `/auth/me`를 다시 읽는다. 최소 간격 10초. 같은 사용자의 권한 행이 하나라도 줄었으면 조회 캐시를 버리고 다시 읽는다. 원 요청은 재전송하지 않는다.
- 그 재조회의 결과: 사용자 id가 다르면 세션 받아들이기(`accept`)가 이전 화면·캐시를 내리고 홈 또는 첫 메뉴로 간다. 401이면 미인증 → `/login`(비밀번호 확인 경로와 같음, 그 화면의 입력은 남지 않는다). 그 밖의 실패(500·504·네트워크)는 화면·권한·캐시를 그대로 두고 오류 토스트 `권한 정보를 다시 읽지 못했습니다. …`를 띄우며, 최소 간격 뒤의 다음 403에서 다시 읽는다. API 클라이언트에 시간 제한은 없다.
- 헤더 사용자 메뉴: `/auth/me`·로그인 응답의 `roleRefs`(사용 중인 역할의 code·name, 필수) 이름을 쓴다. `roles`·`roleRefs`는 권한 판단에 쓰지 않는다.
- 파이프라인 단계(P6 FE-B1): 한 행에서 비활성화와 재활성화가 둘 다 비활성이고 사유 코드가 같으면 두 버튼을 보이지 않고 사유만 한 번 보인다. 한쪽만 비활성이거나 사유가 다르면 버튼과 사유를 그대로 보인다. 판단은 서버의 `enabled`·`reasonCode`로만 한다.

## P6 FE-A2 결정 (역할·권한)

- 권한 교체 본문은 `editable: true` 행 중 선택된 것만 넣는다(처음 지시서의 '바꾸지 않은 권한 포함 전부'를 코디네이터가 정정). 잠긴 행의 부여(SUMMARY 포함)는 서버가 유지하고 화면은 접근 수준과 함께 보이기만 한다.
- 묶는 권한에 FULL 부여가 없어 고를 것이 없는 행은 선택을 비활성으로 둔다. 방금 '없음'으로 바꾼 행은 초점이 사라지지 않게 그대로 둔다.

- **복사 원본은 지금 고른 역할**: `copy` 가능 여부와 사유가 단건 응답에만 있어, 목록에서 원본을 고르는 창을 두면 화면이 규칙을 만들거나 역할 수만큼 조회해야 한다. 머리의 `이 역할 복사`가 서버의 `enabled`·`reasonCode`를 그대로 쓴다.
- 비활성 역할도 목록에 보인다(`includeInactive=true`). 다시 켜는 화면(BE-A3)의 자리이기도 하다. 사유 문구는 화면이 `reasonCode`별로 가진다(서버 409 문구와 같은 말).
- **묶인 범위는 자동으로 따라 좁히지 않는다**: 조회 범위를 좁히면 묶인 행의 값을 그대로 두고 그 행에 이유를 보인다. 관리자가 고른 값이 모르게 바뀌지 않게 하려는 것이다. 저장은 막지 않는다(최종 판단은 서버 422).
- 확인 창 대상: `allowedScopes`에 `OWN`이 있는 권한이 지금보다 넓은 `COMPANY`를 얻을 때(본인 → 기업 전체, 없음 → 기업 전체). 범위를 고를 수 없는 권한(상품·연동)은 다른 담당자의 기록 구분이 없어 뺀다.
- 권한 표시 이름은 api-conventions §3.2 `대상 행위` 용어를 `admin/permissionLabels.ts` 한 곳에 둔다. 모르는 코드는 그대로 보인다.
- 알려진 한계(PHASE 7): 서버의 422 `PERMISSION_NOT_ASSIGNABLE` 문구는 권한을 코드로 적어 화면의 표시 이름과 섞인다. 서버가 표시 이름을 내려 주는 방식으로 고친다(화면에서 문구를 바꾸지 않는다).
- 저장은 권한 규칙상 멱등 키 없는 PUT + If-Match이고, 화면에서 한 번만 보낸다. 고친 동안의 If-Match는 고치기 시작한 때의 버전이다.
- 저장·이름 변경 뒤 역할·사용자·구성원 조회를 무효화한다. 이름 변경 뒤에는 `/auth/me`도 다시 읽는다(헤더의 역할 이름).

### 결합 단계 확인 절차 (작성만, 미실행)

1. Backend 최종 HEAD 병합 뒤 typecheck(지금 기준은 계약 커밋 182c9dc).
2. `scripts/ci.sh`: `tests/live-roles.test.ts`를 `LIVE_SERIAL_TEST_FILE`에 더하고 `LIVE_MIN_PASSED`를 11 올린다. 순차 그룹에 파일이 둘 이상이면 `--no-file-parallelism`으로 겹치지 않게 한다. 역할은 지울 수 없어 빈 볼륨이 전제다.
3. 빈 볼륨의 자기 compose 프로젝트에서 `npm run live-roles-flow`(복사 → 새 사용자 → 권한 빼기 → 다음 요청 403·메뉴 갱신 → 넓힘 확인).
4. `npm run admin-check`(역할 화면 5장면 + 키보드 흐름), 그 뒤 `ci.sh` 전체 1회.

## 명세와 여전히 다른 점

- 사용자 등록·수정이 명세의 '등록·수정 모달'이고 상세는 서랍이다(위 결정 목록).

## 실서버 대조에서 확인한 것 (tests/live-admin.test.ts 12건, scripts/live-admin-flow.mjs 29단계)

- 사용자: 목록 모양·q·status·role·sort·page, `pageSize` 201 → 400 `PAGE_SIZE_EXCEEDED`, availableActions(자기 자신 `SELF_CHANGE_FORBIDDEN`, 재활성 `INVALID_STATE_TRANSITION`), 등록 422(`password:TOO_SHORT`·`roles:TOO_SHORT`·`email:INVALID_FORMAT`)·409, If-Match 412, 역할 변경 뒤 대상 세션 401, 비활성 사용자 로그인 401.
- 기업 설정: 422 `INVALID_CHOICE`(시간대·통화), 금액이 있는 영업기회가 있으면 409 `BASE_CURRENCY_LOCKED`.
- 공통 코드: 추가·수정·활성·비활성, 활성 값만 업무 화면 선택지(`/lookups/code-sets/…`)에 반영, 사용 중 삭제 409 `CODE_IN_USE`, 시스템 값 409 `SYSTEM_CODE_PROTECTED`, 미사용 삭제 204.
- 감사 기록: 위 조작이 모두 기록으로 보임. `changes` = `{필드: [이전, 이후]}`, 생성은 이전 null.

### 실제 응답이 OpenAPI·문서와 다른 점 (고치지 않고 목록으로 보고)

1. 허용 밖 정렬 키(`/admin/users?sort=…`)는 422 `VALIDATION_ERROR` + `sort:INVALID_CHOICE`다. api-conventions §4·§6.1은 400 `INVALID_SORT`.
2. 영업기회가 있어도 **금액이 없으면** 기준 통화가 바뀐다(문서: '금액 데이터(영업기회·견적)가 있으면'). 금액이 있는 영업기회가 있어야 409.
3. 감사 기록 `changes`의 필드 이름이 엔터티마다 다르다(`base_currency` 같은 snake_case, 사용자만 `displayName` camelCase). `entityId`는 사용자 id가 아니라 구성원(membership) id.
4. 감사 기록의 `quotation_revision.acceptance_evidence_ref`·`acceptance_input_hash`는 서버가 가리지 않는다(키 이름 기준 마스킹은 email·phone·mobile·password 계열만). 값은 이 문서·로그에 적지 않는다.
5. `lead.create` 기록에 `email`·`phone`이 있으나 `***`로 가려져 온다(정상). 가려지지 않은 연락처 값은 보지 못했다.

## P6 FE-A2 추가 결정 — 묶인 권한 (2026-12-25, PM)

- `scopeBoundBy`는 배열로 읽는다(`roles.ts` `boundByOf` 한 곳이 문자열도 받는다 — 계약 병합 뒤 지운다). 빈 배열·null은 묶이지 않음.
- 직접 고른 값만 기억하고 보이는 값·저장 본문·변경 요약은 매번 상한에 맞춰 계산한다(`roles.ts` `effectiveOf`). 함께 빠지거나 좁아진 권한은 상한이 돌아오면 고른 값으로 돌아온다(PM, 앞의 '되살리지 않는다'를 대체). 넓히는 방향으로는 바꾸지 않고, 서버 값부터 맞지 않던 행은 손대지 않는다.
- 낭독은 값이 500ms 멈춘 뒤 한 번(`CASCADE_TIMING`). 눈으로 보는 목록은 바로 갱신하고 낭독 영역과 나눴다.
- 입력은 **선택 칸 유지**: 라디오 묶음도 방향키가 곧바로 값을 바꿔 같은 성질이고, 공통 폼 부품은 `useAppForm` 칸용이라 표 칸에 맞는 라디오 부품이 없으며, 56행 × 3개는 390px에서 표가 넓어진다. 지나가며 잃는 것은 위 계산 방식으로 없앴다.
- 계약 8d6b10f: `scopeBoundBy`는 배열, `SAME`이 여러 권한에 묶이는 행은 없다(앞의 가정은 지웠다).

## P6 FE-A3 화면 (비활성화·재활성화·기본값 복원, 2026-12-25)

- `admin/RoleActionDialog.tsx`. 세 행위는 저장 안 한 편집이 있어도 누를 수 있고 먼저 알린다. 취소하면 편집이 남고, 성공하면 버린다.
- 복원 뒤 권한은 생성 타입의 `defaultGrants`(계약 4d0415b). 빈 배열 = 빠지는 권한, `null` = 비교 없음.
- 화면 안내는 묶는 권한의 **표시 이름**, 서버 422 문구는 권한 **코드**를 그대로 적는다(표기가 다르다). 서버 문구는 고치지 않고 보인다.
- live: 복사해 만든 역할만 끄고 켠다. 시스템 역할의 기본값 복원은 거부되는 경우(ADMIN·새 역할)만 보내고 실제 복원은 넣지 않았다.
- 결합 때: 최종 HEAD 병합 → `ci.sh` LIVE에 `tests/live-roles.test.ts`(순차, 11건) 추가.

## P6 A3 추가 — 행 안내와 견적 조회 묶음 (2026-12-25)

- `notice`는 계약 b7bcd38 병합으로 생성 타입에 들어왔다 — 임시로 좁혀 읽던 곳을 지웠고 live 시험은 행 필드를 정확히 비교한다.
- 견적 조회·증빙 조회가 영업기회 조회에 묶이는 것은 `scopeBoundBy` 값만 달라져 화면 코드 변경이 없었다.

## P6 FE-A2 완료 보고 (2026-12-25)

- 브랜치 `task/P6-FE-A2`. 기준: FE-B1 `cb4063b`, Backend `d89e72d` 병합 뒤 `182c9dc` 병합. `git diff 182c9dc -- backend frontend/src/api/generated docs/architecture`는 비어 있음.
- 설계 문서 FE-A2: 목록·편집표·전체 교체·복사·이름 변경·잠금 표시·조회 무효화·오류 코드·권한 없음 처리 구현. 비활성화·재활성·기본값 복원 버튼은 BE-A3 범위라 뺐다(모르는 행위는 그리지 않음).
- 화면에 남은 규칙: ① `scopeBoundBy`·`scopeBoundMode` 해석(`roles.ts` `boundOf`: OWN < COMPANY, 묶는 행의 FULL 부여만) ② 범위 확대 판정(`widenedRows`: `allowedScopes`에 OWN이 있는 권한이 COMPANY로 넓어짐) ③ `reasonCode`별 사유 문구(`RolesPage.tsx` `REASONS`). 로직에 권한 이름은 없다(표시 이름 표에만).
- 결정: 복사 원본은 고른 역할(copy 가능 여부가 단건 응답에만 있음) · 비활성 역할도 목록에 표시 · 묶인 범위는 위 추가 결정을 따름 · 저장하지 않은 변경이 있으면 복사·이름 변경 차단 · 저장(PUT)에는 멱등 키 없음.
- 있으면 편한 서버 정보(필수 아님): 목록 행의 `availableActions`, 범위 확대 여부.
- 공통 파일: `api/errorCatalog.ts`(코드 2개), `styles/crm-ext.css`(`.c-perm` 계열 추가), `admin/PipelinePage.tsx`(이름 길이 검증을 `admin/names.ts`로), `admin/index.ts`, `tests/shell.test.tsx`(기존 실패인 `/admin/pipeline` 누락 보정 포함), `tests/auth-user-switch.test.tsx`, `package.json`(스크립트 1개), `scripts/admin-check.mjs`. `scripts/ci.sh`는 안 고침.
- 미리 써 둔 live: `tests/live-roles.test.ts` 10건, `scripts/live-roles-flow.mjs`. 확인 절차는 위 '결합 단계 확인 절차'.

### 실행과 실패 수

| 실행 | 결과 |
|---|---|
| typecheck | 마지막 통과 |
| lint | 마지막 오류 0, 기존 경고 1(`ui/Menu.tsx`) |
| check:api | 일치 |
| vitest roles-admin 첫 실행 | 26건 중 8 실패(시험의 가짜 응답 헤더 중복) → 수정 후 26 통과 |
| vitest 14파일 | 298 통과, 2 실패(shell) → 수정 후 roles-admin·shell 65 통과 |
| vitest 19파일(182c9dc 병합 뒤) | 404 통과, 0 실패, 8 건너뜀(live) |
| vitest 6파일(마지막 수정 뒤) | 117 통과, 0 실패, 8 건너뜀(live) |
| node --check(admin-check, live-roles-flow) | 통과 |

- 미실행: 전체 vitest, `ci.sh`, compose, build, live 시험·흐름, 화면 점검(admin-check)과 모든 브라우저 확인. 스크린샷 없음.

## P6 완료 보고 — 키보드 수정과 A3 화면 (2026-12-25)

- 브랜치 `task/P6-FE-A2`(로컬, push 안 함). 키보드 수정 `121c554`, `8d6b10f` 병합 뒤 A3 화면과 점검 자료. `git diff 8d6b10f -- backend frontend/src/api/generated docs/architecture`는 비어 있음.
- 묶임 해석의 최종 방식: 직접 고른 값만 기억하고 `effectiveOf`가 매번 계산한다. 상한은 묶는 권한의 **계산된** 범위라 연쇄(Lead 조회 → Task 조회 → Task 수정)를 따라간다.
- 세 행위: 확인 창, 버튼은 `availableActions`만, 결정은 위 'P6 FE-A3 화면'. 복원 뒤 권한을 미리 알 방법은 계약 8d6b10f에는 **없다** — 예고된 `defaultGrants` 기준으로 먼저 만들었고 그 커밋 병합이 남았다. Backend 최종 HEAD 병합도 남았다.
- 화면 안내는 권한 표시 이름, 서버 422 문구는 권한 코드라 표기가 다르다.

| 실행 | 결과 |
|---|---|
| vitest roles-admin·auth-user-switch (키보드 수정) | 56건 중 1 실패(저장·되돌림 뒤 낭독 비우기) → 수정 후 56 통과 |
| vitest 5파일(A3 구현) | 186 통과, 0 실패 |
| vitest 7파일(시험 정리 뒤) | 215 통과, 0 실패 |
| vitest live-roles·error-catalog(마지막) | 27 통과, 0 실패, 10 건너뜀(live) |
| typecheck | 중간에 미사용 인자 1건 → 고친 뒤 통과 |
| lint | 오류 0, 기존 경고 1 |
| live-roles 시험 타입 검사, node --check(admin-check·live-roles-flow) | 통과 |

- 미실행: 전체 vitest, `ci.sh`, build, compose, live 시험·흐름, admin-check와 모든 브라우저 확인(스크린샷 없음).

## P6 A3 결합 전 확인 결과 (2026-12-25, 계약·Backend b7bcd38)

`ci.sh` 전체는 돌리지 않았다. 시작 전에 떠 있던 것은 Backend의 `chz-crm-p6a2` db와 테스트 실행 컨테이너뿐이었고 건드리지 않았다. 확인용 compose `chz-crm-p6a2fe`는 끝에 `down -v`로 지웠다.

### 문제 목록

| 구분 | 내용 | 상태 |
|---|---|---|
| 화면 | 함께 빠짐·맞지 않는 범위 안내의 `⚠`가 두 번 | 고침(시험 추가) |
| 화면 | 공백 없는 100자 역할 이름이 머리를 뚫고 버튼을 화면 밖으로 밂 | 고침(시험 추가) |
| 화면 | 역할 복사 성공 이동에서 이탈 확인 둘이 걸려 콘솔 경고 | 고침(시험 추가) |
| 화면(공통) | 720px 미만에서 토스트가 표의 고정 첫 열 아래에 가림. `.c-toast-live`가 `position: fixed`라 토스트의 z-index 60이 그 안에 갇힌다(`.c-toast-live`에 z-index 60이면 될 것) — `toast-short-light-390.png`, `toast-long-light-390.png` | **안 고침**(공통 스타일) |
| 화면 | 409 `ROLE_IN_USE` 창에 같은 건수가 `배정된 구성원`·`사용 중인 구성원`으로 두 번 — `a3-role-in-use.png` | 안 고침(사소) |
| 화면 | 단계 추가의 표시명 필수 누락은 칸 아래가 아니라 저장 버튼 위의 비활성 사유로 보임(100자 초과·중복은 칸 아래) | 안 고침(기존 동작) |
| 서버·계약 | 422 `PERMISSION_NOT_ASSIGNABLE` 문구가 권한 표시 이름이 아니라 코드(`activity.read`)를 적는다 | 보고 |
| 가짜 응답 | `mapping-fake`는 값이 같은 정정에도 version을 올린다(계약은 그대로 유지). 이를 기대하는 시험은 없다 | 내일 |

- 구현 대기: 없음. 비활성화(사용 중 409, 없으면 성공)·재활성화·기본값 복원(영업 담당자를 하나 빼고 하나 더한 뒤 복원 → `defaultGrants`와 다른 행 0)이 실서버에서 동작했다.
- 화면의 미리 막기와 서버 판정: 어긋난 조합 **0**(화면이 허용 479건은 모두 200, 막는 248건은 모두 거부, 화면이 경고만 하는 1건은 서버도 거부). 영업기회 조회를 좁힘·뺌, 견적 조회 좁힘·뺌, Lead·연동 조회 뺌 포함.
- 가짜 응답과 실제 응답: 편집표 행의 키는 정확히 같다. 실제 서버는 `activity.read`·`task.read`가 `lead.read`·`opportunity.read`에 묶인다(화면은 일반 규칙이라 코드 변경 없음). live의 권한 회수 시험이 이를 빼먹어 422였고 화면처럼 함께 빼게 고쳤다.
- 옛 단계 문구: `errorCatalog.ts`의 `STAGE_NOT_ALLOWED`는 기본 문구가 없어(`messageKey: null`) 바꿀 것이 없다. 시험의 `제안 또는 협상 단계` 문장은 화면이 서버 단계 표시명으로 만드는 비활성 사유라 서버 문구와 다른 곳이다. 목업 `mockups/states.html:103`·`mockups/v1/states.html:89`는 남아 있다(고치지 않음).
- live 로그인 10회의 원인: 9회로 적은 뒤 `live-customer-rep`(`sales-rep2`)가 편입됐다. 별도 사용자라 정상이며 고칠 것이 없다. `live-roles`를 넣으면 2회 늘어 12회.
- live 실행 순서: `live-roles`는 역할을 남기고 `live-admin`은 역할이 정확히 4개이길 기대하므로 **주 묶음이 끝난 뒤**에 돌려야 한다. `ci.sh`의 마지막 묶음에 편입했다(최소 통과 263 → 274, 근거는 `test-load-stability.md`).

### 실행과 실패 수

- 전체 vitest: 병합 직후 1530 통과·0 실패, 마지막 1532 통과·0 실패(건너뜀 274). typecheck·build·check:api·check:contrast 종료 0, lint 오류 0(기존 경고 1).
- 대상 vitest: 86/86, 81/81, 62/62. 이탈 확인 시험은 고치기 전 1건 실패를 확인했다(그 전에 쓴 시험은 결함을 못 잡아 바꿨다).
- live 전체: 주 묶음 246 통과·1 실패(앞선 실행이 남긴 역할 때문 — 빈 DB에서 `live-admin` 34/34), 순차 4/4, `live-roles` 11/11, 마지막 12/12.
- `live-roles` 앞선 실행: 1회차 실행 못 함(허용 출처 설정 누락, 11건 건너뜀), 2회차 10/11(위 시험 결함). 흐름 스크립트: 1회차 11단계 중 1 실패(콘솔 경고), 2회차 0.
- `admin-check`·`customer-check`·`quotation-check` 종료 0.
- 중단한 임시 점검: 장면 스크립트 2종의 스크립트 오류(긴 값 장면 6, 단계 422 장면 4), 실서버 추가 확인 1회 중단(로그인 버튼 선택자), compose 기동 1회 실패(`compose wait` 미지원). 모두 고쳐 다시 돌렸다.

### 미실행·내일

`ci.sh`(live 편입 포함), 실제 화면 낭독기, 캡처 전수 확인(대표만 열어 봄), 확인 창 초점 가두기의 브라우저 재확인(단위 시험만). 내일 첫 작업: `ci.sh`에 `live-roles`를 주 묶음 뒤로 넣고 전체 1회.

캡처(커밋 안 함): `C:/Users/user/AppData/Roaming/orca/chat-scratch/91baca645b2fff975d6ef96b04c528a2/`의 `shots`(역할 화면)·`shots2`(토스트·단계·감사)·`other`(고객사·견적)·`live/shots`.
