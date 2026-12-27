"""역할·권한·범위·접근 수준 (F-05, ADR-013, architecture §6.2~§6.3, api-conventions §3.2).

**권한표는 이 파일 한 곳에 있다**(`_TABLE`). 기업 생성 시드(`application.rbac_admin.seed_company_roles`)가 이 표를
기업마다 `role`·`role_permission`으로 복사하고, 교차 권한 테스트의 기대값도 이 표에서 만든다.
api-conventions §3.2 표와 칸이 1:1로 같다 — 문서 표를 고치면 이 표도 함께 고친다.

- 권한 = `<resource>.<action>`. 범위(`Scope`)는 OWN·COMPANY만 동작한다. TEAM은 P1(오너 결정 B-4)이라
  지정하면 `ScopeNotSupported`로 거부한다(DB CHECK도 OWN·COMPANY만 받는다).
- 표의 칸: `O` = OWN 전체, `C` = COMPANY 전체, `S` = COMPANY 요약(SUMMARY, D-11), `O+S` = 자기 소유 전체 +
  같은 기업 다른 레코드 요약. 빈칸 = 권한 없음.
- 접근 수준(`AccessLevel`) FULL / SUMMARY / NONE은 행 단위 결과다. 권한 행(`Grant`)에는 FULL·SUMMARY만 있다.
- 운영 관리자(ADMIN)는 견적 본문·수락 증빙·영업 거래 권한이 없다 — 영업 역할을 따로 받았을 때만 본다
  (DE 인수 기준 G, architecture §6.2). 표에 그대로 반영돼 있다.
"""

from __future__ import annotations

import enum
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from uuid import UUID


class Scope(enum.StrEnum):
    OWN = "OWN"
    #: P1(오너 결정 B-4). 컬럼 값으로만 예약 — 지정하면 거부한다.
    TEAM = "TEAM"
    COMPANY = "COMPANY"


#: 지금 동작하는 범위. TEAM은 P1.
SUPPORTED_SCOPES: frozenset[Scope] = frozenset({Scope.OWN, Scope.COMPANY})


class AccessLevel(enum.StrEnum):
    FULL = "FULL"
    SUMMARY = "SUMMARY"
    NONE = "NONE"


class RoleCode(enum.StrEnum):
    ADMIN = "ADMIN"
    SALES_MANAGER = "SALES_MANAGER"
    SALES_REP = "SALES_REP"
    INTEGRATION_OPERATOR = "INTEGRATION_OPERATOR"


#: 표시명 (architecture §6.2)
ROLE_NAMES: Mapping[RoleCode, str] = {
    RoleCode.ADMIN: "운영 관리자",
    RoleCode.SALES_MANAGER: "영업 관리자",
    RoleCode.SALES_REP: "영업 담당자",
    RoleCode.INTEGRATION_OPERATOR: "연동 운영자",
}


_SYSTEM_ROLE_ORDER: Mapping[str, int] = {c.value: i for i, c in enumerate(RoleCode)}


def role_sort_key(code: str) -> tuple[int, int, str]:
    """역할 코드 정렬: 시스템 역할 4종(`RoleCode` 순) → 그 밖의 역할(코드 순). 역할 코드는 문자열이다(P6)."""
    index = _SYSTEM_ROLE_ORDER.get(code)
    return (0, index, code) if index is not None else (1, 0, code)


class ScopeNotSupported(ValueError):
    """TEAM 범위(P1) 또는 알 수 없는 범위를 지정했다."""


class UnknownPermission(ValueError):
    """권한 목록(`PERMISSIONS`)에 없는 권한 문자열."""


@dataclass(frozen=True)
class Grant:
    """`role_permission` 한 행: 권한·범위·접근 수준."""

    permission: str
    scope: Scope
    access_level: AccessLevel = AccessLevel.FULL


