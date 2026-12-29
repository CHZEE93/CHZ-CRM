"""역할 권한 수정 규칙 (P6 BE-A2, docs/project/tasks/P6-roles-stages.md A-1·A-3~A-5). 순수 함수 — DB 없음.

- **부여 가능한 권한**(A-3) = 권한 목록(api §3.2) − `admin.*` − `audit.read`. 범위 TEAM(P1)은 제외.
- **고정 권한**(A-5-1, DE 확정): `account.read`·`contact.read`는 접근 수준·범위 모두 바꿀 수 없다. 권한 교체 요청에
  넣으면 거부하고, 서버가 그 역할의 기존 값을 그대로 둔다(복사한 역할은 원본 값을 가진다).
- 나머지 권한은 FULL만(A-5-2). 범위는 OWN·COMPANY(A-5-3). 회사 단위로만 뜻이 있는 `catalog.*`·`integration.*`는
  COMPANY만(A-5-5).
- **행위 범위 ≤ 조회 범위**(A-5-4): 행위 권한은 같은 리소스(첫 마디)의 `.read`를 **FULL로** 가진 범위까지만 줄 수
  있다. 조회가 없거나 요약뿐이면 줄 수 없다. `report.read`의 짝은 `opportunity.read`이고 **같은 범위**여야 한다.
  판정은 교체 **뒤**의 권한 집합(고정 권한 포함)으로 한다.
- `task.read`·`activity.read`는 `lead.read`·`opportunity.read`가 **모두 FULL**일 때만, 둘 중 좁은 범위 이하로(P6 BE-A3 —
  Task·활동 응답이 연결된 Lead·영업기회 이름을 싣는다). 묶음은 연쇄로 본다(`task.update` → `task.read` → 두 조회).
- `quotation.read`는 `opportunity.read`가 FULL일 때만 그 범위 이하로, `quotation.evidence.read`는 `opportunity.read`·
  `quotation.read` 모두에 묶인다(P6 BE-A3, Architect 판정 — 견적 응답이 영업기회 번호·이름·상태를 싣는다).
- 위반은 422 `errors[].code` `PERMISSION_NOT_ASSIGNABLE`, 목록에 없는 권한 문자열은 `INVALID_CHOICE`(A-4-2),
  같은 권한을 두 번 보내면 `INVALID_VALUE`. 필드 경로는 `permissions[n]`이고 **모든 위반을 한 번에** 돌려준다.
- 시스템 관리자 역할(ADMIN)은 이름·권한 모두 바꿀 수 없다(A-1, 409 `SYSTEM_ROLE_PROTECTED`). 시스템 역할 4종은
  이름을 바꿀 수 없다(A-12 `PATCH`는 새 역할만).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Literal

from chz_crm.modules.iam.domain.rbac import (
    PERMISSION_ORDER,
    PERMISSIONS,
    ROLE_GRANTS,
    SCOPE_LABELS,
    AccessLevel,
    Grant,
    RoleCode,
    Scope,
    permission_label,
)

PERMISSION_NOT_ASSIGNABLE = "PERMISSION_NOT_ASSIGNABLE"
SYSTEM_ROLE_PROTECTED = "SYSTEM_ROLE_PROTECTED"
SELF_CHANGE_FORBIDDEN = "SELF_CHANGE_FORBIDDEN"
INVALID_STATE_TRANSITION = "INVALID_STATE_TRANSITION"
#: 활성 구성원에게 배정된 역할의 비활성화(A-2, P6 BE-A3). 확장 멤버 `assignedCount`
ROLE_IN_USE = "ROLE_IN_USE"

#: 역할 이름(새 역할·이름 변경): 앞뒤 공백을 자른 뒤 1~NAME_MAX자 (DB `role.name varchar(100)`)
NAME_MAX = 100

#: 다른 역할에 줄 수 없는 권한(A-3): 관리자를 만드는 길·전사 감사 조회
NOT_ASSIGNABLE: frozenset[str] = frozenset(
    p for p in PERMISSIONS if p.startswith("admin.") or p == "audit.read"
)
#: 접근 수준·범위를 바꿀 수 없는 권한(A-5-1, DE 확정 — 고객 공개 범위 D-11)
FIXED: frozenset[str] = frozenset({"account.read", "contact.read"})
#: COMPANY 범위만 뜻이 있는 권한(A-5-5)
_COMPANY_ONLY_RESOURCES: frozenset[str] = frozenset({"catalog", "integration"})
#: 짝 조회와 같은 범위로 저장해야 하는 권한 → 짝(A-5-4)
_SAME_SCOPE_PAIR: Mapping[str, str] = {"report.read": "opportunity.read"}

_RANK: Mapping[Scope, int] = {Scope.OWN: 0, Scope.COMPANY: 1}


def is_editable(permission: str) -> bool:
    """권한 교체 요청에 넣을 수 있는 권한인가(역할 단위 잠금은 별도 — `role_block`)."""
    return permission in PERMISSIONS and permission not in NOT_ASSIGNABLE | FIXED


def allowed_scopes(permission: str) -> tuple[Scope, ...]:
    """그 권한에 줄 수 있는 범위(편집표 `allowedScopes`). 편집할 수 없는 권한은 빈 값."""
    if not is_editable(permission):
        return ()
    if permission.split(".", 1)[0] in _COMPANY_ONLY_RESOURCES:
        return (Scope.COMPANY,)
    return (Scope.OWN, Scope.COMPANY)


def read_pair(permission: str) -> str | None:
    """행위 범위의 상한이 되는 조회 권한(첫 마디 리소스의 `.read`). 조회 권한 자신이면 None."""
    if permission in _SAME_SCOPE_PAIR:
        return _SAME_SCOPE_PAIR[permission]
    pair = f"{permission.split('.', 1)[0]}.read"
    return None if pair == permission else pair


#: 편집할 수 없는 권한의 화면 문구(편집표 `lockedMessage`) — 422 위반 문구가 이 문장으로 시작한다
NOT_ASSIGNABLE_MESSAGE = "관리자 권한과 감사 기록 조회 권한은 다른 역할에 줄 수 없습니다."
FIXED_MESSAGE = "고객·담당자 조회 권한은 바꿀 수 없습니다."
#: 고정 권한을 보냈을 때 422 문구 = 화면 문구 + API 설명(보내지 않으면 서버가 지금 값을 둔다)
FIXED_VIOLATION_MESSAGE = f"{FIXED_MESSAGE} 보내지 않으면 지금 값을 유지합니다."

#: 편집표 `scopeBoundMode`: 묶는 조회 권한의 FULL 범위 **이하**로만(`AT_MOST`) / **같은** 범위로만(`SAME`)
BoundMode = Literal["AT_MOST", "SAME"]


def locked_message(permission: str) -> str | None:
    """권한 목록에 있지만 편집할 수 없는 권한의 화면 문구(편집표 `lockedMessage`). 편집할 수 있으면 None.
    422 문구(`locked_violation_message`)는 이 문장으로 시작한다."""
    if permission in NOT_ASSIGNABLE:
        return NOT_ASSIGNABLE_MESSAGE
    if permission in FIXED:
        return FIXED_MESSAGE
    return None


def locked_violation_message(permission: str) -> str | None:
    """편집할 수 없는 권한을 보냈을 때 422 문구. 편집할 수 있으면 None."""
    if permission in FIXED:
        return FIXED_VIOLATION_MESSAGE
    return locked_message(permission)


#: 편집표 `notice`(P6 BE-A3, PM 결정): 묶지 않았지만 부여 전에 알아야 할 노출 범위 안내. 화면이 권한 이름으로 문구를
#: 고르지 않게 서버가 행마다 내린다.
INTEGRATION_READ_NOTICE = (
    f"{SCOPE_LABELS[Scope.COMPANY]} 연동 요청의 견적 내용(고객, 금액, 단가)이 보입니다."
)
_NOTICES: Mapping[str, str] = {"integration.read": INTEGRATION_READ_NOTICE}


def notice(permission: str) -> str | None:
    """편집표 행의 안내 문구(`notice`). 안내가 없는 권한은 None."""
    return _NOTICES.get(permission)


#: 다른 리소스의 조회 권한에 묶이는 조회 권한(P6 BE-A3, Architect 판정): 응답이 연결된 레코드의 이름·번호·금액을
#: 싣는다 — 묶는 조회가 **모두 FULL**일 때만, 그중 좁은 범위 이하로 줄 수 있다. 행위 권한(`task.update`·
#: `quotation.send` 등)은 지금처럼 같은 리소스의 `.read`에 묶이므로 연쇄로 함께 따라온다.
#: - Task·활동: 연결된 Lead·영업기회 이름.
#: - 견적·견적 증빙: 영업기회 번호·이름·상태(A-5 보강). 증빙은 기존 `quotation.read` 묶음도 유지한다.
_MULTI_BOUND: Mapping[str, tuple[str, ...]] = {
    "task.read": ("lead.read", "opportunity.read"),
    "activity.read": ("lead.read", "opportunity.read"),
    "quotation.read": ("opportunity.read",),
    "quotation.evidence.read": ("opportunity.read", "quotation.read"),
}


def scope_bound(permission: str) -> tuple[tuple[str, ...], BoundMode] | None:
    """편집표 `scopeBoundBy`(배열)·`scopeBoundMode`(A-5-4): 이 권한의 범위를 묶는 조회 권한들과 방식.

    묶는 조회 권한이 하나라도 그 역할에 FULL로 없으면 이 권한은 줄 수 없다. 범위의 상한은 그중 가장 좁은 것이다
    (`AT_MOST`), `SAME`은 그 범위와 같아야 한다. 편집할 수 없는 권한·묶이지 않은 조회 권한은 None.
    `check_replacement`가 같은 함수를 쓴다(규칙 한 곳)."""
    if not is_editable(permission):
        return None
    if permission in _MULTI_BOUND:
        return _MULTI_BOUND[permission], "AT_MOST"
    pair = read_pair(permission)
    if pair is None:
        return None
    return (pair,), ("SAME" if permission in _SAME_SCOPE_PAIR else "AT_MOST")


# ---------------------------------------------------------------- 역할 단위 잠금 (A-1·A-4)


@dataclass(frozen=True)
class RoleFacts:
    code: str
    is_system: bool
    is_active: bool
    #: 요청한 관리자가 이 역할을 배정받았는가
    held_by_actor: bool


def update_permissions_block(role: RoleFacts) -> str | None:
    """권한 교체 불가 사유(409 코드). 검사 순서: 시스템 관리자 역할 → 자기 역할(A-12)."""
    if role.code == RoleCode.ADMIN.value:
        return SYSTEM_ROLE_PROTECTED
    if role.held_by_actor:
        return SELF_CHANGE_FORBIDDEN
    return None


def rename_block(role: RoleFacts) -> str | None:
    """이름 변경 불가 사유(409 코드). 시스템 역할 4종 → 자기 역할(A-4-1 "배정받은 역할은 수정 불가")."""
    if role.is_system:
        return SYSTEM_ROLE_PROTECTED
    if role.held_by_actor:
        return SELF_CHANGE_FORBIDDEN
    return None


def deactivate_block(role: RoleFacts, assigned_count: int) -> str | None:
    """비활성화 불가 사유(409 코드, A-2·A-12). 시스템 역할 4종 → 자기 역할(A-4-1) → 이미 꺼짐 → 활성 구성원 배정
    (`ROLE_IN_USE`, 비활성 구성원만 가진 역할은 끌 수 있다). `assigned_count`는 `role FOR UPDATE` 뒤에 센 값."""
    if role.is_system:
        return SYSTEM_ROLE_PROTECTED
    if role.held_by_actor:
        return SELF_CHANGE_FORBIDDEN
    if not role.is_active:
        return INVALID_STATE_TRANSITION
    if assigned_count > 0:
        return ROLE_IN_USE
    return None


def reactivate_block(role: RoleFacts) -> str | None:
    """재활성화 불가 사유. 시스템 역할 4종(항상 활성) → 자기 역할(꺼진 역할을 가진 관리자가 스스로 켜면 권한이
    생긴다 — A-4) → 이미 사용 중."""
    if role.is_system:
        return SYSTEM_ROLE_PROTECTED
    if role.held_by_actor:
        return SELF_CHANGE_FORBIDDEN
    if role.is_active:
        return INVALID_STATE_TRANSITION
    return None


def has_defaults(role: RoleFacts) -> bool:
    """기본값 복원 대상(A-8): ADMIN을 뺀 시스템 역할 3종. 새 역할은 기본값이 없다(`availableActions`에서 뺀다)."""
    return role.is_system and role.code != RoleCode.ADMIN.value


def defaults_of(role: RoleFacts) -> tuple[Grant, ...] | None:
    """기본값 복원이 저장하는 표(시드 기본 권한표 `ROLE_GRANTS`). 복원 대상이 아니면(새 역할·ADMIN) None.
    `restore_defaults`와 편집표 `defaultGrants`가 같은 함수를 쓴다."""
    if not has_defaults(role):
        return None
    return ROLE_GRANTS[RoleCode(role.code)]


def restore_defaults_block(role: RoleFacts) -> str | None:
    """기본값 복원 불가 사유. ADMIN → 새 역할(기본값 없음 `INVALID_STATE_TRANSITION`) → 자기 역할.
    역할 종류로 정해지는 사유를 행위자에 따른 사유보다 먼저 본다(새 역할에는 이 항목이 없다)."""
    if role.code == RoleCode.ADMIN.value:
        return SYSTEM_ROLE_PROTECTED
    if not has_defaults(role):
        return INVALID_STATE_TRANSITION
    if role.held_by_actor:
        return SELF_CHANGE_FORBIDDEN
    return None


def copy_block(role: RoleFacts) -> str | None:
    """복사 원본이 될 수 없는 사유(`availableActions` 사유). 실제 요청은 422 `sourceRoleId`·`INVALID_CHOICE`."""
    if role.code == RoleCode.ADMIN.value:
        return SYSTEM_ROLE_PROTECTED
    if not role.is_active:
        return INVALID_STATE_TRANSITION
    return None


# ---------------------------------------------------------------- 권한 교체 검증 (A-3~A-5)


@dataclass(frozen=True)
class Violation:
    index: int
    code: str
    message: str

    @property
    def field(self) -> str:
        return f"permissions[{self.index}]"


@dataclass(frozen=True)
class Replacement:
    """검증을 통과한 교체 결과: 저장할 권한 행 전체(고정 권한의 기존 값 포함)."""

    grants: tuple[Grant, ...]


def _full_scope(grants: Iterable[Grant], permission: str) -> Scope | None:
    """`permission`을 FULL로 가진 가장 넓은 범위."""
    best: Scope | None = None
    for g in grants:
        if g.permission == permission and g.access_level is AccessLevel.FULL:
            if best is None or _RANK[g.scope] > _RANK[best]:
                best = g.scope
    return best


def effective_scope(grants: Sequence[Grant], permission: str) -> Scope | None:
    """`permission`을 실제로 쓸 수 있는 가장 넓은 범위: FULL 범위를 그 권한을 묶는 조회들의 실제 범위로 줄인 값
    (연쇄 — `task.update` → `task.read` → `lead.read`·`opportunity.read`). 묶는 조회 하나라도 없으면 None."""
    scope = _full_scope(grants, permission)
    bound = scope_bound(permission)
    if scope is None or bound is None:
        return scope
    for pair in bound[0]:
        limit = effective_scope(grants, pair)
        if limit is None:
            return None
        if _RANK[limit] < _RANK[scope]:
            scope = limit
    return scope


#: COMPANY만 줄 수 있는 권한(A-5-5)에 OWN을 보냈을 때 422 문구
COMPANY_ONLY_MESSAGE = f"이 권한은 {SCOPE_LABELS[Scope.COMPANY]} 범위로만 줄 수 있습니다."


def permission_names(permissions: Iterable[str]) -> str:
    """사람이 읽는 문구 안의 권한 나열(P7-BE-1): 표시 이름을 작은따옴표로 감싸 `, `로 잇는다 — 화면
    (`roleText.ts` `names`)과 같은 모양. 권한 코드는 문구에 넣지 않는다(코드는 `field`·편집표에 있다)."""
    return ", ".join(f"'{permission_label(p)}'" for p in permissions)


def _bound_violation(after: Sequence[Grant], grant: Grant) -> str | None:
    """A-5-4: 묶는 조회(들)의 실제 범위로 판정한 위반 문구. 묶는 조회 자신이 위반이면(연쇄) 그 줄어든 범위로 본다 —
    한 요청에서 조회와 그 행위가 함께 넓으면 **둘 다** 위반으로 나온다(모든 위반 한 번에)."""
    bound = scope_bound(grant.permission)
    if bound is None:
        return None
    pairs, mode = bound
    names = permission_names(pairs)
    limits = [effective_scope(after, p) for p in pairs]
    if any(limit is None for limit in limits):
        if len(pairs) > 1:
            return f"{names} 권한(전체 보기)이 모두 있어야 이 권한을 줄 수 있습니다."
        return f"{names} 권한(전체 보기)이 없어 이 권한을 줄 수 없습니다."
    limit = min((s for s in limits if s is not None), key=lambda s: _RANK[s])
    label = SCOPE_LABELS[limit]
    if mode == "SAME":
        if grant.scope is not limit:
            return f"{names} 권한과 같은 범위({label})로만 줄 수 있습니다."
        return None
    if _RANK[grant.scope] > _RANK[limit]:
        if len(pairs) > 1:
            return f"{names} 권한의 범위 중 좁은 쪽({label})보다 넓게 줄 수 없습니다."
        return f"{names} 권한의 범위({label})보다 넓게 줄 수 없습니다."
    return None


def _item_violation(permission: str, scope: str) -> tuple[str, str] | None:
    if permission not in PERMISSIONS:
        return ("INVALID_CHOICE", "권한 목록에 없는 권한입니다.")
    locked = locked_violation_message(permission)
    if locked is not None:
        return (PERMISSION_NOT_ASSIGNABLE, locked)
    if scope == Scope.TEAM.value:
        return (PERMISSION_NOT_ASSIGNABLE, "팀 범위(TEAM)는 아직 지원하지 않습니다.")
    if Scope(scope) not in allowed_scopes(permission):
        return (PERMISSION_NOT_ASSIGNABLE, COMPANY_ONLY_MESSAGE)
    return None


def check_replacement(
    requested: Sequence[tuple[str, str]], current: Iterable[Grant]
) -> tuple[Replacement | None, list[Violation]]:
    """`requested` = 요청 순서의 (권한, 범위 문자열). `current` = 그 역할의 지금 권한 행.

    위반이 하나라도 있으면 `(None, 위반 전부)`. 없으면 `(교체 결과, [])`. 범위 문자열은 스키마가 OWN·TEAM·COMPANY로
    이미 제한했다(그 밖은 422 `INVALID_CHOICE`)."""
    violations: list[Violation] = []
    seen: set[str] = set()
    accepted: list[tuple[int, Grant]] = []
    for i, (permission, scope) in enumerate(requested):
        item = _item_violation(permission, scope)
        if item is not None:
            violations.append(Violation(i, *item))
            continue
        if permission in seen:
            violations.append(Violation(i, "INVALID_VALUE", "같은 권한을 두 번 보냈습니다."))
            continue
        seen.add(permission)
        accepted.append((i, Grant(permission, Scope(scope), AccessLevel.FULL)))

    fixed = tuple(g for g in current if g.permission in FIXED)
    after = (*fixed, *(g for _, g in accepted))
    for i, grant in accepted:
        message = _bound_violation(after, grant)
        if message is not None:
            violations.append(Violation(i, PERMISSION_NOT_ASSIGNABLE, message))
    if violations:
        violations.sort(key=lambda v: v.index)
        return None, violations
    order = {p: n for n, p in enumerate(PERMISSION_ORDER)}
    grants = sorted(
        after, key=lambda g: (order.get(g.permission, len(order)), g.scope, g.access_level)
    )
    return Replacement(tuple(grants)), []


def grant_text(grant: Grant) -> str:
    """감사 `changes`의 값 표기(A-7): `"quotation.send:OWN:FULL"`. 권한 이름을 키로 쓰지 않는다(감사 조회 가림)."""
    return f"{grant.permission}:{grant.scope.value}:{grant.access_level.value}"


def normalize_name(name: str) -> str:
    return name.strip()


_CUSTOM_PREFIX = "CUSTOM_"


def next_custom_code(codes: Iterable[str]) -> str:
    """새 역할 코드 `CUSTOM_<n>`(A-2): 그 기업의 `CUSTOM_<정수>` 최댓값 + 1
    (비활성 포함, 삭제가 없어 다시 쓰이지 않는다).
    숫자가 아닌 꼬리의 코드는 세지 않는다."""
    numbers = [int(m.group(1)) for c in codes if (m := _CUSTOM_CODE.fullmatch(c))]
    return f"{_CUSTOM_PREFIX}{max(numbers, default=0) + 1}"


_CUSTOM_CODE = re.compile(r"CUSTOM_([0-9]{1,9})")
