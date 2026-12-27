"""사용자·구성원·역할 관리 서비스 (V9): 목록·단건·생성·수정·역할 배정·비활성/재활성.

- 사용자 = `app_user`(전역 신원) + 이 기업의 `company_membership`. 응답 `version`은 membership 버전이다 —
  표시명 수정·역할 배정·비활성/재활성이 모두 membership을 갱신해 버전을 올린다(`If-Match`).
- **잠금**: 변경 명령은 대상 membership과 **그 기업의 활성 ADMIN membership 전체**를 한 번에 `FOR UPDATE`로 잠근다
  (`lock_rows`, id 오름차순, rules §3.1 첫 자리). 마지막 관리자 판정은 이 잠금 **뒤** 최신 값으로 한다 — 서로 다른
  두 관리자를 동시에 내리는 요청은 같은 잠금 집합에서 직렬화돼 둘 다 통과하지 않는다.
- **초기 비밀번호**는 Argon2id로 해시해 `app_user.password_hash`에만 저장한다. 응답·감사·로그·예외에 담지 않는다.
  사용자 생성 로직은 `create_user` 한 곳에 모았다(초대 방식으로 바뀌면 이 함수만 바꾼다).
- **비활성화 가드(P4)**: 열린 소유 레코드(`iam.OWNED_RECORD_COUNTER`)가 있으면 이관 대상 없이 비활성화하지 않는다(409
  `OPEN_RECORDS_OWNED`). 이관 대상이 있으면 같은 트랜잭션에서 `iam.OWNED_RECORD_TRANSFER`를 `TransferPhase` 순서로
  부른 뒤 비활성화한다. 이후 담당자 지정은 `lock_assignable_member`가 비활성 사용자를 거부한다.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from chz_crm.modules.iam.application import auth_service, rbac_admin
from chz_crm.modules.iam.application.authorization import owner_read_permissions
from chz_crm.modules.iam.domain.auth import mask_email, normalize_email
from chz_crm.modules.iam.domain.owned_records import TRANSFER_LIMIT, OwnedRecordKind, TransferPhase
from chz_crm.modules.iam.domain.rbac import Authorization, RoleCode, role_sort_key
from chz_crm.modules.iam.infrastructure import identity_repository as repo
from chz_crm.modules.iam.infrastructure import passwords
from chz_crm.modules.iam.infrastructure.models import (
    ACTIVE,
    INACTIVE,
    AppUser,
    CompanyMembership,
)
from chz_crm.modules.iam.infrastructure.rbac_models import MembershipRole, Role
from chz_crm.shared.audit import AuditContext, record_audit
from chz_crm.shared.errors import ApiError, FieldError
from chz_crm.shared.hooks import HookRegistry
from chz_crm.shared.locking import LockMode, lock_rows
from chz_crm.shared.model import new_id

StatusFilter = Literal["ACTIVE", "INACTIVE"]
UserSort = Literal["displayName", "email", "createdAt"]

LAST_ADMIN = "LAST_ADMIN_REQUIRED"
SELF_CHANGE = "SELF_CHANGE_FORBIDDEN"
INVALID_TRANSITION = "INVALID_STATE_TRANSITION"
#: 이관 대상 자격 없음(422 `transferToUserId`·`INVALID_VALUE`)의 메시지 — 같은 검사를 쓰는 경로는 이 상수를 쓴다
TRANSFER_TARGET_INELIGIBLE_MESSAGE = "Lead와 영업기회를 볼 수 있는 사용자에게만 이관할 수 있습니다."


@dataclass
class UserRow:
    membership: CompanyMembership
    user: AppUser
    roles: list[str]


@dataclass(frozen=True)
class ActionState:
    """행위별 불가 사유(등록된 오류 코드). None이면 할 수 있다."""

    roles_reason: str | None
    deactivate_reason: str | None
    reactivate_reason: str | None


# ------------------------------------------------------------------ 오류


def invalid(field: str, message: str, code: str = "INVALID_VALUE") -> ApiError:
    return invalid_many([(field, code, message)])


def invalid_many(errors: Sequence[tuple[str, str, str]]) -> ApiError:
    return ApiError(
        422,
        "VALIDATION_ERROR",
        "Validation failed",
        detail=f"{len(errors)}개 항목을 확인해 주세요.",
        errors=[FieldError(field=f, code=c, message=m) for f, c, m in errors],
        next_action="FIX_FIELDS",
    )


#: 등록할 수 없는 이메일의 중립 문구(P7 §4·C-6): 같은 기업·다른 기업·비활성·시스템 사용자를 구분하지 않는다
EMAIL_REJECTED_DETAIL = "이 이메일로는 등록할 수 없습니다. 이메일을 확인해 주세요."


def _email_taken() -> ApiError:
    return ApiError(
        409,
        "EMAIL_ALREADY_REGISTERED",
        "Conflict",
        detail=EMAIL_REJECTED_DETAIL,
    )


def _conflict(code: str, detail: str) -> ApiError:
    return ApiError(409, code, "Conflict", detail=detail)


def _not_found() -> ApiError:
    return ApiError(404, "NOT_FOUND", "Not Found")


def _require_assignable_roles(session: Session, roles: Sequence[str]) -> None:
    """없는 코드·꺼진 역할은 422 `roles`·`INVALID_CHOICE`(P6 A-2). 잘못된 코드는 한 번에 모두 알린다."""
    bad = rbac_admin.invalid_role_codes(session, roles)
    if bad:
        raise _unassignable(bad)


def _unassignable(codes: Sequence[str]) -> ApiError:
    return invalid(
        "roles",
        f"배정할 수 없는 역할입니다: {', '.join(codes)}. 목록에서 활성 역할을 선택해 주세요.",
        "INVALID_CHOICE",
    )


def _assign(
    session: Session, *, company_id: UUID, user_id: UUID, roles: Sequence[str], now: datetime
) -> bool:
    """역할 배정(`rbac_admin.assign_roles`: membership `FOR UPDATE` → role `FOR SHARE` 뒤 활성 재확인). 앞의 읽기 검사
    뒤에 역할이 꺼졌으면(동시 비활성화가 먼저 커밋) 같은 422 `roles`·`INVALID_CHOICE`로 돌려준다."""
    try:
        return rbac_admin.assign_roles(
            session, company_id=company_id, user_id=user_id, roles=roles, now=now
        )
    except rbac_admin.UnknownRoleCodes as exc:
        raise _unassignable(exc.codes) from None


# ------------------------------------------------------------------ 조회


def _roles_of(session: Session, membership_ids: Sequence[UUID]) -> dict[UUID, list[str]]:
    out: dict[UUID, list[str]] = {mid: [] for mid in membership_ids}
    if not membership_ids:
        return out
    rows = session.execute(
        select(MembershipRole.membership_id, Role.code)
        .join(Role, Role.id == MembershipRole.role_id)
        .where(MembershipRole.membership_id.in_(list(membership_ids)))
    ).all()
    for membership_id, code in rows:
        out[membership_id].append(code)
    for roles in out.values():
        roles.sort(key=role_sort_key)
    return out


def _rows(session: Session, memberships: Sequence[CompanyMembership]) -> list[UserRow]:
    if not memberships:
        return []
    by_user = {m.user_id: m for m in memberships}
    users = session.scalars(select(AppUser).where(AppUser.id.in_(sorted(by_user)))).all()
    roles = _roles_of(session, [m.id for m in memberships])
    return [UserRow(by_user[u.id], u, roles[by_user[u.id].id]) for u in users if not u.is_system]


def list_users(
    session: Session,
    *,
    company_id: UUID,
    q: str | None,
    status: StatusFilter | None,
    role: str | None,
    sort: UserSort,
    page: int,
    page_size: int,
) -> tuple[list[UserRow], int]:
    """기업 구성원 전체를 읽어 필터·정렬·페이지는 서버 메모리에서 한다(기업당 수십~수백 명 규모).
    신원 테이블은 키 조건(`company_id`) 없이는 읽을 수 없어 SQL 조인·정렬을 쓰지 않는다."""
    memberships = list(
        session.scalars(select(CompanyMembership).where(CompanyMembership.company_id == company_id))
    )
    rows = _rows(session, memberships)
    if status is not None:
        rows = [r for r in rows if r.membership.status == status]
    if role is not None:
        rows = [r for r in rows if role in r.roles]
    if q:
        needle = q.strip().lower()
        rows = [
            r
            for r in rows
            if needle in r.user.email.lower() or needle in r.user.display_name.lower()
        ]
    keys = {
        "displayName": lambda r: (r.user.display_name.lower(), str(r.user.id)),
        "email": lambda r: (r.user.email, str(r.user.id)),
        "createdAt": lambda r: (r.membership.created_at, str(r.user.id)),
    }
    rows.sort(key=keys[sort])
    total = len(rows)
    start = (page - 1) * page_size
    return rows[start : start + page_size], total


def get_row(session: Session, *, company_id: UUID, user_id: UUID) -> UserRow | None:
    membership = repo.get_membership(session, company_id=company_id, user_id=user_id)
    if membership is None:
        return None
    rows = _rows(session, [membership])
    return rows[0] if rows else None


def _active_admin_membership_ids(session: Session, company_id: UUID) -> set[UUID]:
    """활성 membership(+활성 비시스템 사용자) 중 ADMIN 역할을 가진 것."""
    holder_ids = set(
        session.scalars(
            select(MembershipRole.membership_id)
            .join(Role, Role.id == MembershipRole.role_id)
            .where(Role.code == RoleCode.ADMIN.value)
        )
    )
    if not holder_ids:
        return set()
    memberships = session.scalars(
        select(CompanyMembership).where(
            CompanyMembership.company_id == company_id,
            CompanyMembership.id.in_(sorted(holder_ids)),
        )
    )
    active = [m for m in memberships if m.status == ACTIVE]
    return {r.membership.id for r in _rows(session, active) if r.user.status == ACTIVE}


def lock_row(
    session: Session, *, company_id: UUID, user_id: UUID, also_lock: UUID | None = None
) -> UserRow:
    """대상 membership + 활성 ADMIN membership 전체를 잠그고 최신 값으로 돌려준다. 없으면 404.

    `also_lock`(비활성화의 이관 대상 사용자)이 있으면 그 기업 membership도 **같은 `lock_rows` 한 번에** `FOR UPDATE`로
    잠근다 — 같은 테이블 행은 id 오름차순으로 한 번에 잡아야 하므로 따로 `FOR SHARE`로 잡을 수 없다(rules §3.1).
    없는 사용자·다른 기업이면 아무것도 더 잠그지 않는다(검증은 비활성화 서비스가 한다)."""
    row = get_row(session, company_id=company_id, user_id=user_id)
    if row is None:
        raise _not_found()
    ids = {row.membership.id} | _active_admin_membership_ids(session, company_id)
    if also_lock is not None:
        extra = repo.get_membership(session, company_id=company_id, user_id=also_lock)
        if extra is not None:
            ids.add(extra.id)
    lock_rows(session, CompanyMembership, ids, LockMode.UPDATE)
    fresh = get_row(session, company_id=company_id, user_id=user_id)
    if fresh is None:  # 잠그는 사이에 지워질 일은 없지만 방어
        raise _not_found()
    return fresh


# ------------------------------------------------------------------ 행위 가능 여부


def _is_last_admin(session: Session, row: UserRow) -> bool:
    if RoleCode.ADMIN not in row.roles or row.membership.status != ACTIVE:
        return False
    return _active_admin_membership_ids(session, row.membership.company_id) <= {row.membership.id}


def action_state(session: Session, authorization: Authorization, row: UserRow) -> ActionState:
    active = row.membership.status == ACTIVE
    is_self = row.user.id == authorization.user_id
    roles_reason: str | None = None
    if is_self:
        roles_reason = SELF_CHANGE
    elif not active:
        roles_reason = INVALID_TRANSITION
    deactivate_reason: str | None = None
    if not active:
        deactivate_reason = INVALID_TRANSITION
    elif is_self:
        deactivate_reason = SELF_CHANGE
    elif _is_last_admin(session, row):
        deactivate_reason = LAST_ADMIN
    reactivate_reason = INVALID_TRANSITION if active or row.user.status != ACTIVE else None
    return ActionState(roles_reason, deactivate_reason, reactivate_reason)


# ------------------------------------------------------------------ 변경


def _touch(membership: CompanyMembership, now: datetime) -> None:
    """membership을 갱신 대상으로 표시해 버전을 올린다. 같은 시각 값이어도(고정 Clock·같은 마이크로초) UPDATE가 나가게
    `updated_at`을 변경으로 강제한다 — 표시명·역할처럼 membership 컬럼이 아닌 변경도 `If-Match` 버전을 올려야 한다."""
    membership.updated_at = now
    flag_modified(membership, "updated_at")


def create_user(
    session: Session,
    *,
    company_id: UUID,
    now: datetime,
    email: str,
    display_name: str,
    password: str,
    roles: Sequence[str],
) -> UserRow:
    """사용자 생성(관리자가 정한 초기 비밀번호). 이미 있는 이메일은 409 `EMAIL_ALREADY_REGISTERED`.

    비밀번호는 해시만 저장하고, 첫 로그인 비밀번호 변경을 강제한다(`must_change_password`).
    """
    _require_assignable_roles(session, roles)
    normalized = normalize_email(email)
    if repo.find_user_by_email(session, normalized) is not None:
        raise _email_taken()
    user = AppUser(
        id=new_id(),
        email=normalized,
        password_hash=passwords.hash_password(password),
        must_change_password=True,
        display_name=display_name,
        status=ACTIVE,
        is_system=False,
        created_at=now,
        updated_at=now,
    )
    membership = CompanyMembership(
        id=new_id(),
        company_id=company_id,
        user_id=user.id,
        status=ACTIVE,
        is_default=True,
        created_at=now,
        updated_at=now,
    )
    try:
        with session.begin_nested():
            session.add(user)
            session.flush()
            session.add(membership)
            session.flush()
    except IntegrityError:  # 같은 이메일의 동시 생성
        raise _email_taken() from None
    wanted = sorted(set(roles), key=role_sort_key)
    _assign(session, company_id=company_id, user_id=user.id, roles=wanted, now=now)
    record_audit(
        session,
        "membership.create",
        entity_id=membership.id,
        changes={
            "status": (None, ACTIVE),
            "displayName": (None, display_name),
            "roles": (None, list(wanted)),
            "mustChange": (None, True),
        },
        context=AuditContext(
            extra={
                "userId": str(user.id),
                "emailMasked": mask_email(normalized),
                "roles": list(wanted),
            }
        ),
    )
    return UserRow(membership, user, wanted)


def update_user(
    session: Session, row: UserRow, *, display_name: str | None, now: datetime
) -> UserRow:
    if display_name is not None and display_name != row.user.display_name:
        old = row.user.display_name
        user = repo.get_user(session, row.user.id, for_update=True) or row.user
        user.display_name = display_name
        user.updated_at = now
        _touch(row.membership, now)
        session.flush()
        record_audit(
            session,
            "membership.update",
            entity_id=row.membership.id,
            changes={"displayName": (old, display_name)},
        )
    return row


def assign_roles(
    session: Session,
    row: UserRow,
    *,
    actor_user_id: UUID,
    roles: Sequence[str],
    now: datetime,
) -> UserRow:
    """역할 전체 교체. 자기 자신 409, 마지막 활성 관리자의 ADMIN 제거 409, 비활성 구성원 409."""
    _require_assignable_roles(session, roles)
    if row.user.id == actor_user_id:
        raise _conflict(
            SELF_CHANGE, "자기 자신의 역할은 바꿀 수 없습니다. 다른 관리자에게 요청해 주세요."
        )
    if row.membership.status != ACTIVE:
        raise _conflict(INVALID_TRANSITION, "비활성 사용자의 역할은 바꿀 수 없습니다.")
    wanted = sorted(set(roles), key=role_sort_key)
    if RoleCode.ADMIN not in wanted and _is_last_admin(session, row):
        raise _conflict(LAST_ADMIN, "마지막 운영 관리자의 관리자 역할은 제거할 수 없습니다.")
    before = list(row.roles)
    changed = _assign(
        session, company_id=row.membership.company_id, user_id=row.user.id, roles=wanted, now=now
    )
    if changed:
        _touch(row.membership, now)
        session.flush()
        record_audit(
            session,
            "membership.assign_roles",
            entity_id=row.membership.id,
            changes={"roles": (before, list(wanted))},
            context=AuditContext(extra={"userId": str(row.user.id)}),
        )
    row.roles = wanted
    return row


def deactivate(
    session: Session,
    row: UserRow,
    *,
    actor_user_id: UUID,
    now: datetime,
    hooks: HookRegistry | None = None,
    transfer_to_user_id: UUID | None = None,
) -> UserRow:
    if row.membership.status != ACTIVE:
        raise _conflict(INVALID_TRANSITION, "이미 비활성인 사용자입니다.")
    if row.user.id == actor_user_id:
        raise _conflict(SELF_CHANGE, "자기 자신은 비활성화할 수 없습니다.")
    if _is_last_admin(session, row):
        raise _conflict(LAST_ADMIN, "마지막 운영 관리자는 비활성화할 수 없습니다.")
    company_id = row.membership.company_id
    extra: dict[str, Any] = {"userId": str(row.user.id)}
    # 건수는 membership `FOR UPDATE`(lock_row) 뒤의 새 문장 — 먼저 커밋된 배정은 보이고, 늦은 배정은 이 커밋 뒤
    # `lock_assignable_member`가 비활성을 읽어 409 `INACTIVE_ASSIGNEE`로 거부된다(rules §3.2).
    counts = count_open_records(session, hooks, company_id=company_id, user_id=row.user.id)
    if any(counts.values()):
        movable = sum(n for kind, n in counts.items() if kind is not OwnedRecordKind.QUOTATIONS)
        over_limit = movable > TRANSFER_LIMIT
        if transfer_to_user_id is None or over_limit:
            raise _open_records_owned(counts, over_limit=over_limit)
        _check_transfer_target(session, row, transfer_to_user_id)
        assert hooks is not None  # noqa: S101 - 건수가 있으면 훅이 있다
        transferred = _transfer_open_records(
            session,
            hooks,
            company_id=company_id,
            from_user_id=row.user.id,
            to_user_id=transfer_to_user_id,
        )
        left = count_open_records(session, hooks, company_id=company_id, user_id=row.user.id)
        if any(
            left.values()
        ):  # 이관 구현 누락 — 열린 레코드를 남긴 채 비활성화하지 않는다(전체 롤백)
            raise RuntimeError(f"일괄 이관 뒤에도 열린 소유 레코드가 남았다: {dict(left)}")
        extra["transferToUserId"] = str(transfer_to_user_id)
        extra["transferred"] = {k.value: transferred.get(k, 0) for k in OwnedRecordKind}
    auth_service.deactivate_membership(session, company_id=company_id, user_id=row.user.id, now=now)
    record_audit(
        session,
        "membership.deactivate",
        entity_id=row.membership.id,
        changes={"status": (ACTIVE, INACTIVE)},
        context=AuditContext(extra=extra),
    )
    return row


# ------------------------------------------------------------------ 비활성화 가드·일괄 이관 (P4, rules §4 v1.0.22)


def count_open_records(
    session: Session, hooks: HookRegistry | None, *, company_id: UUID, user_id: UUID
) -> dict[OwnedRecordKind, int]:
    """`OWNED_RECORD_COUNTER` 구현을 모두 불러 종류별 건수를 합친다(6키 항상). 훅이 없으면 모두 0."""
    from chz_crm.modules.iam.public import OWNED_RECORD_COUNTER

    counts = dict.fromkeys(OwnedRecordKind, 0)
    if hooks is None:
        return counts
    for counter in hooks.implementations(OWNED_RECORD_COUNTER):
        for kind, n in counter.count_open(session, company_id=company_id, user_id=user_id).items():
            counts[kind] += n
    return counts


@dataclass(frozen=True)
class OwnershipWarning:
    """변경 뒤 읽을 수 없는 종류의 열린 거래를 담당한 사람(P7 §6-1). 계속 읽을 수 있는 종류는 0."""

    user_id: UUID
    display_name: str
    open_leads: int
    open_opportunities: int


@dataclass(frozen=True)
class OwnershipWarnings:
    #: 표시명 오름차순(같으면 userId 오름차순), 최대 `limit`명
    items: list[OwnershipWarning]
    #: 기준을 만족하는 전체 사람 수(상한 전)
    total: int


#: 종류별 조회 권한과 그 열린 건수의 종류(판정 원천은 `owner_read_permissions`)
_WARNED_KINDS = (
    ("lead.read", OwnedRecordKind.LEADS),
    ("opportunity.read", OwnedRecordKind.OPPORTUNITIES),
)


def ownership_warnings(
    session: Session,
    hooks: HookRegistry | None,
    *,
    company_id: UUID,
    membership_ids: Sequence[UUID],
    limit: int,
) -> OwnershipWarnings:
    """역할 배정·권한 교체·기본값 복원 **뒤 상태**의 담당자 경고(P7 §6-1, 오너 C-8 — 막지 않고 경고만).

    대상은 `membership_ids` 중 그 기업의 활성 구성원(`repo.active_member_rows` — 다른 기업·비활성은 빠진다).
    사람마다 지금 읽을 수 없는 종류(`owner_read_permissions`에 없는 `lead.read`·`opportunity.read`)의 열린 건수를
    실제로 센다(변경 전후의 차이가 아니다 — 앞선 변경에서 이미 잃은 종류도 센다). 두 종류를 모두 읽을 수 있는 사람은
    세지 않는다. 읽기만 하고 잠그지 않는다. 거래명은 싣지 않는다."""
    wanted = set(membership_ids)
    members = [r for r in repo.active_member_rows(session, company_id=company_id) if r[0] in wanted]
    held = owner_read_permissions(
        session, company_id=company_id, membership_ids=[m for m, _, _ in members]
    )
    found: list[OwnershipWarning] = []
    for membership_id, user_id, display_name in members:
        missing = {
            kind for permission, kind in _WARNED_KINDS if permission not in held[membership_id]
        }
        if not missing:
            continue
        counts = count_open_records(session, hooks, company_id=company_id, user_id=user_id)
        leads = counts[OwnedRecordKind.LEADS] if OwnedRecordKind.LEADS in missing else 0
        opportunities = (
            counts[OwnedRecordKind.OPPORTUNITIES] if OwnedRecordKind.OPPORTUNITIES in missing else 0
        )
        if leads or opportunities:
            found.append(OwnershipWarning(user_id, display_name, leads, opportunities))
    found.sort(key=lambda w: (w.display_name, w.user_id))
    return OwnershipWarnings(found[:limit], len(found))


def role_holder_membership_ids(session: Session, *, company_id: UUID, role_id: UUID) -> list[UUID]:
    """그 역할을 배정받은 membership(상태 무관 — 활성 여부는 `ownership_warnings`가 거른다)."""
    return list(
        session.scalars(
            select(MembershipRole.membership_id).where(
                MembershipRole.company_id == company_id, MembershipRole.role_id == role_id
            )
        )
    )


def _open_records_owned(counts: Mapping[OwnedRecordKind, int], *, over_limit: bool) -> ApiError:
    ext: dict[str, Any] = {"openRecords": {k.value: counts.get(k, 0) for k in OwnedRecordKind}}
    detail = "열린 소유 레코드가 있습니다. 이관받을 사용자를 선택해 주세요."
    if over_limit:
        ext["transferLimit"] = TRANSFER_LIMIT
        detail = (
            f"열린 소유 레코드가 한 번에 이관할 수 있는 {TRANSFER_LIMIT:,}건을 넘습니다. "
            "단건 이관으로 먼저 줄여 주세요."
        )
    return ApiError(
        409,
        "OPEN_RECORDS_OWNED",
        "Conflict",
        detail=detail,
        next_action="CHOOSE_ASSIGNEE",
        extensions=ext,
    )


def _check_transfer_target(session: Session, row: UserRow, target_user_id: UUID) -> None:
    """이관 대상: 같은 기업의 활성 구성원(없음·다른 기업·비활성·시스템 사용자 = 409 `INACTIVE_ASSIGNEE`, 존재 비노출),
    비활성화 대상 자신이 아님·`lead.read`·`opportunity.read`를 FULL로 가진 사람(역할 코드가 아니라 권한)
    (422 `transferToUserId`·`INVALID_VALUE`, 한 번에).
    대상 membership은 `lock_row(also_lock=…)`가 이미 `FOR UPDATE`로 잠갔다 — 최신 값으로 판정한다."""
    company_id = row.membership.company_id
    target = get_row(session, company_id=company_id, user_id=target_user_id)
    if target is None or target.membership.status != ACTIVE or target.user.status != ACTIVE:
        raise rbac_admin.inactive_assignee()
    field = "transferToUserId"
    errors: list[tuple[str, str, str]] = []
    if target_user_id == row.user.id:
        errors.append((field, "INVALID_VALUE", "비활성화할 사용자에게는 이관할 수 없습니다."))
    if not rbac_admin.can_take_ownership(
        session, company_id=company_id, membership_id=target.membership.id
    ):
        errors.append((field, "INVALID_VALUE", TRANSFER_TARGET_INELIGIBLE_MESSAGE))
    if errors:
        raise invalid_many(errors)


def _transfer_open_records(
    session: Session,
    hooks: HookRegistry,
    *,
    company_id: UUID,
    from_user_id: UUID,
    to_user_id: UUID,
) -> dict[OwnedRecordKind, int]:
    """`OWNED_RECORD_TRANSFER` 구현을 `TransferPhase` 순서(LEAD → ACCOUNT → OPPORTUNITY → LEAF)로 부른다."""
    from chz_crm.modules.iam.public import OWNED_RECORD_TRANSFER

    done = dict.fromkeys(OwnedRecordKind, 0)
    implementations = hooks.implementations(OWNED_RECORD_TRANSFER)
    for phase in TransferPhase:
        for impl in implementations:
            if phase not in impl.transfer_phases():
                continue
            moved = impl.transfer_open(
                session,
                phase=phase,
                hooks=hooks,
                company_id=company_id,
                from_user_id=from_user_id,
                to_user_id=to_user_id,
            )
            for kind, n in moved.items():
                done[kind] += n
    return done


def reactivate(session: Session, row: UserRow, *, now: datetime) -> UserRow:
    if row.membership.status == ACTIVE or row.user.status != ACTIVE:
        raise _conflict(INVALID_TRANSITION, "재활성화할 수 없는 사용자입니다.")
    row.membership.status = ACTIVE
    row.membership.deactivated_at = None
    _touch(row.membership, now)
    session.flush()
    record_audit(
        session,
        "membership.reactivate",
        entity_id=row.membership.id,
        changes={"status": (INACTIVE, ACTIVE)},
        context=AuditContext(extra={"userId": str(row.user.id)}),
    )
    return row


__all__ = ["INACTIVE", "ActionState", "StatusFilter", "UserRow", "UserSort"]
