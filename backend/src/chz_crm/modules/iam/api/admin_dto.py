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
