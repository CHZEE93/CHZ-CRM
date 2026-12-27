"""P7 BE-1 재개 담당자 경합 — 실제 두 트랜잭션(독립 커넥션), 설계 §7 "시험할 것"의 경합.

한쪽은 실제 application 서비스를 독립 트랜잭션에서 실행하고 커밋하지 않은 채 잡아 두고(`holding`), 다른 쪽은 실제
API로 보낸다. 다른 쪽이 잠금 대기에 들어간 것을 pg_stat_activity로 확인한 뒤 잡은 쪽을 커밋한다.
불변식: 어느 순서에서도 **비활성 구성원의 열린 Lead·영업기회가 남지 않는다**(rules §3.2).
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import Engine, func, select, text

from chz_crm.composition import build_hook_registry
from chz_crm.modules.iam.application import admin_users
from chz_crm.modules.sales.application import leads, opportunities
from chz_crm.modules.sales.application.lead_dto import LeadReopenIn
from chz_crm.modules.sales.application.opportunity_dto import ReopenIn
from chz_crm.shared.audit import AuditLog
from chz_crm.shared.tenancy import set_db_company_context
from tests.admin.conftest import USERS, call, get_user
from tests.customer.conftest import Env, User
from tests.sales.pipeline_support import holding, manager_authorization, wait_until_blocked
from tests.sales.test_reopen_owner import (
    KINDS,
    REASON,
    closed,
    deactivate,
    fetch,
    new_member,
    reopen,
)

WAIT_MEMBERSHIP_SHARE = "%FROM company_membership%FOR SHARE%"
WAIT_MEMBERSHIP_UPDATE = "%FROM company_membership%FOR UPDATE%"
WAIT_RECORD = {"lead": "%FROM lead%FOR UPDATE%", "opportunity": "%FROM opportunity%FOR UPDATE%"}


# ---------------------------------------------------------------- 잡아 두는 쪽 (실제 서비스)


def _reopen_service(manager: User, kind: str, record_id: str, owner: UUID | None = None) -> Any:
    auth = manager_authorization(manager)
    extra = {"ownerUserId": str(owner)} if owner else {}

    def fn(s: Any) -> None:
        if kind == "lead":
            body = LeadReopenIn.model_validate({"reason": REASON, **extra})
            leads.reopen(s, auth, leads.load_for_reopen(s, auth, UUID(record_id), body), body)
        else:
            obody = ReopenIn.model_validate({"reason": REASON, **extra})
            target = opportunities.load_for_reopen(s, auth, UUID(record_id), obody)
            opportunities.reopen(s, auth, target, obody, hooks=build_hook_registry())

    return fn


def _deactivate_service(env: Env, user_id: UUID) -> Callable[[Any], None]:
    admin = env.user("A", "admin")

    def fn(s: Any) -> None:
        row = admin_users.lock_row(s, company_id=admin.company_id, user_id=user_id)
        admin_users.deactivate(
            s,
            row,
            actor_user_id=admin.user_id,
            now=row.membership.created_at,
            hooks=env.app.state.hooks,
        )

    return fn


def _race(
    env: Env,
    admin_engine: Engine,
    hold: Callable[[Any], Any],
    request: Callable[[], Response],
    wait_for: str,
) -> Response:
    """`hold`를 잡아 둔 채 `request`를 보내고, 그 요청이 `wait_for`에서 기다리는 것을 본 뒤 커밋한다."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(env, env.user("A", "admin").tenant, hold):
            future = pool.submit(request)
            wait_until_blocked(admin_engine, wait_for)
            assert not future.done()
        return future.result(timeout=30)


def _deactivate_api(env: Env, user_id: UUID, version: int) -> Callable[[], Response]:
    admin = env.relogin(env.user("A", "admin"))
    return lambda: call(admin, "POST", f"{USERS}/{user_id}/actions/deactivate", version=version)


def assert_no_open_record_of_inactive_members(env: Env) -> None:
    """불변식: 비활성 구성원 소유의 열린 Lead·영업기회 0건(기업 A 전체, 소유자 연결로 커밋된 값을 읽는다)."""
    company_id = env.user("A", "admin").company_id
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        counts = conn.execute(
            text(
                "SELECT "
                "(SELECT count(*) FROM lead l JOIN company_membership m "
                " ON m.company_id = l.company_id AND m.user_id = l.owner_user_id "
                " WHERE l.company_id = :c AND m.status <> 'ACTIVE' "
                " AND l.status IN ('NEW', 'CONTACTING', 'QUALIFIED')), "
                "(SELECT count(*) FROM opportunity o JOIN company_membership m "
                " ON m.company_id = o.company_id AND m.user_id = o.owner_user_id "
                " WHERE o.company_id = :c AND m.status <> 'ACTIVE' AND o.status = 'OPEN')"
            ),
            {"c": company_id},
        ).one()
    assert tuple(counts) == (0, 0)


