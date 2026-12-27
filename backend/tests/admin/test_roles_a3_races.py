"""P6 BE-A3 경합: 실제 두 트랜잭션(독립 커넥션) — 설계 A-11 역할 상태 잠금과 배정 쪽 잠금, 이름 대소문자 무시 유일.

한쪽은 실제 application 서비스를 독립 트랜잭션에서 실행하고 커밋하지 않은 채 잡아 두고(`holding`), 다른 쪽은 실제
API(또는 다른 스레드의 실제 서비스)로 보낸다. 다른 쪽이 기대한 문장에서 잠금 대기에 들어간 것을 pg_stat_activity로
확인한 뒤 잡은 쪽을 커밋한다. 잠금 순서는 `company_membership FOR UPDATE` → `role FOR SHARE`(배정) /
`role FOR UPDATE`(역할 변경·상태).

모든 경합 뒤에 "경합으로는 사용 중 구성원에게 꺼진 역할이 새로 배정되지 않는다"를 DB에서 확인한다
(`_assert_race_assigned_no_inactive_role_to_active_members`). 이 시험들은 구성원 재활성화를 하지 않는다 — 설계 A-2는
비활성 구성원만 가진 역할을 끌 수 있게 하므로, 그 구성원을 다시 켜면 사용 중 구성원이 꺼진 역할을 가질 수 있다.
"""

from __future__ import annotations

import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import Engine, text

from chz_crm.modules.iam.application import rbac_admin, role_admin
from chz_crm.shared.errors import ApiError
from chz_crm.shared.tenancy import TenantContext
from tests.admin.conftest import USERS, call, create_user, new_company_admins
from tests.admin.test_roles_a2 import (
    ROLES,
    audit_rows,
    copy_role,
    detail,
    editable_grants,
    errors_of,
    grants,
    new_role,
    put_perms,
    role_id,
    roles,
)
from tests.admin.test_roles_a3 import assign, conflict_code, role_action
from tests.conftest import T0
from tests.customer.conftest import Env, User
from tests.sales.pipeline_support import holding, wait_until_blocked

WAIT_ROLE_UPDATE = "%FROM role %FOR UPDATE%"
WAIT_ROLE_SHARE = "%FROM role %FOR SHARE%"
WAIT_ROLE_INSERT = "%INSERT INTO role (%"
WAIT_ROLE_RENAME = "%UPDATE role SET%name%"


def _tenant(user: User) -> TenantContext:
    return TenantContext(company_id=user.company_id, user_id=user.user_id)


# ---------------------------------------------------------------- 잡는 쪽(실제 application 서비스)


def _deactivate(actor: User, rid: str) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        role_admin.deactivate(
            s, role_admin.lock_for_change(s, role_id=UUID(rid), actor_user_id=actor.user_id)
        )

    return fn


def _reactivate(actor: User, rid: str) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        role_admin.reactivate(
            s, role_admin.lock_for_change(s, role_id=UUID(rid), actor_user_id=actor.user_id)
        )

    return fn


def _restore(actor: User, rid: str) -> Callable[[Any], bool]:
    def fn(s: Any) -> bool:
        return role_admin.restore_defaults(
            s, role_admin.lock_for_change(s, role_id=UUID(rid), actor_user_id=actor.user_id)
        )

    return fn


def _replace(actor: User, rid: str, perms: list[tuple[str, str]]) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        view = role_admin.lock_for_change(s, role_id=UUID(rid), actor_user_id=actor.user_id)
        assert role_admin.replace_permissions(s, view, perms)

    return fn


def _rename(actor: User, rid: str, name: str) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        view = role_admin.lock_for_change(s, role_id=UUID(rid), actor_user_id=actor.user_id)
        assert role_admin.rename(s, view, name)

    return fn


def _copy(actor: User, source_id: str, name: str) -> Callable[[Any], str]:
    def fn(s: Any) -> str:
        view = role_admin.create_copy(
            s, name=name, source_role_id=UUID(source_id), actor_user_id=actor.user_id
        )
        return view.role.code

    return fn


def _assign(admin: User, user_id: Any, codes: list[str]) -> Callable[[Any], bool]:
    def fn(s: Any) -> bool:
        return rbac_admin.assign_roles(
            s, company_id=admin.company_id, user_id=UUID(str(user_id)), roles=codes, now=T0
        )

    return fn


# ---------------------------------------------------------------- 경합 틀


