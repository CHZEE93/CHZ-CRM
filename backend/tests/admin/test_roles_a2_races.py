"""P6 BE-A2 경합: 실제 두 트랜잭션(독립 커넥션) — 설계 A-11 잠금과 이름 유일성.

한쪽은 실제 application 서비스(`role_admin`)를 독립 트랜잭션에서 실행하고 커밋하지 않은 채 잡아 두고(`holding`),
다른 쪽은 실제 API로 보낸다. 다른 쪽이 기대한 문장에서 잠금 대기에 들어간 것을 pg_stat_activity로 확인한 뒤 잡은
쪽을 커밋한다.

- 같은 역할을 두 관리자가 동시에 교체: 뒤 요청은 `role FOR UPDATE`에서 기다렸다가 바뀐 version을 보고 412.
- 같은 이름 동시 생성: 뒤 요청은 유일 제약 삽입에서 기다렸다가 422 `name`. 다른 이름이면 코드 번호만 다음 값.
- 복사 ↔ 원본 권한 교체: `role FOR SHARE` ↔ `FOR UPDATE`로 직렬화 — 복사본은 커밋된 원본 값 한 벌을 가진다.
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import Engine

from chz_crm.modules.iam.application import role_admin
from chz_crm.shared.tenancy import TenantContext
from tests.admin.conftest import call, new_company_admins
from tests.admin.test_roles_a2 import (
    ROLES,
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
from tests.customer.conftest import Env, User
from tests.sales.pipeline_support import holding, wait_until_blocked

WAIT_ROLE_UPDATE = "%FROM role %FOR UPDATE%"
WAIT_ROLE_SHARE = "%FROM role %FOR SHARE%"
WAIT_ROLE_INSERT = "%INSERT INTO role (%"


def _tenant(user: User) -> TenantContext:
    return TenantContext(company_id=user.company_id, user_id=user.user_id)


def _replace(actor: User, rid: str, perms: list[tuple[str, str]]) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        view = role_admin.lock_for_change(s, role_id=UUID(rid), actor_user_id=actor.user_id)
        assert role_admin.replace_permissions(s, view, perms)

    return fn


def _copy(actor: User, source_id: str, name: str) -> Callable[[Any], str]:
    def fn(s: Any) -> str:
        view = role_admin.create_copy(
            s, name=name, source_role_id=UUID(source_id), actor_user_id=actor.user_id
        )
        return view.role.code

    return fn


def _race(
    env: Env,
    admin_engine: Engine,
    holder: User,
    hold: Callable[[Any], Any],
    request: Callable[[], Response],
    wait_for: str,
) -> tuple[Response, Any]:
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(env, _tenant(holder), hold) as box:
            future = pool.submit(request)
            wait_until_blocked(admin_engine, wait_for)
            assert not future.done()
        return future.result(timeout=30), box.get("result")


def test_two_admins_replacing_the_same_role_second_waits_then_412(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a2race1")
    role = new_role(admin1, "SALES_REP")
    first = [p for p in editable_grants(role) if p[0] != "quotation.send"]
    second = [p for p in editable_grants(role) if p[0] != "lead.update"]
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _replace(admin1, role["id"], first),
        lambda: put_perms(admin2, role, second),  # 같은(이제 낡을) version
        WAIT_ROLE_UPDATE,
    )
    assert res.status_code == 412, res.text
    assert res.json()["code"] == "VERSION_CONFLICT"
    after = detail(admin1, role["id"])
    assert after["version"] == role["version"] + 1
    assert set(editable_grants(after)) == set(first)  # 먼저 커밋한 쪽만 반영


def test_same_name_created_concurrently_second_waits_then_422(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a2race2")
    source = role_id(admin1, "SALES_REP")
    res, held_code = _race(
        env,
        admin_engine,
        admin1,
        _copy(admin1, source, "동시 이름"),
        lambda: copy_role(admin2, "SALES_REP", "동시 이름"),
        WAIT_ROLE_INSERT,
    )
    assert errors_of(res) == [("name", "INVALID_VALUE")]
    customs = {c: i for c, i in roles(admin1).items() if c.startswith("CUSTOM_")}
    assert list(customs) == [held_code] and customs[held_code]["name"] == "동시 이름"


def test_different_names_created_concurrently_both_succeed_with_next_code(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a2race3")
    source = role_id(admin1, "SALES_MANAGER")
    res, held_code = _race(
        env,
        admin_engine,
        admin1,
        _copy(admin1, source, "먼저 만든 역할"),
        lambda: copy_role(admin2, "SALES_MANAGER", "나중 만든 역할"),
        WAIT_ROLE_INSERT,
    )
    assert res.status_code == 201, res.text
    assert held_code == "CUSTOM_1" and res.json()["code"] == "CUSTOM_2"
    names = {c: i["name"] for c, i in roles(admin1).items() if c.startswith("CUSTOM_")}
    assert names == {"CUSTOM_1": "먼저 만든 역할", "CUSTOM_2": "나중 만든 역할"}


def test_copy_waits_for_a_running_replacement_of_the_source_and_copies_the_new_set(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a2race4")
    source = new_role(admin1, "SALES_REP", "원본 역할")
    changed = [p for p in editable_grants(source) if not p[0].startswith("quotation.")]
    res, _ = _race(
        env,
        admin_engine,
        admin1,
        _replace(admin1, source["id"], changed),
        lambda: call(admin2, "POST", ROLES, {"name": "복사본", "sourceRoleId": source["id"]}),
        WAIT_ROLE_SHARE,
    )
    assert res.status_code == 201, res.text
    assert grants(res.json()) == grants(detail(admin1, source["id"]))
    assert not any(p.startswith("quotation.") for p, _s, _l in grants(res.json()))


def test_replacement_waits_for_a_running_copy_and_the_copy_keeps_the_old_set(
    env: Env, admin_engine: Engine
) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a2race5")
    source = new_role(admin1, "SALES_REP", "원본 역할")
    old = grants(source)
    changed = [p for p in editable_grants(source) if not p[0].startswith("task.")]
    res, copy_code = _race(
        env,
        admin_engine,
        admin1,
        _copy(admin1, source["id"], "먼저 복사"),
        lambda: put_perms(admin2, source, changed),
        WAIT_ROLE_UPDATE,
    )
    assert res.status_code == 200, (
        res.text
    )  # 복사는 원본을 바꾸지 않는다 — version 그대로라 412가 아니다
    assert res.json()["version"] == source["version"] + 1
    copied = detail(admin1, str(roles(admin1)[copy_code]["id"]))
    assert grants(copied) == old
