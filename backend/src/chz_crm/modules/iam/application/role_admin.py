"""역할 조회·복사·이름 변경·권한 교체(P6 BE-A2)·비활성화·재활성화·기본값 복원(BE-A3)
(docs/project/tasks/P6-roles-stages.md A-1~A-8·A-11·A-12).

권한은 `admin.role.manage`(호출자 = 명령 실행기의 권한 단계). 규칙은 `domain.role_rules` 한 곳에 있다.

**잠금 (A-11, rules §3.1 `company_membership → role → …`)** — 역할 행 잠금은 이 모듈의 `lock_roles` 한 곳에서 잡는다.
- 권한 교체·이름 변경·비활성화·재활성화·복원: 대상 `role FOR UPDATE`(`lock_for_change`) → 잠근 뒤 요청자 배정·활성
  구성원 배정 수·권한 행을 새로 읽는다.
- 복사: 원본 `role FOR SHARE`(`lock_source`) → 잠근 뒤 원본 상태·권한 행을 새로 읽고 새 역할을 삽입한다. 원본을 바꾸는
  권한 교체(`FOR UPDATE`)와 직렬화된다 — 복사본은 커밋된 원본 값 한 벌을 가진다. T-1: 원본은 갱신하지 않는다.
- 역할 명령은 `company_membership`을 잠그지 않는다(역순 잠금 없음). 역할을 사용자에게 배정하는 쪽은
  `company_membership FOR UPDATE` 뒤 `lock_roles(…, LockMode.SHARE)`를 쓰고 잠근 뒤 활성 여부를 다시 읽는다
  (`rbac_admin.assign_roles` — 사용자 생성·역할 배정의 공통 경로).

**검사 순서 (A-12)**: 권한(403) → 존재(404, 다른 기업 포함) → If-Match(428/412) → 시스템 역할 보호(409) → 자기 역할(409)
→ 입력 규칙(422, 모든 위반 한 번에). 바뀐 것이 없으면 version·감사는 그대로다.

**감사 (A-7)**: `role.create`·`role.rename`·`role.update_permissions`·`role.deactivate`·`role.reactivate`·
`role.restore_defaults`. 권한은 `changes`의 **값**으로만 남긴다
(`{"permissions": [[뺀 것…], [더한 것…]]}`, 항목 `"quotation.send:OWN:FULL"`) — 권한 이름을 키로 쓰면 감사 조회가
`evidence`가 든 키를 가린다. 권한 행은 일괄 교체라 ORM 자동 감지에 맡기지 않는다.

권한은 요청마다 DB에서 읽으므로(`authorization.load_authorization`) 바뀐 권한은 **다음 요청부터** 적용된다(A-6).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from chz_crm.modules.iam.domain import role_rules as rules
from chz_crm.modules.iam.domain.rbac import AccessLevel, Grant, Scope
from chz_crm.modules.iam.infrastructure import identity_repository as repo
from chz_crm.modules.iam.infrastructure.rbac_models import MembershipRole, Role, RolePermission
from chz_crm.shared.audit import AuditContext, record_audit
from chz_crm.shared.errors import ApiError, FieldError
from chz_crm.shared.locking import LockMode, lock_rows
from chz_crm.shared.model import new_id

#: 이름 유일 위반(같은 이름·대소문자만 다른 이름, 0023·0025) — 코드 충돌(`_CODE_CONSTRAINT`, 재시도)과 구분한다
_NAME_CONSTRAINTS = frozenset({"uq_role_company_id_name", "uq_role_company_id_lower_name"})
_CODE_CONSTRAINT = "uq_role_company_id_code"
#: 새 역할 코드가 동시 생성과 겹칠 때 다시 매기는 횟수
_CODE_RETRIES = 5


@dataclass
class RoleView:
    role: Role
    grants: list[Grant]
    #: 이 역할을 가진 **활성** 구성원 수(`GET /admin/roles`와 같은 기준)
    assigned_count: int
    #: 요청한 관리자가 이 역할을 배정받았는가(A-4-1)
    held_by_actor: bool
    rows: list[RolePermission] = field(default_factory=list, repr=False)

    @property
    def facts(self) -> rules.RoleFacts:
        return rules.RoleFacts(
            code=self.role.code,
            is_system=self.role.is_system,
            is_active=self.role.is_active,
            held_by_actor=self.held_by_actor,
        )


# ---------------------------------------------------------------- 오류


def not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "Not Found")


_CONFLICT_DETAIL = {
    rules.SYSTEM_ROLE_PROTECTED: "운영 관리자 역할과 기본 역할의 이름은 바꿀 수 없습니다.",
    rules.SELF_CHANGE_FORBIDDEN: "자신에게 배정된 역할은 바꿀 수 없습니다. 다른 관리자에게 요청해 주세요.",
}


def _conflict(code: str, detail: str | None = None) -> ApiError:
    return ApiError(409, code, "Conflict", detail=detail or _CONFLICT_DETAIL[code])


def _invalid(errors: Sequence[tuple[str, str, str]]) -> ApiError:
    return ApiError(
        422,
        "VALIDATION_ERROR",
        "Validation failed",
        detail=f"{len(errors)}개 항목을 확인해 주세요.",
        errors=[FieldError(field=f, code=c, message=m) for f, c, m in errors],
        next_action="FIX_FIELDS",
    )


_NAME_TAKEN = ("name", "INVALID_VALUE", "같은 이름의 역할이 있습니다. 다른 이름을 입력해 주세요.")


# ---------------------------------------------------------------- 잠금 (A-11 — 역할 행 잠금은 여기 한 곳)


def lock_roles(session: Session, role_ids: Iterable[UUID], mode: LockMode) -> list[Role]:
    """역할 행을 `id` 오름차순으로 잠그고 잠근 뒤의 값으로 돌려준다(없는 id·다른 기업은 빠진다).

    전역 잠금 순서의 `role` 자리(`company_membership` 바로 다음)다. 변경은 `FOR UPDATE`, 역할을 읽고 그 상태에 기대는
    쪽(복사 원본·역할 배정)은 `FOR SHARE`(T-1: 같은 트랜잭션에서 그 행을 갱신하지 않는다)."""
    return lock_rows(session, Role, role_ids, mode)


def _grants_of(session: Session, role_id: UUID) -> tuple[list[RolePermission], list[Grant]]:
    """권한 행과 그 값. 같은 권한 안에서는 범위가 좁은 것부터(OWN → COMPANY, 문서 표의 `O + S` 순서)."""
    rows = sorted(
        session.scalars(
            select(RolePermission)
            .where(RolePermission.role_id == role_id)
            .execution_options(populate_existing=True)
        ),
        key=lambda r: (r.permission, _SCOPE_ORDER.get(r.scope, 9), r.access_level),
    )
    return rows, [Grant(r.permission, Scope(r.scope), AccessLevel(r.access_level)) for r in rows]


_SCOPE_ORDER = {Scope.OWN.value: 0, Scope.COMPANY.value: 1}


def _assigned_count(session: Session, *, company_id: UUID, role_id: UUID) -> int:
    active_ids = repo.active_membership_ids(session, company_id=company_id)
    if not active_ids:
        return 0
    return int(
        session.scalar(
            select(func.count()).where(
                MembershipRole.role_id == role_id, MembershipRole.membership_id.in_(active_ids)
            )
        )
        or 0
    )


def _held_by(session: Session, *, company_id: UUID, role_id: UUID, user_id: UUID) -> bool:
    membership = repo.get_membership(session, company_id=company_id, user_id=user_id)
    if membership is None:
        return False
    return (
        session.scalar(
            select(MembershipRole.id).where(
                MembershipRole.membership_id == membership.id, MembershipRole.role_id == role_id
            )
        )
        is not None
    )


def _view(session: Session, role: Role, *, actor_user_id: UUID) -> RoleView:
    rows, grants = _grants_of(session, role.id)
    return RoleView(
        role=role,
        grants=grants,
        assigned_count=_assigned_count(session, company_id=role.company_id, role_id=role.id),
        held_by_actor=_held_by(
            session, company_id=role.company_id, role_id=role.id, user_id=actor_user_id
        ),
        rows=rows,
    )


# ---------------------------------------------------------------- 조회


def get_view(session: Session, *, role_id: UUID, actor_user_id: UUID) -> RoleView | None:
    """역할 단건(비활성 포함). 없음·다른 기업이면 None(기업 자동 필터)."""
    role = session.scalars(select(Role).where(Role.id == role_id)).one_or_none()
    if role is None:
        return None
    return _view(session, role, actor_user_id=actor_user_id)


def lock_for_change(session: Session, *, role_id: UUID, actor_user_id: UUID) -> RoleView:
    """권한 교체·이름 변경의 데이터 범위: `role FOR UPDATE` → 잠근 뒤 요청자 배정·권한 행을 새로 읽는다. 없으면 404."""
    locked = lock_roles(session, [role_id], LockMode.UPDATE)
    if not locked:
        raise not_found()
    return _view(session, locked[0], actor_user_id=actor_user_id)


# ---------------------------------------------------------------- 복사로 새 역할 (A-2)


def _name_taken(session: Session, name: str, *, except_id: UUID | None) -> bool:
    key = name.casefold()
    return any(
        rules.normalize_name(n).casefold() == key
        for rid, n in session.execute(select(Role.id, Role.name)).all()
        if rid != except_id
    )


def _check_name(
    session: Session, name: str, *, except_id: UUID | None
) -> tuple[str, list[tuple[str, str, str]]]:
    value = rules.normalize_name(name)
    if not value:
        return value, [("name", "REQUIRED", "필수 항목입니다.")]
    if len(value) > rules.NAME_MAX:
        return value, [("name", "TOO_LONG", f"{rules.NAME_MAX}자까지 입력할 수 있습니다.")]
    if _name_taken(session, value, except_id=except_id):
        return value, [_NAME_TAKEN]
    return value, []


def _constraint_of(exc: IntegrityError) -> str | None:
    return getattr(getattr(exc.orig, "diag", None), "constraint_name", None)


def create_copy(
    session: Session, *, name: str, source_role_id: UUID, actor_user_id: UUID
) -> RoleView:
    """원본 역할의 권한을 그대로 복사한 새 역할(`is_system = false`, 코드 `CUSTOM_<n>`). 사용자 배정은 하지 않는다.

    원본: ADMIN이 아닌 **활성** 역할(없음·다른 기업 포함 422 `sourceRoleId`·`INVALID_CHOICE`). 이름: 앞뒤 공백을 자른 뒤
    1~100자, 다른 역할(비활성 포함)과 같으면(대소문자 무시) 422 `name`·`INVALID_VALUE` — 동시 생성은 DB 유일 제약이
    막고 같은 422로 바꾼다. 이름·원본 오류는 한 응답에 모은다."""
    errors: list[tuple[str, str, str]] = []
    source = next(iter(lock_roles(session, [source_role_id], LockMode.SHARE)), None)
    if source is None or rules.copy_block(_facts(source)) is not None:
        errors.append(
            (
                "sourceRoleId",
                "INVALID_CHOICE",
                "복사할 수 없는 역할입니다. 운영 관리자를 뺀 사용 중인 역할을 선택해 주세요.",
            )
        )
    value, name_errors = _check_name(session, name, except_id=None)
    errors[:0] = name_errors
    if errors:
        raise _invalid(errors)
    assert source is not None  # noqa: S101 - 위에서 걸렀다
    _, grants = _grants_of(session, source.id)

    role: Role | None = None
    for _ in range(_CODE_RETRIES):
        codes = session.scalars(select(Role.code).where(Role.code.like("CUSTOM\\_%"))).all()
        candidate = Role(
            id=new_id(),
            code=rules.next_custom_code(codes),
            name=value,
            is_system=False,
            is_active=True,
        )
        try:
            with session.begin_nested():
                session.add(candidate)
                session.flush()
        except IntegrityError as exc:
            constraint = _constraint_of(exc)
            if constraint in _NAME_CONSTRAINTS:  # 같은 이름의 동시 생성·이름 변경이 먼저 커밋됨
                raise _invalid([_NAME_TAKEN]) from None
            if constraint == _CODE_CONSTRAINT:  # 같은 번호를 먼저 커밋한 생성 — 새로 읽어 다음 번호
                continue
            raise
        role = candidate
        break
    if role is None:
        raise RuntimeError("새 역할 코드를 정하지 못했다(동시 생성 경합이 계속됨)")

    for g in grants:
        session.add(
            RolePermission(
                role_id=role.id,
                permission=g.permission,
                scope=g.scope.value,
                access_level=g.access_level.value,
            )
        )
    session.flush()
    record_audit(
        session,
        "role.create",
        entity_id=role.id,
        changes={
            "code": (None, role.code),
            "name": (None, role.name),
            "permissions": ([], sorted(rules.grant_text(g) for g in grants)),
        },
        context=AuditContext(extra={"sourceRoleId": str(source.id), "sourceRoleCode": source.code}),
    )
    return _view(session, role, actor_user_id=actor_user_id)


def _facts(role: Role) -> rules.RoleFacts:
    return rules.RoleFacts(
        code=role.code, is_system=role.is_system, is_active=role.is_active, held_by_actor=False
    )


# ---------------------------------------------------------------- 이름 변경


def rename(session: Session, view: RoleView, name: str) -> bool:
    """새 역할의 이름 변경. 시스템 역할 409 `SYSTEM_ROLE_PROTECTED`, 자기 역할 409 `SELF_CHANGE_FORBIDDEN`(A-4-1),
    이름 규칙 422 `name`. 같은 이름이면 False(version·감사 그대로)."""
    block = rules.rename_block(view.facts)
    if block is not None:
        raise _conflict(block)
    value, errors = _check_name(session, name, except_id=view.role.id)
    if errors:
        raise _invalid(errors)
    old = view.role.name
    if value == old:
        return False
    view.role.name = value
    try:
        with session.begin_nested():
            session.flush()
    except IntegrityError as exc:
        if _constraint_of(exc) in _NAME_CONSTRAINTS:
            raise _invalid([_NAME_TAKEN]) from None
        raise
    record_audit(session, "role.rename", entity_id=view.role.id, changes={"name": (old, value)})
    return True


# ---------------------------------------------------------------- 권한 교체 (A-3~A-5)


def replace_permissions(
    session: Session, view: RoleView, requested: Sequence[tuple[str, str]]
) -> bool:
    """권한 전체 교체(고정 권한 `account.read`·`contact.read`는 기존 값 유지). 바뀐 것이 없으면 False.

    ADMIN 409 `SYSTEM_ROLE_PROTECTED` → 자기 역할 409 `SELF_CHANGE_FORBIDDEN` → 규칙 422(모든 위반 한 번에)."""
    block = rules.update_permissions_block(view.facts)
    if block is not None:
        raise _conflict(
            block,
            "운영 관리자 역할의 권한은 바꿀 수 없습니다."
            if block == rules.SYSTEM_ROLE_PROTECTED
            else None,
        )
    replacement, violations = rules.check_replacement(requested, view.grants)
    if replacement is None:
        raise _invalid([(v.field, v.code, v.message) for v in violations])
    return _replace_rows(session, view, list(replacement.grants), "role.update_permissions")


def _replace_rows(session: Session, view: RoleView, target: list[Grant], action: str) -> bool:
    """권한 행을 `target`으로 맞춘다(차이만 삭제·추가). 바뀌면 version을 올리고 감사 `action`
    (`{"permissions": [[뺀 것…], [더한 것…]]}`)을 남긴다. 바뀐 것이 없으면 False."""
    wanted = set(target)
    by_grant = dict(zip(view.grants, view.rows, strict=True))
    removed = [g for g in view.grants if g not in wanted]
    added = [g for g in target if g not in by_grant]
    if not removed and not added:
        return False
    if removed:
        session.execute(
            delete(RolePermission)
            .where(RolePermission.id.in_([by_grant[g].id for g in removed]))
            .execution_options(synchronize_session=False)
        )
        for g in removed:
            session.expunge(by_grant[g])
    for g in added:
        session.add(
            RolePermission(
                role_id=view.role.id,
                permission=g.permission,
                scope=g.scope.value,
                access_level=g.access_level.value,
            )
        )
    _touch(view.role)
    session.flush()
    record_audit(
        session,
        action,
        entity_id=view.role.id,
        changes={
            "permissions": (
                sorted(rules.grant_text(g) for g in removed),
                sorted(rules.grant_text(g) for g in added),
            )
        },
    )
    view.rows, view.grants = _grants_of(session, view.role.id)
    return True


# ---------------------------------------------------------------- 상태·기본값 복원 (P6 BE-A3, A-2·A-8)

_STATE_DETAIL = {
    ("deactivate", rules.SYSTEM_ROLE_PROTECTED): "운영 관리자 역할과 기본 역할은 끌 수 없습니다.",
    ("deactivate", rules.INVALID_STATE_TRANSITION): "이미 사용하지 않는 역할입니다.",
    (
        "reactivate",
        rules.SYSTEM_ROLE_PROTECTED,
    ): "운영 관리자 역할과 기본 역할은 항상 사용 중입니다.",
    ("reactivate", rules.INVALID_STATE_TRANSITION): "이미 사용 중인 역할입니다.",
    ("restore", rules.SYSTEM_ROLE_PROTECTED): "운영 관리자 역할의 권한은 바꿀 수 없습니다.",
    ("restore", rules.INVALID_STATE_TRANSITION): "새 역할에는 기본값이 없습니다.",
}


def _state_conflict(kind: str, code: str) -> ApiError:
    if code == rules.SELF_CHANGE_FORBIDDEN:
        return _conflict(code)
    return ApiError(
        409,
        code,
        "Conflict",
        detail=_STATE_DETAIL[(kind, code)],
        next_action="RELOAD" if code == rules.INVALID_STATE_TRANSITION else None,
    )


def role_in_use(assigned_count: int) -> ApiError:
    """409 `ROLE_IN_USE` + 확장 멤버 `assignedCount`(활성 구성원 수 — 이름·이메일은 주지 않는다)."""
    return ApiError(
        409,
        rules.ROLE_IN_USE,
        "Conflict",
        detail=(
            f"이 역할을 쓰는 사용자가 {assigned_count}명 있습니다. "
            "먼저 그 사용자들의 역할을 바꾼 뒤 다시 시도해 주세요."
        ),
        extensions={"assignedCount": assigned_count},
    )


def deactivate(session: Session, view: RoleView) -> None:
    """새 역할 끄기(A-2). `view`는 `lock_for_change`(role `FOR UPDATE`) 뒤 값 — 배정 수도 잠근 뒤 새로 센 것이다.

    역할 배정은 `company_membership FOR UPDATE` → `role FOR SHARE` 뒤 `is_active`를 다시 읽으므로, 이 잠금이 먼저면
    배정이 기다렸다가 422로, 배정이 먼저면 이쪽이 기다렸다가(커밋된 배정을 세어) 409 `ROLE_IN_USE`로 끝난다."""
    block = rules.deactivate_block(view.facts, view.assigned_count)
    if block == rules.ROLE_IN_USE:
        raise role_in_use(view.assigned_count)
    if block is not None:
        raise _state_conflict("deactivate", block)
    view.role.is_active = False
    session.flush()
    record_audit(
        session, "role.deactivate", entity_id=view.role.id, changes={"isActive": (True, False)}
    )


def reactivate(session: Session, view: RoleView) -> None:
    """꺼진 새 역할 다시 켜기. 이름은 꺼진 역할 것도 유일(대소문자 무시)이라 이름 충돌은 생기지 않는다."""
    block = rules.reactivate_block(view.facts)
    if block is not None:
        raise _state_conflict("reactivate", block)
    view.role.is_active = True
    session.flush()
    record_audit(
        session, "role.reactivate", entity_id=view.role.id, changes={"isActive": (False, True)}
    )


def restore_defaults(session: Session, view: RoleView) -> bool:
    """시스템 역할 3종(ADMIN 제외)을 시드 기본 권한표(`ROLE_GRANTS`)로 되돌린다(A-8). 이미 기본값이면 False
    (version·감사 그대로). 기본표는 A-3~A-5 규칙을 모두 만족한다(시험 `test_default_tables_…`)."""
    block = rules.restore_defaults_block(view.facts)
    if block is not None:
        raise _state_conflict("restore", block)
    defaults = rules.defaults_of(view.facts)
    assert defaults is not None  # noqa: S101 - restore_defaults_block가 걸렀다
    return _replace_rows(session, view, list(defaults), "role.restore_defaults")


def _touch(role: Role) -> None:
    """권한 행만 바뀌어도 `role.version`이 오르게 역할 행을 갱신 대상으로 표시한다(A-11, `admin_users._touch` 방식)."""
    role.updated_at = role.updated_at
    flag_modified(role, "updated_at")
