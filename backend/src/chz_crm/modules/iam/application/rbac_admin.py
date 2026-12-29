"""역할 시드·역할 배정·소유자 지정 검사 (F-05).

- `seed_company_roles`: 기업 생성 시드(`provisioning.ROLE_SEEDERS`). 기본 역할 4종과 권한표(`domain.rbac`)를
  그 기업에 복사한다. 멱등 — 없는 역할은 권한까지 만들고, **이미 있는 역할은 고치지 않는다**(관리자가 수정한
  이름·권한이 재실행으로 되살아나지 않게, P6 A-9). 예외: ADMIN은 빠진 권한 행만 채운다. 시드 경로
  (`crm_owner` + 기업 컨텍스트) 전용.
- `assign_roles`: membership의 역할을 바꾼다(호출하는 쪽 트랜잭션). 바뀌면 그 membership 세션을 즉시 무효화한다
  (`revoke_membership_sessions`, `ROLES_CHANGED`). 권한은 요청마다 다시 읽으므로 세션에 남은 권한은 없다.
- `grant_role_on_seed`: 시드 경로에서 역할 하나를 붙인다(최초 관리자 ADMIN).
- `lock_assignable_member`: 소유자 지정·이관·담당자 배정 대상 검사. 같은 기업의 **활성** membership만
  허용하고, 그 행을 `FOR SHARE`로 잠가 커밋까지 비활성화(`FOR UPDATE`)와 직렬화한다(rules §3.2).
  아니면 409 `INACTIVE_ASSIGNEE` — 없는 사용자·다른 기업 사용자·비활성 사용자를 구분하지 않는다(존재 노출 방지).
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime
from uuid import UUID

from sqlalchemy import Connection, delete, func, select
from sqlalchemy.orm import Session

from chz_crm.modules.iam.application import role_admin
from chz_crm.modules.iam.application.authorization import (
    TRANSFER_TARGET_PERMISSIONS,
    owner_read_permissions,
    transfer_eligible_membership_ids,
)
from chz_crm.modules.iam.domain.rbac import (
    ROLE_GRANTS,
    ROLE_NAMES,
    RoleCode,
    role_sort_key,
    validate_grant,
)
from chz_crm.modules.iam.infrastructure import identity_repository as repo
from chz_crm.modules.iam.infrastructure.models import ACTIVE
from chz_crm.modules.iam.infrastructure.rbac_models import MembershipRole, Role, RolePermission
from chz_crm.modules.iam.public import RevokeReason, revoke_membership_sessions
from chz_crm.shared.errors import ApiError
from chz_crm.shared.locking import LockMode, lock_row, lock_rows
from chz_crm.shared.migration_ops import assume_owner_role
from chz_crm.shared.tenancy import set_db_company_context

INACTIVE_ASSIGNEE = "INACTIVE_ASSIGNEE"


class UnknownMembership(LookupError):
    """그 기업에 membership이 없다."""


class UnknownRoleCodes(LookupError):
    """그 기업에 없거나 꺼진 역할 코드를 배정하려 했다. 호출하는 쪽이 422 `roles`·`INVALID_CHOICE`로 바꾼다."""

    def __init__(self, codes: Sequence[str]) -> None:
        super().__init__(f"없거나 꺼진 역할: {list(codes)}")
        self.codes = tuple(codes)


def invalid_role_codes(session: Session, codes: Iterable[str]) -> list[str]:
    """`codes` 중 이 기업에 없거나 꺼진 역할 코드(코드 순). 읽기만 한다 — 422를 만들기 전 검사용."""
    wanted = {str(c) for c in codes}
    active = set(
        session.scalars(select(Role.code).where(Role.code.in_(wanted), Role.is_active.is_(True)))
    )
    return sorted(wanted - active)


# ---------------------------------------------------------------- 시드 (crm_owner + 기업 컨텍스트)


def _audit(company_id: UUID, actor_user_id: UUID, now: datetime) -> dict[str, object]:
    return {
        "company_id": company_id,
        "created_at": now,
        "updated_at": now,
        "created_by": actor_user_id,
        "updated_by": actor_user_id,
    }


def seed_company_roles(
    conn: Connection, *, company_id: UUID, actor_user_id: UUID, now: datetime
) -> None:
    assume_owner_role(conn)
    set_db_company_context(conn, company_id)
    session = Session(bind=conn)
    audit = _audit(company_id, actor_user_id, now)
    roles = {r.code: r for r in session.scalars(select(Role).where(Role.company_id == company_id))}
    for code in RoleCode:
        role = roles.get(code.value)
        if role is None:
            role = Role(code=code.value, name=ROLE_NAMES[code], is_system=True, **audit)
            session.add(role)
            session.flush()
        elif code is not RoleCode.ADMIN:
            # 이미 있는 역할은 관리자가 고친 것일 수 있다 — 이름·권한 모두 덮지 않는다(P6 A-9).
            # ADMIN만 예외: 수정할 수 없는 역할이라 빠진 행만 채운다(새 `admin.*` 권한을 받는 유일한 길).
            continue
        existing = {
            (p.permission, p.scope)
            for p in session.scalars(
                select(RolePermission).where(
                    RolePermission.company_id == company_id, RolePermission.role_id == role.id
                )
            )
        }
        for grant in ROLE_GRANTS[code]:
            validate_grant(grant)  # TEAM(P1)·목록 밖 권한은 시드하지 않는다
            if (grant.permission, grant.scope.value) in existing:
                continue
            session.add(
                RolePermission(
                    role_id=role.id,
                    permission=grant.permission,
                    scope=grant.scope.value,
                    access_level=grant.access_level.value,
                    **audit,
                )
            )
    session.flush()
    session.close()


def grant_role_on_seed(
    conn: Connection,
    *,
    company_id: UUID,
    user_id: UUID,
    role: RoleCode,
    actor_user_id: UUID,
    now: datetime,
) -> None:
    """시드 경로: 기업의 역할을 시드(멱등)한 뒤 그 사용자 membership에 역할 하나를 붙인다(이미 있으면 그대로)."""
    seed_company_roles(conn, company_id=company_id, actor_user_id=actor_user_id, now=now)
    session = Session(bind=conn)
    membership = repo.get_membership(session, company_id=company_id, user_id=user_id)
    if membership is None:
        raise UnknownMembership(f"membership 없음: company={company_id} user={user_id}")
    role_row = session.scalars(
        select(Role).where(Role.company_id == company_id, Role.code == role.value)
    ).one()
    has = session.scalars(
        select(MembershipRole).where(
            MembershipRole.company_id == company_id,
            MembershipRole.membership_id == membership.id,
            MembershipRole.role_id == role_row.id,
        )
    ).one_or_none()
    if has is None:
        session.add(
            MembershipRole(
                membership_id=membership.id,
                role_id=role_row.id,
                **_audit(company_id, actor_user_id, now),
            )
        )
    session.flush()
    session.close()


# ---------------------------------------------------------------- 역할 배정 (업무 트랜잭션)


def assign_roles(
    session: Session,
    *,
    company_id: UUID,
    user_id: UUID,
    roles: Iterable[str],
    now: datetime,
) -> bool:
    """membership의 역할을 `roles`(역할 코드 문자열)로 바꾼다. 바뀌었으면 그 membership 세션을 모두 무효화하고 True.

    `company_membership`을 `FOR UPDATE`로 잠근다(rules §3.1 잠금 순서 첫 자리, 비활성화와 같은 잠금). 잠금은
    `identity_repository.lock_membership`(`locking.lock_row`)로 잡아 잠금 순서 추적기에 남긴다 — 같은 트랜잭션에서
    이미 같은 행을 잡았으면(`admin_users.lock_row`) 추적기는 새 잠금으로 세지 않는다.
    그 기업의 **활성 역할**만 배정할 수 있다(시스템 역할 4종·새 역할). 없는 코드·꺼진 역할은 `UnknownRoleCodes`.
    감사 컬럼은 Unit of Work가 채운다.
    """
    wanted = {str(r) for r in roles}
    membership = repo.lock_membership(session, company_id=company_id, user_id=user_id)
    if membership is None:
        raise UnknownMembership(f"membership 없음: company={company_id} user={user_id}")
    # 잠금 순서 company_membership → role(P6 A-11): 줄 역할을 `FOR SHARE`로 잡고 **잠근 뒤의 값**으로 활성 여부를
    # 판정한다. 역할 비활성화(`role FOR UPDATE`)가 먼저면 그 커밋을 기다렸다가 꺼진 역할로 거부하고, 이쪽이 먼저면
    # 비활성화가 이 배정의 커밋을 기다렸다가 배정 수를 세어 409 `ROLE_IN_USE`로 끝난다. T-1: 역할 행은 갱신하지 않는다.
    candidates = session.scalars(select(Role.id).where(Role.code.in_(wanted))).all()
    locked = role_admin.lock_roles(session, candidates, LockMode.SHARE)
    by_code = {r.code: r for r in locked if r.is_active}
    missing = wanted - set(by_code)
    if missing:
        raise UnknownRoleCodes(sorted(missing))
    current = {
        mr.role_id: mr
        for mr in session.scalars(
            select(MembershipRole).where(MembershipRole.membership_id == membership.id)
        )
    }
    wanted_ids = {by_code[c].id for c in wanted}
    remove = [rid for rid in current if rid not in wanted_ids]
    add = [rid for rid in wanted_ids if rid not in current]
    if not remove and not add:
        return False
    if remove:
        session.execute(
            delete(MembershipRole)
            .where(
                MembershipRole.membership_id == membership.id, MembershipRole.role_id.in_(remove)
            )
            .execution_options(synchronize_session=False)
        )
    for rid in add:
        session.add(MembershipRole(membership_id=membership.id, role_id=rid))
    session.flush()
    revoke_membership_sessions(
        session, company_id=company_id, user_id=user_id, now=now, reason=RevokeReason.ROLES_CHANGED
    )
    return True


# ---------------------------------------------------------------- 소유자 지정 대상 검사


def inactive_assignee() -> ApiError:
    return ApiError(
        409,
        INACTIVE_ASSIGNEE,
        "Conflict",
        detail="활성 사용자에게만 배정할 수 있습니다. 다른 담당자를 선택해 주세요.",
        next_action="CHOOSE_ASSIGNEE",
    )


def lock_assignable_member(session: Session, *, company_id: UUID, user_id: UUID) -> None:
    """같은 기업의 활성 membership인지 확인하고 `FOR SHARE`로 잠근다. 아니면 409 `INACTIVE_ASSIGNEE`.

    `FOR SHARE`는 커밋까지 유지된다: 비활성화(`FOR UPDATE`)가 먼저 잡았으면 그 커밋 뒤 **최신 상태**를 읽어
    거부하고, 이쪽이 먼저 잡았으면 비활성화가 이 배정의 커밋을 기다린다(rules §3.2). T-1: 이 트랜잭션에서
    잠근 membership 행은 갱신하지 않는다.
    """
    membership = repo.get_membership(session, company_id=company_id, user_id=user_id)
    if membership is None or membership.status != ACTIVE:
        raise inactive_assignee()
    locked = lock_row(session, type(membership), membership.id, LockMode.SHARE)
    if locked is None or locked.status != ACTIVE:
        raise inactive_assignee()


def lock_assignable_members(
    session: Session, *, company_id: UUID, user_ids: Iterable[UUID]
) -> None:
    """여러 사용자를 한 트랜잭션에서 지정할 때(Lead 전환: 고객·담당자·기회 소유자) `lock_assignable_member`를
    한 번에 한다. membership 행을 `id` 오름차순으로 함께 잠근다(rules §3.1 같은 테이블 여러 행 규칙).
    하나라도 활성이 아니면 409 `INACTIVE_ASSIGNEE`."""
    memberships = []
    for user_id in sorted(set(user_ids)):
        membership = repo.get_membership(session, company_id=company_id, user_id=user_id)
        if membership is None or membership.status != ACTIVE:
            raise inactive_assignee()
        memberships.append(membership)
    if not memberships:
        return
    model = type(memberships[0])
    locked = lock_rows(session, model, [m.id for m in memberships], LockMode.SHARE)
    if len(locked) != len(memberships) or any(m.status != ACTIVE for m in locked):
        raise inactive_assignee()


# ---------------------------------------------------------------- 역할 목록·이관 대상 판정 (P6 BE-A1)


@dataclass(frozen=True)
class RoleListItem:
    id: UUID
    code: str
    name: str
    is_system: bool
    is_active: bool
    #: 이 역할을 가진 **활성** 구성원 수(비활성 구성원은 세지 않는다 — 역할 끄기 판정과 같은 기준)
    assigned_count: int
    version: int


def list_roles(
    session: Session, *, company_id: UUID, include_inactive: bool = False
) -> list[RoleListItem]:
    """기업의 역할 목록(시스템 4종 → 새 역할). 기본은 활성만(역할 배정 폼이 그대로 쓴다)."""
    stmt = select(Role).where(Role.company_id == company_id)
    if not include_inactive:
        stmt = stmt.where(Role.is_active.is_(True))
    roles = sorted(session.scalars(stmt), key=lambda r: role_sort_key(r.code))
    active_ids = repo.active_membership_ids(session, company_id=company_id)
    count_rows = (
        session.execute(
            select(MembershipRole.role_id, func.count())
            .where(MembershipRole.membership_id.in_(active_ids))
            .group_by(MembershipRole.role_id)
        ).all()
        if active_ids
        else []
    )
    counts = {row[0]: row[1] for row in count_rows}
    return [
        RoleListItem(
            id=r.id,
            code=r.code,
            name=r.name,
            is_system=r.is_system,
            is_active=r.is_active,
            assigned_count=counts.get(r.id, 0),
            version=r.version,
        )
        for r in roles
    ]


def can_take_ownership(session: Session, *, company_id: UUID, membership_id: UUID) -> bool:
    """이관 대상 검사(`admin_users._check_transfer_target`)용 단건 판정. 판정 로직은 `lookups`의 `transferEligible`과
    같은 함수(`authorization.transfer_eligible_membership_ids`)다."""
    return membership_id in transfer_eligible_membership_ids(
        session, company_id=company_id, membership_ids=[membership_id]
    )


def can_own_kind(
    session: Session, *, company_id: UUID, user_id: UUID, read_permission: str
) -> bool:
    """Lead·영업기회 단건 이관·재개 담당자의 종류별 판정(P7 §6-2): 같은 기업의 **활성** 구성원이고 활성 역할로
    `read_permission`(`lead.read` 또는 `opportunity.read`)을 FULL로 가졌는가. 활성 여부(409)는 호출자가
    `lock_assignable_member`로 먼저 잠그고 확인한다 — 이 함수는 잠근 뒤에 부른다."""
    if read_permission not in TRANSFER_TARGET_PERMISSIONS:
        raise ValueError(f"소유 판정 대상 권한이 아니다: {read_permission}")
    membership = repo.get_membership(session, company_id=company_id, user_id=user_id)
    if membership is None or membership.status != ACTIVE:
        return False
    held = owner_read_permissions(session, company_id=company_id, membership_ids=[membership.id])
    return read_permission in held.get(membership.id, frozenset())