# ---------------------------------------------------------------- 권한표 (api-conventions §3.2와 같은 칸)
#: 열 순서: 영업 담당자, 영업 관리자, 운영 관리자, 연동 운영자
_COLUMNS: tuple[RoleCode, ...] = (
    RoleCode.SALES_REP,
    RoleCode.SALES_MANAGER,
    RoleCode.ADMIN,
    RoleCode.INTEGRATION_OPERATOR,
)
_TABLE: tuple[tuple[str, str, str, str, str], ...] = (
    # 권한                         담당자   관리자  운영관리자  연동운영자
    ("account.read", "O+S", "C", "C", "S"),
    ("account.create", "O", "C", "C", ""),
    ("account.update", "O", "C", "C", ""),
    ("account.archive", "O", "C", "C", ""),
    ("account.reactivate", "", "", "C", ""),
    ("account.transfer", "", "C", "", ""),
    ("contact.read", "O+S", "C", "C", "S"),
    ("contact.create", "O", "C", "C", ""),
    ("contact.update", "O", "C", "C", ""),
    ("contact.transfer", "", "C", "", ""),
    # 담당자 비활성화(소유자 또는 영업 관리자)·재활성(영업 관리자) — functional-requirements A5. 운영 관리자는 제외
    ("contact.deactivate", "O", "C", "", ""),
    ("contact.reactivate", "", "C", "", ""),
    ("lead.read", "O", "C", "", ""),
    ("lead.create", "O", "C", "", ""),
    ("lead.update", "O", "C", "", ""),
    ("lead.transition", "O", "C", "", ""),
    ("lead.reopen", "", "C", "", ""),
    ("lead.convert", "O", "C", "", ""),
    ("lead.transfer", "", "C", "", ""),
    ("opportunity.read", "O", "C", "", ""),
    ("opportunity.create", "O", "C", "", ""),
    ("opportunity.update", "O", "C", "", ""),
    ("opportunity.change_stage", "O", "C", "", ""),
    ("opportunity.lose", "O", "C", "", ""),
    ("opportunity.reopen", "", "C", "", ""),
    ("opportunity.transfer", "", "C", "", ""),
    ("activity.read", "O", "C", "", ""),
    ("activity.create", "O", "C", "", ""),
    ("activity.update", "O", "C", "", ""),
    ("task.read", "O", "C", "", ""),
    ("task.create", "O", "C", "", ""),
    ("task.update", "O", "C", "", ""),
    ("task.complete", "O", "C", "", ""),
    ("task.cancel", "O", "C", "", ""),
    ("task.change_due", "O", "C", "", ""),
    ("task.reassign", "", "C", "", ""),
    ("quotation.read", "O", "C", "", ""),
    ("quotation.create", "O", "C", "", ""),
    ("quotation.submit", "O", "C", "", ""),
    ("quotation.withdraw", "O", "C", "", ""),
    ("quotation.approve", "", "C", "", ""),
    ("quotation.send", "O", "C", "", ""),
    ("quotation.accept", "O", "C", "", ""),
    ("quotation.evidence.read", "O", "C", "", ""),
    ("catalog.read", "C", "C", "C", "C"),
    ("catalog.manage", "", "", "C", ""),
    ("report.read", "O", "C", "", ""),
    ("integration.read", "", "", "", "C"),
    ("integration.retry", "", "", "", "C"),
    ("integration.mapping.manage", "", "", "", "C"),
    ("audit.read", "", "", "C", ""),
    ("admin.user.manage", "", "", "C", ""),
    ("admin.role.manage", "", "", "C", ""),
    ("admin.company.manage", "", "", "C", ""),
    ("admin.code.manage", "", "", "C", ""),
    ("admin.pipeline.manage", "", "", "C", ""),
)


def _cell(permission: str, cell: str) -> tuple[Grant, ...]:
    match cell:
        case "":
            return ()
        case "O":
            return (Grant(permission, Scope.OWN),)
        case "C":
            return (Grant(permission, Scope.COMPANY),)
        case "S":
            return (Grant(permission, Scope.COMPANY, AccessLevel.SUMMARY),)
        case "O+S":
            return (
                Grant(permission, Scope.OWN),
                Grant(permission, Scope.COMPANY, AccessLevel.SUMMARY),
            )
    raise ValueError(f"권한표 칸 형식 오류: {permission} {cell!r}")