def _race(
    env: Env,
    admin_engine: Engine,
    holder: User,
    hold: Callable[[Any], Any],
    request: Callable[[], Any],
    wait_for: str,
) -> tuple[Any, Any]:
    """`hold`를 잡아 둔 채 `request`가 `wait_for` 문장에서 잠금 대기에 들어간 것을 본 뒤 커밋한다."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(env, _tenant(holder), hold) as box:
            future = pool.submit(request)
            wait_until_blocked(admin_engine, wait_for)
            assert not future.done()
        return future.result(timeout=30), box.get("result")


def _service(env: Env, actor: User, fn: Callable[[Any], Any]) -> Callable[[], Any]:
    """다른 스레드에서 실제 서비스를 독립 트랜잭션으로 실행한다. ApiError는 값으로 돌려준다(롤백된 뒤)."""

    def run() -> Any:
        try:
            return env.database.unit_of_work(now=T0, tenant=_tenant(actor)).run(fn)
        except ApiError as exc:
            return exc

    return run


def _assert_race_assigned_no_inactive_role_to_active_members(
    admin_engine: Engine, company_id: UUID
) -> None:
    """경합으로는 사용 중 구성원에게 꺼진 역할이 새로 배정되지 않는다(경합 뒤 DB 직접 확인, 관찰 전용).

    이 시험들에는 구성원 재활성화가 없으므로 "사용 중 구성원 × 꺼진 역할" 배정이 0이어야 한다. 일반 불변식은 아니다 —
    A-2 예외: 비활성 구성원만 가진 역할을 끈 뒤 그 구성원을 재활성화하면 사용 중 구성원이 꺼진 역할을 가질 수 있다
    (권한은 생기지 않는다, `load_authorization`의 `role.is_active` 조건)."""
    with admin_engine.connect() as conn:
        n = conn.execute(
            text(
                "SELECT count(*) FROM membership_role mr"
                " JOIN role r ON r.id = mr.role_id"
                " JOIN company_membership m ON m.id = mr.membership_id"
                " WHERE m.company_id = :c AND m.status = 'ACTIVE' AND NOT r.is_active"
            ),
            {"c": company_id},
        ).scalar_one()
    assert n == 0


def _user_roles(admin: User, user_id: Any) -> set[str]:
    res = admin.get(f"{USERS}/{user_id}")
    assert res.status_code == 200, res.text
    return set(res.json()["roles"])


# ---------------------------------------------------------------- 비활성화 ↔ 배정 (A-2·A-11)


def test_deactivation_first_then_role_assignment_waits_and_is_422(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r1")
    role = new_role(admin1, "SALES_REP")
    member = create_user(admin1)
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _deactivate(admin1, role["id"]),
        lambda: assign(admin2, member["id"], ["SALES_REP", role["code"]]),
        WAIT_ROLE_SHARE,
    )
    assert errors_of(res) == [("roles", "INVALID_CHOICE")]
    assert detail(admin1, role["id"])["isActive"] is False
    assert _user_roles(admin1, member["id"]) == {"SALES_REP"}
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_deactivation_first_then_user_creation_with_that_role_waits_and_is_422(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r2")
    role = new_role(admin1, "SALES_REP")
    before = admin1.get(USERS).json()["total"]
    payload = {
        "email": f"race-{role['code'].lower()}@admin.test",
        "displayName": "가상 사용자",
        "password": "initial-pw-123456",
        "roles": [role["code"]],
    }
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _deactivate(admin1, role["id"]),
        lambda: call(admin2, "POST", USERS, payload),
        WAIT_ROLE_SHARE,
    )
    assert errors_of(res) == [("roles", "INVALID_CHOICE")]
    assert admin1.get(USERS).json()["total"] == before  # 사용자도 만들어지지 않았다(한 트랜잭션)
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_assignment_first_then_deactivation_waits_and_is_409_role_in_use(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r3")
    role = new_role(admin1, "SALES_REP")
    member = create_user(admin1)
    res, changed = _race(
        env,
        admin_engine,
        admin1,
        _assign(admin1, member["id"], ["SALES_REP", role["code"]]),
        lambda: role_action(admin2, role, "deactivate"),
        WAIT_ROLE_UPDATE,
    )
    assert changed is True
    assert conflict_code(res) == "ROLE_IN_USE"
    assert res.json()["assignedCount"] == 1  # 기다린 뒤 새로 센 배정 수
    after = detail(admin1, role["id"])
    assert after["isActive"] is True and after["version"] == role["version"]
    assert _user_roles(admin1, member["id"]) == {"SALES_REP", role["code"]}
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_assignments_of_the_same_role_do_not_wait_for_each_other(
    env: Env, admin_engine: Engine
) -> None:
    """배정은 역할을 `FOR SHARE`로만 잡는다 — 같은 역할을 다른 사용자에게 주는 두 배정은 서로 기다리지 않는다."""
    admin1, admin2 = new_company_admins(env, 2, "a3r4")
    role = new_role(admin1, "SALES_REP")
    first, second = create_user(admin1), create_user(admin1)
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(
            env, _tenant(admin1), _assign(admin1, first["id"], ["SALES_REP", role["code"]])
        ):
            future: Future[Response] = pool.submit(
                assign, admin2, second["id"], ["SALES_REP", role["code"]]
            )
            res = future.result(timeout=15)  # 잡은 쪽이 커밋하기 전에 끝난다
            assert res.status_code == 200, res.text
    assert _user_roles(admin1, first["id"]) == {"SALES_REP", role["code"]}
    assert _user_roles(admin1, second["id"]) == {"SALES_REP", role["code"]}
    assert conflict_code(role_action(admin1, detail(admin1, role["id"]), "deactivate")) == (
        "ROLE_IN_USE"
    )
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_self_role_check_sees_a_concurrent_assignment_to_the_actor(
    env: Env, admin_engine: Engine
) -> None:
    """다른 관리자가 요청자에게 그 역할을 주는 중(커밋 전)에 요청자가 그 역할 권한을 바꾸면, 역할 잠금에서 기다렸다가
    커밋된 배정을 보고 409 `SELF_CHANGE_FORBIDDEN`(자기 역할 검사는 잠근 뒤 새로 읽은 배정으로 한다)."""
    admin1, admin2 = new_company_admins(env, 2, "a3r5")
    role = new_role(admin1, "SALES_REP")
    changed = [p for p in editable_grants(role) if not p[0].startswith("quotation.")]
    result, _ = _race(
        env,
        admin_engine,
        admin2,
        _assign(admin2, admin1.user_id, ["ADMIN", role["code"]]),
        _service(env, admin1, _replace(admin1, role["id"], changed)),
        WAIT_ROLE_UPDATE,
    )
    assert isinstance(result, ApiError), result
    assert (result.status, result.code) == (409, "SELF_CHANGE_FORBIDDEN")
    after = detail(admin2, role["id"])
    assert grants(after) == grants(role) and after["version"] == role["version"]
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_self_deactivation_check_sees_a_concurrent_assignment_to_the_actor(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r6")
    role = new_role(admin1, "SALES_REP")
    result, _ = _race(
        env,
        admin_engine,
        admin2,
        _assign(admin2, admin1.user_id, ["ADMIN", role["code"]]),
        _service(env, admin1, _deactivate(admin1, role["id"])),
        WAIT_ROLE_UPDATE,
    )
    assert isinstance(result, ApiError), result
    assert (result.status, result.code) == (409, "SELF_CHANGE_FORBIDDEN")
    assert detail(admin2, role["id"])["isActive"] is True
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


# ---------------------------------------------------------------- 역할 변경끼리 (role FOR UPDATE + If-Match)


def test_two_deactivations_of_the_same_role_one_succeeds_the_other_412(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r7")
    role = new_role(admin1, "SALES_REP")
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _deactivate(admin1, role["id"]),
        lambda: role_action(admin2, role, "deactivate"),
        WAIT_ROLE_UPDATE,
    )
    assert res.status_code == 412, res.text
    assert res.json()["code"] == "VERSION_CONFLICT"
    after = detail(admin1, role["id"])
    assert after["isActive"] is False and after["version"] == role["version"] + 1
    assert len(audit_rows(admin1, role["id"], "role.deactivate")) == 1
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_deactivation_and_permission_replacement_serialize_on_the_role(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r8")
    role = new_role(admin1, "SALES_REP")
    changed = [p for p in editable_grants(role) if not p[0].startswith("quotation.")]
    # 비활성화가 먼저 → 교체는 기다렸다가 412(바뀐 version)
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _deactivate(admin1, role["id"]),
        lambda: put_perms(admin2, role, changed),
        WAIT_ROLE_UPDATE,
    )
    assert res.status_code == 412, res.text
    after = detail(admin1, role["id"])
    assert after["isActive"] is False and grants(after) == grants(role)
    # 교체가 먼저 → 비활성화는 기다렸다가 412, 역할은 켜진 채 교체 결과만
    other = new_role(admin1, "SALES_REP")
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _replace(admin1, other["id"], changed),
        lambda: role_action(admin2, other, "deactivate"),
        WAIT_ROLE_UPDATE,
    )
    assert res.status_code == 412, res.text
    after = detail(admin1, other["id"])
    assert after["isActive"] is True and set(editable_grants(after)) == set(changed)
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


def test_restore_defaults_and_permission_replacement_serialize_on_the_role(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r9")
    rid = role_id(admin1, "SALES_MANAGER")
    seed = detail(admin1, rid)
    edited = [p for p in editable_grants(seed) if not p[0].startswith("quotation.")]
    assert put_perms(admin1, seed, edited).status_code == 200
    changed = detail(admin1, rid)
    # 복원이 먼저 → 교체는 기다렸다가 412, 표는 시드 기본값
    res, restored = _race(
        env,
        admin_engine,
        admin1,
        _restore(admin1, rid),
        lambda: put_perms(admin2, changed, edited[:-1]),
        WAIT_ROLE_UPDATE,
    )
    assert restored is True
    assert res.status_code == 412, res.text
    after = detail(admin1, rid)
    assert grants(after) == grants(seed) and after["version"] == changed["version"] + 1
    # 교체가 먼저 → 복원은 기다렸다가 412, 표는 교체 결과
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _replace(admin1, rid, edited),
        lambda: role_action(admin2, after, "restore-defaults"),
        WAIT_ROLE_UPDATE,
    )
    assert res.status_code == 412, res.text
    assert set(editable_grants(detail(admin1, rid))) == set(edited)
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)


# ---------------------------------------------------------------- 이름 대소문자 무시 유일 (0025)


def test_case_different_names_created_concurrently_second_waits_then_422(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r10")
    source = role_id(admin1, "SALES_REP")
    res, held_code = _race(
        env,
        admin_engine,
        admin1,
        _copy(admin1, source, "Sales Team"),
        lambda: copy_role(admin2, "SALES_REP", "sales TEAM"),
        WAIT_ROLE_INSERT,
    )
    assert errors_of(res) == [("name", "INVALID_VALUE")]  # 유일 인덱스 위반, 코드 충돌과 구분
    customs = {c: i["name"] for c, i in roles(admin1).items() if c.startswith("CUSTOM_")}
    assert customs == {held_code: "Sales Team"}


def test_case_different_rename_concurrently_second_waits_then_422(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a3r11")
    first, second = new_role(admin1, "SALES_REP"), new_role(admin1, "SALES_REP")
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _rename(admin1, first["id"], "Alpha"),
        lambda: call(
            admin2, "PATCH", f"{ROLES}/{second['id']}", {"name": "ALPHA"}, version=second["version"]
        ),
        WAIT_ROLE_RENAME,
    )
    assert errors_of(res) == [("name", "INVALID_VALUE")]
    assert detail(admin1, first["id"])["name"] == "Alpha"
    assert detail(admin1, second["id"])["name"] == second["name"]


def test_reactivation_and_a_case_different_name_cannot_both_hold_the_name(
    env: Env, admin_engine: Engine
) -> None:
    """꺼진 역할의 이름도 유일하다 — 재활성화 중(커밋 전) 대소문자만 다른 이름으로 만들면 422, 재활성화는 그대로 된다.
    재활성화는 이름을 바꾸지 않으므로 이름 충돌로 실패하는 경우는 없다."""
    admin1, admin2 = new_company_admins(env, 2, "a3r12")
    role = new_role(admin1, "SALES_REP", "Beta Team")
    off = role_action(admin1, role, "deactivate")
    assert off.status_code == 200, off.text
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(env, _tenant(admin1), _reactivate(admin1, role["id"])):
            future = pool.submit(copy_role, admin2, "SALES_REP", "BETA team")
            deadline = time.monotonic() + 15
            while not future.done() and time.monotonic() < deadline:
                time.sleep(0.05)  # 기다리든(유일 인덱스) 바로 끝나든(이름 검사) 결과는 같아야 한다
            if not future.done():
                wait_until_blocked(admin_engine, WAIT_ROLE_INSERT)
        res = future.result(timeout=30)
    assert errors_of(res) == [("name", "INVALID_VALUE")]
    after = detail(admin1, role["id"])
    assert after["isActive"] is True and after["name"] == "Beta Team"
    names = [i["name"].casefold() for i in roles(admin1).values()]
    assert names.count("beta team") == 1
    _assert_race_assigned_no_inactive_role_to_active_members(admin_engine, admin1.company_id)
