"""시스템 관리 API 스키마 (V9, api-conventions §3·§3.1): 사용자·역할, 기업 설정, 공통 코드.

- 사용자 `id`는 `app_user.id`(= membership의 `user_id`)다. 응답 `version`은 membership 버전이고 사용자 수정·역할 배정·
  비활성/재활성이 모두 이 버전을 올린다(`If-Match`).
- 목록 항목에는 `availableActions`가 없다(단건에만).
- 응답에 비밀번호·해시는 없다. 요청의 `password`는 저장 전 Argon2id로 해시하고 어디에도 남기지 않는다.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import Field, SecretStr

from chz_crm.modules.iam.domain.role_rules import NAME_MAX, BoundMode, normalize_name
from chz_crm.shared.api_model import (
    ApiModel,
    ApiRequest,
    AvailableAction,
    VersionedModel,
    raw_text,
)

_TRIMMED = r"^\S(.*\S)?$"
#: 단순 형식 검사(로컬@도메인.최상위). 정규화(공백 제거·소문자)는 서버가 한다.
_EMAIL = r"^[^@\s]+@[^@\s]+\.[^@\s]+$"
MemberStatus = Literal["ACTIVE", "INACTIVE"]

# ------------------------------------------------------------------ 사용자·역할


#: 역할 코드: 시스템 4종(`ADMIN` …) 또는 새 역할 `CUSTOM_<n>`(P6). 열거형이 아니라 문자열이다 — 없는 코드·꺼진 역할은
#: 서버가 422 `roles`·`INVALID_CHOICE`로 거부한다(역할 목록 `GET /admin/roles`가 선택지).
RoleCodeStr = Annotated[str, Field(min_length=1, max_length=50)]
#: 사용자 한 명에게 줄 수 있는 역할 수의 안전 상한(이전의 "4개" 제한을 대체)
MAX_ROLES = 50


class AdminRoleOut(VersionedModel):
    id: UUID
    code: str
    name: str
    #: 시스템 역할 4종(수정·비활성화 불가)
    is_system: bool
    #: 꺼진 역할은 배정할 수 없다. 기본 목록은 활성만
    is_active: bool
    #: 이 역할을 가진 **활성** 구성원 수
    assigned_count: int


class AdminRoleList(ApiModel):
    """역할 선택지·목록(기본 활성만, `includeInactive=true`면 꺼진 역할 포함). 값 수가 작아 페이지 없음.
    정렬: 시스템 역할 4종 → 새 역할(코드 순)."""

    items: list[AdminRoleOut]


GrantScope = Literal["OWN", "COMPANY"]
GrantAccessLevel = Literal["FULL", "SUMMARY"]
#: 권한 교체 요청의 범위. TEAM(P1)은 형식으로는 받고 422 `PERMISSION_NOT_ASSIGNABLE`로 거부한다(A-3)
RequestScope = Literal["OWN", "TEAM", "COMPANY"]
#: 편집표의 잠금 사유(등록된 오류 코드). 역할 단위 잠금은 `availableActions`의 `update-permissions` 사유다
LockedReason = Literal["PERMISSION_NOT_ASSIGNABLE"]


class RoleGrantOut(ApiModel):
    scope: GrantScope
    access_level: GrantAccessLevel


class RolePermissionRowOut(ApiModel):
    """권한 편집표 한 행(P6 A-12). 권한 목록(api §3.2) 전체가 표 순서로 나온다 — 화면이 규칙을 복제하지 않게."""

    #: `<resource>.<action>`(api §3.2). 열거형이 아니라 문자열
    permission: str
    #: 권한의 사람이 읽는 이름(v1.0.33). 모든 행에 값이 있다 — 표시용이며 판단은 `permission`으로 한다
    label: str
    #: 이 역할의 현재 값. 비어 있으면 권한 없음. `account.read`·`contact.read`만 범위가 둘일 수 있다(O + S)
    grants: list[RoleGrantOut]
    #: 권한 교체 요청에 쓸 수 있는 범위. `catalog.*`·`integration.*`는 COMPANY만. 편집할 수 없는 권한은 빈 배열
    allowed_scopes: list[GrantScope]
    #: 권한 교체(`PUT …/permissions`) 요청에 넣을 수 있는가 — 권한 규칙만 본다(역할 단위 잠금은 `availableActions`)
    editable: bool
    #: `editable = false`의 사유: `PERMISSION_NOT_ASSIGNABLE`(`admin.*`·`audit.read` = 다른 역할에 줄 수 없음,
    #: `account.read`·`contact.read` = 바꿀 수 없는 고정 권한). 편집할 수 있으면 null
    locked_reason: LockedReason | None
    #: 이 행의 범위를 묶는 조회 권한들(A-5-4). 하나라도 이 역할에 FULL로 없으면 이 권한은 줄 수 없다
    #: (`task.read`·`activity.read` = `lead.read`·`opportunity.read` 둘, `quotation.read` = `opportunity.read`,
    #: `quotation.evidence.read` = `opportunity.read`·`quotation.read`). 묶이지 않은 행·편집할 수 없는 행은 빈 배열
    scope_bound_by: list[str]
    #: `AT_MOST` = 묶는 조회들의 범위 중 가장 좁은 것 이하로만, `SAME` = 같은 범위로만(`report.read`).
    #: `scopeBoundBy`가 비었으면 null
    scope_bound_mode: BoundMode | None
    #: 기본값 복원(`restore-defaults`)이 이 행에 저장할 값(시드 기본 권한표, `grants`와 같은 순서·형식, 기본값에 없으면
    #: 빈 배열). 복원 대상이 아닌 역할(새 역할·운영 관리자)은 모든 행이 null — 복원 확인 창의 미리 보기용(v1.0.32)
    default_grants: list[RoleGrantOut] | None
    #: `editable = false` 행의 화면 문구 — 그 권한을 보냈을 때 422 문구가 이 문장으로 시작한다. 편집할 수 있으면 null
    locked_message: str | None
    #: 묶지 않았지만 부여 전에 알아야 할 노출 범위 안내(v1.0.32). 지금은 `integration.read` 행만 값이 있고
    #: 나머지는 null — 화면은 권한 이름으로 문구를 고르지 않고 이 값을 그대로 보여 준다
    notice: str | None


class AdminRoleDetailOut(AdminRoleOut):
    """역할 단건(`GET /admin/roles/{id}`)·생성·이름 변경·권한 교체 응답 + `ETag`(= `version`).

    `availableActions`: `update`(이름 변경 — 사유 `SYSTEM_ROLE_PROTECTED`·`SELF_CHANGE_FORBIDDEN`),
    `update-permissions`(사유 `SYSTEM_ROLE_PROTECTED`·`SELF_CHANGE_FORBIDDEN`),
    `copy`(이 역할을 원본으로 새 역할 만들기 — 사유 `SYSTEM_ROLE_PROTECTED`·`INVALID_STATE_TRANSITION`)."""

    permissions: list[RolePermissionRowOut]
    available_actions: list[AvailableAction]


#: 담당자 경고 배열 상한(P7 §6-1)
OWNERSHIP_WARNINGS_LIMIT = 50


class OwnershipWarningOut(ApiModel):
    """이 변경 뒤 본인이 읽을 수 없는 종류의 열린 거래를 담당한 사람(v1.0.36, P7 §6-1, 오너 C-8 — 경고만).

    건수는 **변경 뒤 상태** 기준이다: 그 사람이 읽을 수 없는 종류(Lead = `lead.read` FULL 없음, 영업기회 =
    `opportunity.read` FULL 없음)의 열린 건수를 실제로 센다(앞선 변경에서 이미 못 보게 된 종류도 센다). 계속 읽을 수
    있는 종류는 0. 거래명은 싣지 않는다."""

    user_id: UUID
    display_name: str
    #: 읽을 수 없는 열린 Lead(NEW·CONTACTING·QUALIFIED) 건수. Lead를 계속 읽을 수 있으면 0
    open_leads: int
    #: 읽을 수 없는 진행 중 영업기회(OPEN) 건수. 영업기회를 계속 읽을 수 있으면 0
    open_opportunities: int


class AdminRoleChangeOut(AdminRoleDetailOut):
    """역할 권한 교체(`PUT /admin/roles/{id}/permissions`)·기본값 복원 응답 = 역할 단건 + 담당자 경고(v1.0.36, P7
    §6-1). 경고 대상은 이 역할을 가진 활성 구성원이다. 바뀐 것이 없어도(version 그대로) 변경 뒤 상태로 계산한다."""

    #: 두 건수 중 하나라도 1 이상인 사람만, displayName 오름차순(같으면 userId 오름차순), 최대 50명. 없으면 빈 배열
    ownership_warnings: list[OwnershipWarningOut]
    #: 기준을 만족하는 전체 사람 수(50명 상한 전). 없으면 0
    ownership_warnings_total: int


def _name_errors(data: Mapping[str, Any]) -> list[tuple[str, str, str]]:
    """역할 이름 길이는 **앞뒤 공백을 자른 뒤** 1~100자(다른 필드의 스키마 오류와 한 응답에 모은다).
    스키마를 통과하면 같은 판정과 중복 검사를 서비스(`role_admin`)가 한다(같은 코드·필드)."""
    name = raw_text(data, "name")
    if name is None:
        return []
    value = normalize_name(name)
    if not value:
        return [("name", "REQUIRED", "필수 항목입니다.")]
    if len(value) > NAME_MAX:
        return [("name", "TOO_LONG", f"{NAME_MAX}자까지 입력할 수 있습니다.")]
    return []


class RoleCreateIn(ApiRequest):
    """새 역할은 기존 역할 복사로만 만든다(P6 A-2): 원본의 권한을 그대로 가져오고 사용자 배정은 따로 한다
    (`PUT /admin/users/{id}/roles`). 코드는 서버가 `CUSTOM_<n>`으로 만든다."""

    @classmethod
    def semantic_errors(cls, data: Mapping[str, Any]) -> list[tuple[str, str, str]]:
        return _name_errors(data)

    #: 앞뒤 공백을 자른 뒤 1~100자(자른 값으로 저장). 다른 역할(비활성 포함)과 같으면(대소문자 무시) 422
    #: `name`·`INVALID_VALUE`
    name: str = Field(min_length=1)
    #: 복사 원본: 운영 관리자(ADMIN)를 뺀 사용 중인 역할.
    #: 아니면(없음·다른 기업 포함) 422 `sourceRoleId`·`INVALID_CHOICE`
    source_role_id: UUID


class RolePatchIn(ApiRequest):
    """새 역할(`isSystem = false`)의 이름 변경. 시스템 역할은 409 `SYSTEM_ROLE_PROTECTED`."""

    @classmethod
    def semantic_errors(cls, data: Mapping[str, Any]) -> list[tuple[str, str, str]]:
        return _name_errors(data)

    #: 앞뒤 공백을 자른 뒤 1~100자. 다른 역할과 같으면(대소문자 무시) 422 `name`·`INVALID_VALUE`
    name: str = Field(min_length=1)


class RolePermissionIn(ApiRequest):
    #: 권한 목록에 없으면 422 `INVALID_CHOICE`
    permission: str = Field(min_length=1, max_length=100)
    #: OWN·COMPANY. TEAM은 422 `PERMISSION_NOT_ASSIGNABLE`
    scope: RequestScope


class RolePermissionsIn(ApiRequest):
    """권한 **전체 교체**(P6 A-12). 편집표에서 `editable = true`인 권한만 보낸다. 접근 수준은 받지 않는다(모두 FULL).

    보내지 않은 편집 가능 권한은 빠진다. 고정 권한(`account.read`·`contact.read`)은 서버가 기존 값을 그대로 두고, 보내면
    422다. 규칙 위반은 422 `permissions[n]`(모든 위반 한 번에): 목록 밖 권한 `INVALID_CHOICE`, 같은 권한 두 번
    `INVALID_VALUE`, 그 밖(`admin.*`·`audit.read`·고정 권한·TEAM·`catalog.*`/`integration.*`의 OWN·행위 범위가 같은
    리소스 `.read`의 FULL 범위보다 넓음·`report.read`와 `opportunity.read` 범위 다름) `PERMISSION_NOT_ASSIGNABLE`."""

    permissions: list[RolePermissionIn] = Field(max_length=200)


class AdminUserItem(VersionedModel):
    id: UUID
    email: str
    display_name: str
    status: MemberStatus
    roles: list[str]
    last_login_at: datetime | None
    created_at: datetime
    deactivated_at: datetime | None
    #: 비밀번호 변경 대기(관리자 생성·재설정 후 본인이 아직 바꾸지 않음). 읽기 전용
    must_change_password: bool


class AdminUserOut(AdminUserItem):
    """단건·생성·수정·역할 배정·상태 전환 응답. `availableActions`: update·assign-roles·deactivate·reactivate."""

    available_actions: list[AvailableAction]


class AdminUserRolesOut(AdminUserOut):
    """역할 배정(`PUT /admin/users/{id}/roles`) 응답 = 사용자 단건 + 담당자 경고(v1.0.36). 경고 대상은 그 사용자 한
    명뿐이다."""

    #: 두 건수 중 하나라도 1 이상인 사람만, displayName 오름차순(같으면 userId 오름차순), 최대 50명. 없으면 빈 배열
    ownership_warnings: list[OwnershipWarningOut]
    #: 기준을 만족하는 전체 사람 수(50명 상한 전). 없으면 0
    ownership_warnings_total: int


class UserCreateIn(ApiRequest):
    email: str = Field(min_length=3, max_length=320, pattern=_EMAIL)
    display_name: str = Field(min_length=1, max_length=200, pattern=_TRIMMED)
    #: 초기 비밀번호(관리자가 정해 전달). 최소 12자. 응답·감사·로그에 남지 않는다.
    password: SecretStr = Field(min_length=12, max_length=1024)
    roles: list[RoleCodeStr] = Field(min_length=1, max_length=MAX_ROLES)


class UserPatchIn(ApiRequest):
    """보낸 필드만 바꾼다. 상태는 PATCH로 바꾸지 않는다(`actions/deactivate`·`actions/reactivate`)."""

    display_name: str | None = Field(default=None, min_length=1, max_length=200, pattern=_TRIMMED)


class UserRolesIn(ApiRequest):
    """역할을 이 목록으로 **바꾼다**(전체 교체). 중복은 한 번으로 본다."""

    roles: list[RoleCodeStr] = Field(min_length=1, max_length=MAX_ROLES)


class UserDeactivateIn(ApiRequest):
    """비활성화 요청 본문(선택). 본문이 없거나 `{}`이면 이관 없이 비활성화한다.

    대상 사용자에게 열린 소유 레코드(Lead·고객·담당자·영업기회·Task, 견적은 영업기회를 따름)가 있으면
    `transferToUserId`(같은 기업의 활성 구성원, 이관 자격 보유 — `GET /lookups/assignable-members`의
    `transferEligible`)에게 같은
    트랜잭션에서 모두 이관한 뒤 비활성화한다. 열린 레코드가 없으면 이 값은 무시한다."""

    transfer_to_user_id: UUID | None = None


class AdminUserPage(ApiModel):
    items: list[AdminUserItem]
    page: int
    page_size: int
    total: int


# ------------------------------------------------------------------ 기업 설정


class AdminCompanyOut(VersionedModel):
    id: UUID
    name: str
    #: ISO 4217. 금액 데이터(견적·영업기회)가 생기면 바꿀 수 없다(`BASE_CURRENCY_LOCKED`).
    base_currency: str
    #: 기준 통화의 표시 소수 자릿수(통화 테이블)
    base_currency_minor_unit: int
    timezone: str
    locale: str
    settings: dict[str, Any]
    available_actions: list[AvailableAction]


class CompanyPatchIn(ApiRequest):
    name: str | None = Field(default=None, min_length=1, max_length=200, pattern=_TRIMMED)
    base_currency: str | None = Field(
        default=None, min_length=3, max_length=3, pattern=r"^[A-Z]{3}$"
    )
    timezone: str | None = Field(default=None, min_length=1, max_length=64)

    @classmethod
    def semantic_errors(cls, data: Mapping[str, Any]) -> list[tuple[str, str, str]]:
        """스키마가 실패했을 때 DB 없이 판정되는 시간대 검사도 같은 422에 모은다."""
        tz = raw_text(data, "timezone")
        if tz is not None:
            try:
                ZoneInfo(tz)
            except ZoneInfoNotFoundError, ValueError, OSError:
                return [
                    (
                        "timezone",
                        "INVALID_CHOICE",
                        "알 수 없는 시간대입니다. IANA 이름(예: Asia/Seoul)을 입력해 주세요.",
                    )
                ]
        return []


# ------------------------------------------------------------------ 공통 코드


class AdminCodeSetOut(ApiModel):
    id: UUID
    code: str
    name: str
    #: 시스템 코드셋은 값의 `code`·`requiresNote` 변경·삭제가 안 된다(표시명·순서·사용 여부만)
    is_system: bool
    value_count: int


class AdminCodeSetList(ApiModel):
    items: list[AdminCodeSetOut]


class AdminCodeValueItem(VersionedModel):
    id: UUID
    code_set_id: UUID
    code: str
    label: str
    requires_note: bool
    sort_order: int
    is_active: bool
    is_system: bool


class AdminCodeValueOut(AdminCodeValueItem):
    """단건·생성·수정·활성/비활성 응답. `availableActions`: `update`·`activate`·`deactivate`·`delete`
    (`delete` 불가 사유: `SYSTEM_CODE_PROTECTED`·`CODE_IN_USE`)."""

    available_actions: list[AvailableAction]


class AdminCodeValueList(ApiModel):
    items: list[AdminCodeValueItem]


SortOrder = Annotated[int, Field(ge=0, le=100000)]


class CodeValueCreateIn(ApiRequest):
    code: str = Field(min_length=1, max_length=50, pattern=r"^[A-Z0-9_]+$")
    label: str = Field(min_length=1, max_length=100, pattern=_TRIMMED)
    requires_note: bool = False
    sort_order: SortOrder = 0


class CodeValuePatchIn(ApiRequest):
    code: str | None = Field(default=None, min_length=1, max_length=50, pattern=r"^[A-Z0-9_]+$")
    label: str | None = Field(default=None, min_length=1, max_length=100, pattern=_TRIMMED)
    requires_note: bool | None = None
    sort_order: SortOrder | None = None