#: 권한 목록의 표 순서(역할 권한 편집표의 행 순서, P6 A-12)
PERMISSION_ORDER: tuple[str, ...] = tuple(row[0] for row in _TABLE)


def _build() -> tuple[frozenset[str], Mapping[RoleCode, tuple[Grant, ...]]]:
    permissions: list[str] = []
    grants: dict[RoleCode, list[Grant]] = {role: [] for role in _COLUMNS}
    for permission, *cells in _TABLE:
        if permission in permissions:
            raise ValueError(f"권한표 중복: {permission}")
        permissions.append(permission)
        for role, cell in zip(_COLUMNS, cells, strict=True):
            grants[role].extend(_cell(permission, cell))
    return frozenset(permissions), {role: tuple(g) for role, g in grants.items()}


#: 전체 권한 목록 (api-conventions §3.2)
PERMISSIONS: frozenset[str]
#: 기본 역할별 권한 (시드 원천)
ROLE_GRANTS: Mapping[RoleCode, tuple[Grant, ...]]
PERMISSIONS, ROLE_GRANTS = _build()


#: 권한의 사람이 읽는 이름(P7-BE-1, PM A안) — 편집표 `label`과 역할 규칙 422·안내 문구가 쓴다. 표시용이며 권한
#: 판단에 쓰지 않는다. 값은 화면 표기(`frontend/src/admin/permissionLabels.ts`)와 글자 그대로 같다. 권한표(`_TABLE`)에
#: 권한을 더하면 여기에도 더한다(빠지면 `tests/admin/test_permission_labels.py`가 실패한다).
PERMISSION_LABELS: Mapping[str, str] = {
    "account.read": "고객 조회·검색",
    "account.create": "고객 생성",
    "account.update": "고객 수정",
    "account.archive": "고객 보관",
    "account.reactivate": "보관 고객 재활성화",
    "account.transfer": "고객 소유자 이관",
    "contact.read": "담당자 조회",
    "contact.create": "담당자 생성",
    "contact.update": "담당자 수정",
    "contact.transfer": "담당자 소유자 이관",
    "contact.deactivate": "담당자 비활성화",
    "contact.reactivate": "담당자 재활성화",
    "lead.read": "Lead 조회",
    "lead.create": "Lead 생성",
    "lead.update": "Lead 수정",
    "lead.transition": "Lead 접촉 시작·적격·부적격 처리",
    "lead.reopen": "부적격 Lead 재개",
    "lead.convert": "Lead 전환",
    "lead.transfer": "Lead 이관",
    "opportunity.read": "영업기회 조회",
    "opportunity.create": "영업기회 생성",
    "opportunity.update": "영업기회 수정",
    "opportunity.change_stage": "진행 단계 이동",
    "opportunity.lose": "실패 처리",
    "opportunity.reopen": "실패한 영업기회 재개",
    "opportunity.transfer": "영업기회 이관",
    "activity.read": "활동 조회",
    "activity.create": "활동 기록",
    "activity.update": "활동 수정",
    "task.read": "Task 조회",
    "task.create": "Task 생성",
    "task.update": "Task 제목·설명 수정",
    "task.complete": "Task 완료",
    "task.cancel": "Task 취소",
    "task.change_due": "Task 기한 변경",
    "task.reassign": "Task 재배정",
    "quotation.read": "견적 조회",
    "quotation.create": "견적 작성·개정",
    "quotation.submit": "견적 승인 요청",
    "quotation.withdraw": "견적 철회",
    "quotation.approve": "견적 승인·반려",
    "quotation.send": "견적 발송 기록",
    "quotation.accept": "고객 수락·거절 기록",
    "quotation.evidence.read": "수락 증빙 참조 조회",
    "catalog.read": "상품 조회",
    "catalog.manage": "상품 생성·수정·활성 전환",
    "report.read": "대시보드 보기",
    "integration.read": "연동 요청 조회",
    "integration.retry": "연동 재시도",
    "integration.mapping.manage": "ERP 매핑 등록·정정",
    "audit.read": "감사 기록 조회",
    "admin.user.manage": "사용자 관리",
    "admin.role.manage": "역할·권한 관리",
    "admin.company.manage": "기업 설정",
    "admin.code.manage": "공통 코드 관리",
    "admin.pipeline.manage": "파이프라인 단계 관리",
}