def _audit_count(env: Env, record_id: str, action: str) -> int:
    admin = env.user("A", "admin")

    def fn(s: Any) -> int:
        n: int = s.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.entity_id == UUID(record_id), AuditLog.action == action)
        )
        return n

    result: int = env.run_as(admin.tenant, fn)
    return result


# ---------------------------------------------------------------- 재개 ↔ 지금 담당자 비활성화 (두 순서)


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_deactivate_owner_first_then_reopen_waits_and_is_409(
    env: Env, admin_engine: Engine, kind: str
) -> None:
    owner = new_member(env)
    record = closed(env, kind, owner)
    manager = env.relogin(env.user("A", "manager"))

    res = _race(
        env,
        admin_engine,
        _deactivate_service(env, owner),
        lambda: reopen(manager, kind, record),
        WAIT_MEMBERSHIP_SHARE,
    )

    assert res.status_code == 409, res.text
    assert res.json()["code"] == "INACTIVE_ASSIGNEE"
    assert res.json()["nextAction"] == "CHOOSE_ASSIGNEE"
    assert fetch(env.user("A", "manager"), kind, record["id"])["status"] == record["status"]
    assert_no_open_record_of_inactive_members(env)


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reopen_first_then_deactivate_owner_waits_and_sees_the_open_record(
    env: Env, admin_engine: Engine, kind: str
) -> None:
    owner = new_member(env)
    record = closed(env, kind, owner)
    version = get_user(env.user("A", "admin"), owner)["version"]

    res = _race(
        env,
        admin_engine,
        _reopen_service(env.user("A", "manager"), kind, record["id"]),
        _deactivate_api(env, owner, version),
        WAIT_MEMBERSHIP_UPDATE,
    )

    assert res.status_code == 409, res.text
    assert res.json()["code"] == "OPEN_RECORDS_OWNED"
    counts = res.json()["openRecords"]
    assert counts["leads" if kind == "lead" else "opportunities"] == 1
    assert get_user(env.user("A", "admin"), owner)["status"] == "ACTIVE"
    assert_no_open_record_of_inactive_members(env)


# ---------------------------------------------------------------- 재개 ↔ 새 담당자 비활성화


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_deactivate_new_owner_first_then_reopen_waits_and_is_409(
    env: Env, admin_engine: Engine, kind: str
) -> None:
    owner, heir = new_member(env), new_member(env)
    record = closed(env, kind, owner)
    manager = env.relogin(env.user("A", "manager"))

    res = _race(
        env,
        admin_engine,
        _deactivate_service(env, heir),
        lambda: reopen(manager, kind, record, ownerUserId=str(heir)),
        WAIT_MEMBERSHIP_SHARE,
    )

    assert res.status_code == 409, res.text
    assert res.json()["code"] == "INACTIVE_ASSIGNEE"
    assert fetch(env.user("A", "manager"), kind, record["id"])["owner"]["id"] == str(owner)
    assert_no_open_record_of_inactive_members(env)


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reopen_to_new_owner_first_then_deactivate_new_owner_sees_the_open_record(
    env: Env, admin_engine: Engine, kind: str
) -> None:
    owner, heir = new_member(env), new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    version = get_user(env.user("A", "admin"), heir)["version"]

    res = _race(
        env,
        admin_engine,
        _reopen_service(env.user("A", "manager"), kind, record["id"], owner=heir),
        _deactivate_api(env, heir, version),
        WAIT_MEMBERSHIP_UPDATE,
    )

    assert res.status_code == 409, res.text
    assert res.json()["code"] == "OPEN_RECORDS_OWNED"
    assert fetch(env.user("A", "manager"), kind, record["id"])["owner"]["id"] == str(heir)
    assert_no_open_record_of_inactive_members(env)


# ---------------------------------------------------------------- 재개 ↔ 재개


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_two_reopens_with_the_same_version_one_wins_the_other_is_412(
    env: Env, admin_engine: Engine, kind: str
) -> None:
    owner, heir_a, heir_b = new_member(env), new_member(env), new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    manager = env.relogin(env.user("A", "manager"))

    res = _race(
        env,
        admin_engine,
        _reopen_service(env.user("A", "manager"), kind, record["id"], owner=heir_a),
        lambda: reopen(manager, kind, record, ownerUserId=str(heir_b)),
        WAIT_RECORD[kind],
    )

    assert res.status_code == 412, res.text
    assert res.json()["code"] == "VERSION_CONFLICT"
    after = fetch(env.user("A", "manager"), kind, record["id"])
    assert after["owner"]["id"] == str(heir_a)
    assert _audit_count(env, record["id"], f"{kind}.reopen") == 1
    assert _audit_count(env, record["id"], f"{kind}.transfer") == 1
    assert_no_open_record_of_inactive_members(env)


def test_kinds_cover_both_resources() -> None:
    assert set(KINDS) == {"lead", "opportunity"}