#: 범위의 사람이 읽는 표기(P7-BE-1) — 사람이 읽는 문구는 모두 이 값을 쓴다(화면 `roles.ts` `SCOPE_LABEL`과 같다).
#: TEAM은 P1이라 표기가 없다.
SCOPE_LABELS: Mapping[Scope, str] = {Scope.OWN: "본인", Scope.COMPANY: "기업 전체"}


def permission_label(permission: str) -> str:
    """권한 표시 이름. 권한 목록에 있는 권한은 모두 이름이 있다(시험으로 보장 — 없으면 KeyError)."""
    return PERMISSION_LABELS[permission]


def check_permission(permission: str) -> str:
    if permission not in PERMISSIONS:
        raise UnknownPermission(f"권한 목록에 없는 권한: {permission!r} (iam.domain.rbac._TABLE)")
    return permission


def parse_scope(value: str) -> Scope:
    """저장·입력 값 → 범위. TEAM(P1)과 알 수 없는 값은 `ScopeNotSupported`."""
    try:
        scope = Scope(value)
    except ValueError:
        raise ScopeNotSupported(f"알 수 없는 범위: {value!r}") from None
    if scope not in SUPPORTED_SCOPES:
        raise ScopeNotSupported(
            f"{scope} 범위는 P1이다(오너 결정 B-4) — OWN·COMPANY만 지정할 수 있다"
        )
    return scope


def validate_grant(grant: Grant) -> Grant:
    check_permission(grant.permission)
    parse_scope(grant.scope)
    if grant.access_level not in (AccessLevel.FULL, AccessLevel.SUMMARY):
        raise ValueError(f"권한 행의 접근 수준은 FULL·SUMMARY만: {grant}")
    return grant


@dataclass(frozen=True)
class Authorization:
    """요청 시점에 DB에서 읽은 현재 membership의 역할·권한 (세션에 복사하지 않는다).

    활성 membership이 아니면 역할·권한이 비어 있다.
    """

    company_id: UUID
    user_id: UUID
    roles: frozenset[str] = frozenset()
    #: 활성 역할 코드 -> 표시 이름(`/auth/me`의 roleRefs용). 비교·해시에 쓰지 않는다
    role_names: Mapping[str, str] = field(default_factory=dict, compare=False)
    grants: tuple[Grant, ...] = ()
    _index: Mapping[str, tuple[Grant, ...]] = field(
        default_factory=dict, init=False, repr=False, compare=False
    )

    def __post_init__(self) -> None:
        index: dict[str, list[Grant]] = {}
        for grant in self.grants:
            parse_scope(grant.scope)  # TEAM(P1)이 저장돼 있으면 여기서 거부
            index.setdefault(grant.permission, []).append(grant)
        object.__setattr__(self, "_index", {k: tuple(v) for k, v in index.items()})

    def has(self, permission: str) -> bool:
        return permission in self._index

    def grants_for(self, permission: str) -> tuple[Grant, ...]:
        return self._index.get(permission, ())


def grants_of_roles(roles: Iterable[RoleCode]) -> tuple[Grant, ...]:
    """기본 역할 묶음의 권한(중복 제거, 표 순서). 여러 역할을 가진 사용자의 기대값 계산용."""
    seen: dict[Grant, None] = {}
    for role in roles:
        seen.update(dict.fromkeys(ROLE_GRANTS[role]))
    return tuple(seen)
