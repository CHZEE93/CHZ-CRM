"""P6 BE-A1: 역할 코드 문자열화·`role.version/is_active`·시드 보존·`GET /admin/roles` 확장 (P6-roles-stages.md).

이 단위에는 역할을 고치는 API가 없다(BE-A2·A3). 새 역할(`CUSTOM_<n>`)은 소유자 연결로 DB에 직접 만든다
(`make_role`) — API가 생기기 전 데이터 기반이 맞게 동작하는지(사용자·후보 조회·이관·권한 조회·시드)를 확인한다.
"""

from __future__ import annotations

import threading
from collections.abc import Iterator
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy.exc import IntegrityError, ProgrammingError
from sqlalchemy.pool import NullPool

from chz_crm.modules.iam import public as iam
from chz_crm.modules.iam.application import rbac_admin
from chz_crm.provisioning import provision_company, seed_company
from chz_crm.shared.db_roles import APP_ROLE, WORKER_ROLE
from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import set_db_company_context
from tests.admin.conftest import USERS, call, create_user, get_user, login_as
from tests.conftest import T0, role_url
from tests.customer.conftest import Env, User
from tests.lead.conftest import create_lead

ROLES = "/api/v1/admin/roles"
ASSIGNABLE = "/api/v1/lookups/assignable-members"
SYSTEM_ORDER = ["ADMIN", "SALES_MANAGER", "SALES_REP", "INTEGRATION_OPERATOR"]


# ---------------------------------------------------------------- 준비


def make_role(
    env: Env,
    company_id: UUID,
    *,
    copy_of: str | None = "SALES_REP",
    name: str | None = None,
    is_active: bool = True,
) -> str:
    """새 역할(`is_system = false`)을 소유자 연결로 만들고 코드를 돌려준다. `copy_of`의 권한을 그대로 복사한다."""
    code = f"CUSTOM_{new_id().hex[-10:].upper()}"
    role_id = new_id()
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        conn.execute(
            text(
                "INSERT INTO role (id, company_id, created_at, updated_at, created_by, updated_by, "
                "code, name, is_system, is_active) VALUES (:id, :c, now(), now(), :u, :u, :code, "
                ":name, false, :active)"
            ),
            {
                "id": role_id,
                "c": company_id,
                "u": env.system_user_id,
                "code": code,
                "name": name or f"새 역할 {code[-6:]}",
                "active": is_active,
            },
        )
        if copy_of is not None:
            conn.execute(
                text(
                    "INSERT INTO role_permission (id, company_id, created_at, updated_at, created_by, "
                    "updated_by, role_id, permission, scope, access_level) "
                    "SELECT gen_random_uuid(), p.company_id, now(), now(), :u, :u, :new, p.permission, "
                    "p.scope, p.access_level FROM role_permission p JOIN role r ON r.id = p.role_id "
                    "WHERE r.code = :src"
                ),
                {"u": env.system_user_id, "new": role_id, "src": copy_of},
            )
    return code


def owner_exec(env: Env, company_id: UUID, sql: str, **params: Any) -> None:
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        conn.execute(text(sql), params)


def roles_list(admin: User, **params: Any) -> list[dict[str, Any]]:
    res = admin.get(ROLES, **params)
    assert res.status_code == 200, res.text
    items: list[dict[str, Any]] = res.json()["items"]
    return items


# ---------------------------------------------------------------- GET /admin/roles


def test_roles_list_has_ids_flags_counts_and_version_in_system_order(env: Env) -> None:
    admin = env.user("A", "admin")
    custom = make_role(env, admin.company_id)
    items = roles_list(admin)
    codes = [i["code"] for i in items]
    assert codes[:4] == SYSTEM_ORDER and custom in codes[4:]
    for item in items:
        assert set(item) == {
            "id",
            "code",
            "name",
            "isSystem",
            "isActive",
            "assignedCount",
            "version",
        }
        UUID(item["id"])
        assert item["isActive"] is True and item["version"] == 1
    by_code = {i["code"]: i for i in items}
    assert (
        all(by_code[c]["isSystem"] for c in SYSTEM_ORDER) and by_code[custom]["isSystem"] is False
    )
    assert by_code["ADMIN"]["name"] == "운영 관리자" and by_code["ADMIN"]["assignedCount"] >= 1


def test_roles_list_hides_inactive_unless_asked_and_counts_only_active_members(env: Env) -> None:
    admin = env.user("A", "admin")
    off = make_role(env, admin.company_id, is_active=False)
    assert off not in [i["code"] for i in roles_list(admin)]
    shown = {i["code"]: i for i in roles_list(admin, includeInactive="true")}
    assert shown[off]["isActive"] is False

    live = make_role(env, admin.company_id)
    created = create_user(admin, roles=(live,))
    assert {i["code"]: i for i in roles_list(admin)}[live]["assignedCount"] == 1
    res = call(admin, "POST", f"{USERS}/{created['id']}/actions/deactivate", version=1)
    assert res.status_code == 200, res.text
    assert {i["code"]: i for i in roles_list(admin)}[live]["assignedCount"] == 0


def test_roles_list_is_company_scoped_and_admin_only(env: Env) -> None:
    admin_a = env.user("A", "admin")
    mine = make_role(env, admin_a.company_id)
    other = make_role(env, env.user("B", "admin").company_id)
    codes = {i["code"] for i in roles_list(admin_a, includeInactive="true")}
    assert mine in codes and other not in codes
    for key in ("rep", "manager", "integration"):
        assert env.user("A", key).get(ROLES).status_code == 403


# ---------------------------------------------------------------- 역할 코드 문자열화 (사용자·후보·이관)


def test_user_can_be_created_and_assigned_a_new_role_and_filtered_by_it(env: Env) -> None:
    admin = env.user("A", "admin")
    code = make_role(env, admin.company_id)
    created = create_user(admin, roles=(code, "SALES_MANAGER"))
    assert created["roles"] == ["SALES_MANAGER", code]  # 시스템 역할 먼저, 그 뒤 새 역할
    found = admin.get(USERS, role=code)
    assert found.status_code == 200 and [i["id"] for i in found.json()["items"]] == [created["id"]]
    other = create_user(admin, roles=("SALES_REP",))
    res = call(admin, "PUT", f"{USERS}/{other['id']}/roles", {"roles": [code]}, version=1)
    assert res.status_code == 200 and res.json()["roles"] == [code], res.text
    back = call(admin, "PUT", f"{USERS}/{other['id']}/roles", {"roles": ["SALES_REP"]}, version=2)
    assert back.status_code == 200 and back.json()["roles"] == ["SALES_REP"]


@pytest.mark.parametrize("mode", ["unknown", "inactive", "other-company"])
def test_unknown_inactive_or_foreign_role_is_422_roles_invalid_choice(env: Env, mode: str) -> None:
    admin = env.user("A", "admin")
    bad = {
        "unknown": "CUSTOM_NOPE",
        "inactive": make_role(env, admin.company_id, is_active=False),
        "other-company": make_role(env, env.user("B", "admin").company_id),
    }[mode]
    before = admin.get(USERS, pageSize=200).json()["total"]
    res = call(
        admin,
        "POST",
        USERS,
        {
            "email": f"bad-{new_id().hex[-10:]}@admin.test",
            "displayName": "x",
            "password": "initial-pw-123456",
            "roles": ["SALES_REP", bad],
        },
    )
    assert res.status_code == 422, res.text
    errors = res.json()["errors"]
    assert [(e["field"], e["code"]) for e in errors] == [("roles", "INVALID_CHOICE")]
    assert admin.get(USERS, pageSize=200).json()["total"] == before  # 사용자가 만들어지지 않았다

    target = create_user(admin)
    res = call(admin, "PUT", f"{USERS}/{target['id']}/roles", {"roles": [bad]}, version=1)
    assert res.status_code == 422, res.text
    assert [(e["field"], e["code"]) for e in res.json()["errors"]] == [("roles", "INVALID_CHOICE")]
    assert get_user(admin, target["id"])["roles"] == ["SALES_REP"]


def test_security_refusals_are_distinguished_422_vs_409_and_foreign_targets_are_404(
    env: Env,
) -> None:
    admin = env.user("A", "admin")
    # 입력으로 풀리는 거부 = 422, 상태·규칙 거부 = 409
    res = call(
        admin, "PUT", f"{USERS}/{admin.user_id}/roles", {"roles": ["CUSTOM_NOPE"]}, version=1
    )
    assert res.status_code == 422
    res = call(admin, "PUT", f"{USERS}/{admin.user_id}/roles", {"roles": ["SALES_REP"]}, version=1)
    assert res.status_code == 409 and res.json()["code"] == "SELF_CHANGE_FORBIDDEN"
    # 다른 기업의 사용자는 404 (역할 코드가 맞아도)
    foreign = env.user("B", "rep")
    res = call(
        admin, "PUT", f"{USERS}/{foreign.user_id}/roles", {"roles": ["SALES_REP"]}, version=1
    )
    assert res.status_code == 404


def test_role_list_in_user_item_keeps_unknown_nothing_hidden(env: Env) -> None:
    """이전에는 모르는 역할 코드를 목록에서 조용히 뺐다 — 이제 그대로 보인다."""
    admin = env.user("A", "admin")
    code = make_role(env, admin.company_id)
    created = create_user(admin, roles=(code,))
    assert get_user(admin, created["id"])["roles"] == [code]
    listed = admin.get(USERS, q=created["email"]).json()["items"]
    assert [i["roles"] for i in listed] == [[code]]


def test_assignable_members_show_new_role_name_from_db_and_hide_inactive_roles(env: Env) -> None:
    admin = env.user("A", "admin")
    code = make_role(env, admin.company_id, name="DB에서 온 이름")
    created = create_user(admin, roles=(code, "SALES_REP"))
    members = {m["userId"]: m for m in env.user("A", "rep").get(ASSIGNABLE).json()["items"]}
    roles = {r["code"]: r["name"] for r in members[created["id"]]["roles"]}
    assert roles == {code: "DB에서 온 이름", "SALES_REP": "영업 담당자"}
    owner_exec(env, admin.company_id, "UPDATE role SET is_active = false WHERE code = :c", c=code)
    members = {m["userId"]: m for m in env.user("A", "rep").get(ASSIGNABLE).json()["items"]}
    assert [r["code"] for r in members[created["id"]]["roles"]] == ["SALES_REP"]


def test_transfer_target_is_judged_by_permissions_not_by_role_code(env: Env) -> None:
    admin = env.user("A", "admin")
    manager = env.user("A", "manager")
    sales_copy = make_role(env, admin.company_id, copy_of="SALES_REP")
    ops_copy = make_role(env, admin.company_id, copy_of="INTEGRATION_OPERATOR")

    heir = create_user(admin, roles=(sales_copy,))
    blocked = create_user(admin, roles=(ops_copy,))
    target = create_user(admin)
    create_lead(manager, ownerUserId=target["id"])

    def deactivate(to: str) -> Any:
        return call(
            admin,
            "POST",
            f"{USERS}/{target['id']}/actions/deactivate",
            {"transferToUserId": to},
            version=target["version"],
        )

    res = deactivate(blocked["id"])  # lead.read·opportunity.read 없음 → 422
    assert res.status_code == 422, res.text
    assert [(e["field"], e["code"]) for e in res.json()["errors"]] == [
        ("transferToUserId", "INVALID_VALUE")
    ]
    assert [e["message"] for e in res.json()["errors"]] == [
        "Lead와 영업기회를 볼 수 있는 사용자에게만 이관할 수 있습니다."
    ]
    res = deactivate(heir["id"])  # 영업 담당자를 복사한 역할 → 이관 받는다
    assert res.status_code == 200, res.text
    # 기본 4종의 결과는 이전과 같다: 운영 관리자·연동 운영자는 받지 못한다
    for role in ("ADMIN", "INTEGRATION_OPERATOR"):
        other = create_user(admin)
        create_lead(manager, ownerUserId=other["id"])
        no_sales = create_user(admin, roles=(role,))
        res = call(
            admin,
            "POST",
            f"{USERS}/{other['id']}/actions/deactivate",
            {"transferToUserId": no_sales["id"]},
            version=other["version"],
        )
        assert res.status_code == 422, res.text


# ---------------------------------------------------------------- 권한 반영 (요청마다 DB)


def test_removing_a_permission_or_deactivating_the_role_takes_effect_on_the_next_request(
    env: Env,
) -> None:
    admin = env.user("A", "admin")
    code = make_role(env, admin.company_id, copy_of="SALES_REP")
    user = login_as(env, admin, create_user(admin, roles=(code,)))
    assert user.get("/api/v1/leads").status_code == 200
    assert "lead.read" in {
        p["permission"] for p in user.get("/api/v1/auth/me").json()["permissions"]
    }

    owner_exec(
        env,
        admin.company_id,
        "DELETE FROM role_permission WHERE permission = 'lead.read' AND role_id = "
        "(SELECT id FROM role WHERE code = :c)",
        c=code,
    )
    assert user.get("/api/v1/leads").status_code == 403  # 같은 세션, 바로 다음 요청
    assert user.get("/api/v1/accounts").status_code == 200  # 다른 권한은 그대로

    owner_exec(env, admin.company_id, "UPDATE role SET is_active = false WHERE code = :c", c=code)
    assert user.get("/api/v1/accounts").status_code == 403  # 꺼진 역할은 권한을 주지 않는다
    me = user.get("/api/v1/auth/me").json()
    assert me["permissions"] == [] and me["roles"] == []
    owner_exec(env, admin.company_id, "UPDATE role SET is_active = true WHERE code = :c", c=code)
    assert user.get("/api/v1/accounts").status_code == 200  # 다시 켜면 돌아온다


# ---------------------------------------------------------------- provisioning 재실행: 수정분 유지


def _perm_set(env: Env, company_id: UUID, code: str) -> set[tuple[str, str, str]]:
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        return {
            (p, s, level)
            for p, s, level in conn.execute(
                text(
                    "SELECT p.permission, p.scope, p.access_level FROM role_permission p "
                    "JOIN role r ON r.id = p.role_id WHERE r.code = :c"
                ),
                {"c": code},
            )
        }


def test_provisioning_rerun_keeps_edits_except_admin_missing_rows_are_filled(env: Env) -> None:
    with env.owner_engine.begin() as conn:
        company = provision_company(conn, name="A1 시드 보존 가상기업", now=T0)
    custom = make_role(env, company, copy_of="SALES_MANAGER", name="복사한 역할")
    rep_before = _perm_set(env, company, "SALES_REP")
    admin_before = _perm_set(env, company, "ADMIN")
    custom_before = _perm_set(env, company, custom)

    # 관리자가 고친 상태를 흉내 낸다: 권한을 빼고, 다른 권한을 넣고, 이름을 바꾼다
    owner_exec(
        env,
        company,
        "DELETE FROM role_permission WHERE permission = 'lead.update' AND role_id = "
        "(SELECT id FROM role WHERE code = 'SALES_REP')",
    )
    owner_exec(
        env,
        company,
        "INSERT INTO role_permission (id, company_id, created_at, updated_at, created_by, updated_by, "
        "role_id, permission, scope, access_level) SELECT gen_random_uuid(), company_id, now(), now(), "
        "created_by, updated_by, id, 'catalog.write', 'COMPANY', 'FULL' FROM role WHERE code = 'SALES_REP'",
    )
    owner_exec(
        env, company, "UPDATE role SET name = '이름 바꾼 영업 관리자' WHERE code = 'SALES_MANAGER'"
    )
    # ADMIN의 행 하나가 빠졌다고 하자(새 `admin.*` 권한이 앞으로 생기는 경우와 같다)
    owner_exec(
        env,
        company,
        "DELETE FROM role_permission WHERE permission = 'admin.user.manage' AND role_id = "
        "(SELECT id FROM role WHERE code = 'ADMIN')",
    )
    rep_edited = _perm_set(env, company, "SALES_REP")
    assert rep_edited != rep_before

    for _ in range(2):  # provisioning(기본 시드 · admin · dev-users 모두 이 경로를 지난다) 재실행
        with env.owner_engine.begin() as conn:
            seed_company(conn, company_id=company, now=T0)

    assert _perm_set(env, company, "SALES_REP") == rep_edited  # 뺀 권한이 되살아나지 않는다
    assert _perm_set(env, company, custom) == custom_before  # 새 역할은 손대지 않는다
    assert _perm_set(env, company, "ADMIN") == admin_before  # ADMIN만 빠진 행을 채운다
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company)
        names = dict(conn.execute(text("SELECT code, name FROM role")).all())
        count = conn.execute(text("SELECT count(*) FROM role")).scalar_one()
    assert names["SALES_MANAGER"] == "이름 바꾼 영업 관리자" and names[custom] == "복사한 역할"
    assert count == 5  # 시드가 역할을 더 만들지 않았다


def test_grant_role_on_seed_rerun_does_not_touch_edited_role_permissions(env: Env) -> None:
    """`provisioning admin`·`dev-users`가 쓰는 `iam.grant_role_on_seed`도 역할 정의를 되돌리지 않는다."""
    with env.owner_engine.begin() as conn:
        company = provision_company(conn, name="A1 grant 보존 가상기업", now=T0)
    user_id, _email = _member(env, company)
    owner_exec(
        env,
        company,
        "DELETE FROM role_permission WHERE permission = 'quotation.send' AND role_id = "
        "(SELECT id FROM role WHERE code = 'SALES_REP')",
    )
    edited = _perm_set(env, company, "SALES_REP")
    for _ in range(2):
        with env.owner_engine.begin() as conn:
            rbac_admin.grant_role_on_seed(
                conn,
                company_id=company,
                user_id=user_id,
                role=iam.RoleCode.SALES_REP,
                actor_user_id=env.system_user_id,
                now=T0,
            )
    assert _perm_set(env, company, "SALES_REP") == edited


def _member(env: Env, company: UUID) -> tuple[UUID, str]:
    from tests.rbac.conftest import add_member

    return add_member(
        env.owner_engine,
        env.database,
        env.system_user_id,
        company_id=company,
        roles=(iam.RoleCode.SALES_MANAGER,),
        prefix="a1-seed",
    )


# ---------------------------------------------------------------- DB 권한·제약 (실제 접속)


@pytest.fixture(scope="module")
def app_engine(test_db_url: URL) -> Iterator[Engine]:
    engine = create_engine(role_url(test_db_url, APP_ROLE), poolclass=NullPool)
    yield engine
    engine.dispose()


@pytest.fixture(scope="module")
def worker_engine(test_db_url: URL) -> Iterator[Engine]:
    engine = create_engine(role_url(test_db_url, WORKER_ROLE), poolclass=NullPool)
    yield engine
    engine.dispose()


_INSERT_ROLE = (
    "INSERT INTO role (id, company_id, created_at, updated_at, created_by, updated_by, code, name, "
    "is_system) VALUES (gen_random_uuid(), :c, now(), now(), :u, :u, :code, :name, false)"
)


def test_runtime_app_role_writes_roles_but_cannot_delete_and_worker_cannot_write(
    env: Env, app_engine: Engine, worker_engine: Engine
) -> None:
    company = env.user("A", "admin").company_id
    args = {"c": company, "u": env.system_user_id}
    code = f"CUSTOM_{new_id().hex[-8:].upper()}"
    with app_engine.begin() as conn:
        set_db_company_context(conn, company)
        conn.execute(text(_INSERT_ROLE), {**args, "code": code, "name": f"앱 {code}"})
        assert (
            conn.execute(
                text("UPDATE role SET name = :n WHERE code = :c"),
                {"n": f"앱 수정 {code}", "c": code},
            ).rowcount
            == 1
        )
        conn.execute(
            text(
                "INSERT INTO role_permission (id, company_id, created_at, updated_at, created_by, "
                "updated_by, role_id, permission, scope, access_level) SELECT gen_random_uuid(), "
                "company_id, now(), now(), :u, :u, id, 'lead.read', 'OWN', 'FULL' FROM role "
                "WHERE code = :c"
            ),
            {**args, "c": code},
        )
        conn.execute(
            text(
                "UPDATE role_permission SET scope = 'COMPANY' WHERE permission = 'lead.read'"
                " AND role_id = (SELECT id FROM role WHERE code = :c)"
            ),
            {"c": code},
        )
        deleted = conn.execute(
            text(
                "DELETE FROM role_permission WHERE role_id = (SELECT id FROM role WHERE code = :c)"
            ),
            {"c": code},
        )
        assert deleted.rowcount == 1
    with pytest.raises(ProgrammingError, match="permission denied"), app_engine.begin() as conn:
        set_db_company_context(conn, company)
        conn.execute(text("DELETE FROM role WHERE code = :c"), {"c": code})  # role DELETE는 없다
    for stmt in (
        _INSERT_ROLE,
        "UPDATE role SET name = name",
        "UPDATE role_permission SET scope = scope",
        "DELETE FROM role_permission",
    ):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            worker_engine.begin() as conn,
        ):
            set_db_company_context(conn, company)
            conn.execute(text(stmt), {**args, "code": "X", "name": "X"})


def test_system_roles_must_stay_active_and_role_names_are_unique_per_company(
    env: Env,
) -> None:
    company = env.user("A", "admin").company_id
    with pytest.raises(IntegrityError, match="ck_role_system_role_active"):
        owner_exec(env, company, "UPDATE role SET is_active = false WHERE code = 'SALES_REP'")
    with pytest.raises(IntegrityError, match="uq_role_company_id_name"):
        owner_exec(
            env, company, "UPDATE role SET name = '영업 담당자' WHERE code = 'SALES_MANAGER'"
        )
    # 다른 기업은 같은 이름을 써도 된다 (UNIQUE는 기업 안에서만)
    other = env.user("B", "admin").company_id
    make_role(env, other, name="두 기업 공통 이름")
    make_role(env, company, name="두 기업 공통 이름")


def test_two_connections_creating_the_same_role_name_one_wins(env: Env, app_engine: Engine) -> None:
    """실제 두 트랜잭션(독립 커넥션): 같은 이름의 역할을 동시에 만들면 하나만 커밋된다(DB 유일 제약)."""
    company = env.user("A", "admin").company_id
    name = f"동시 이름 {new_id().hex[-8:]}"
    barrier = threading.Barrier(2)
    outcomes: list[str] = []

    def create(code: str) -> None:
        conn = app_engine.connect()
        trans = conn.begin()
        try:
            set_db_company_context(conn, company)
            barrier.wait(
                timeout=30
            )  # 두 트랜잭션이 동시에 삽입 — 늦은 쪽은 앞 트랜잭션의 끝을 기다린다
            conn.execute(
                text(_INSERT_ROLE),
                {"c": company, "u": env.system_user_id, "code": code, "name": name},
            )
            trans.commit()
            outcomes.append("ok")
        except IntegrityError:
            trans.rollback()
            outcomes.append("conflict")
        finally:
            conn.close()

    threads = [
        threading.Thread(target=create, args=(f"CUSTOM_RACE_{i}_{new_id().hex[-6:].upper()}",))
        for i in range(2)
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert sorted(outcomes) == ["conflict", "ok"], outcomes


# ---------------------------------------------------------------- assignable-members `transferEligible`


def _eligible(viewer: User) -> dict[str, bool]:
    res = viewer.get(ASSIGNABLE)
    assert res.status_code == 200, res.text
    items = res.json()["items"]
    assert all(isinstance(i["transferEligible"], bool) for i in items)
    return {i["userId"]: i["transferEligible"] for i in items}


def test_transfer_eligible_for_the_four_default_roles_matches_the_old_role_code_rule(
    env: Env,
) -> None:
    viewer = env.user("A", "rep")
    got = _eligible(viewer)
    # 설계 A-2 "기본 4종의 결과는 지금과 같다": 영업 담당자·영업 관리자만 true
    assert got[str(env.user("A", "rep").user_id)] is True
    assert got[str(env.user("A", "manager").user_id)] is True
    assert got[str(env.user("A", "integration").user_id)] is False
    assert got[str(env.user("A", "admin").user_id)] is False


def test_transfer_eligible_agrees_with_the_bulk_transfer_target_check(env: Env) -> None:
    """true인 사람은 실제 일괄 이관 대상 검증을 통과하고 false인 사람은 422다(권한을 뺀 역할·꺼진 역할 포함)."""
    admin = env.user("A", "admin")
    manager = env.user("A", "manager")
    company = admin.company_id
    sales_copy = make_role(env, company, copy_of="SALES_REP")
    ops_copy = make_role(env, company, copy_of="INTEGRATION_OPERATOR")
    stripped = make_role(env, company, copy_of="SALES_REP")
    owner_exec(
        env,
        company,
        "DELETE FROM role_permission WHERE permission = 'opportunity.read' AND role_id = "
        "(SELECT id FROM role WHERE code = :c)",
        c=stripped,
    )
    switched_off = make_role(env, company, copy_of="SALES_MANAGER")
    people = {
        "rep": create_user(admin, roles=("SALES_REP",)),
        "manager": create_user(admin, roles=("SALES_MANAGER",)),
        "integration": create_user(admin, roles=("INTEGRATION_OPERATOR",)),
        "admin-only": create_user(admin, roles=("ADMIN",)),
        "sales-copy": create_user(admin, roles=(sales_copy,)),
        "ops-copy": create_user(admin, roles=(ops_copy,)),
        "stripped": create_user(admin, roles=(stripped,)),
        "switched-off": create_user(admin, roles=(switched_off,)),
        # 두 역할의 합으로 두 권한을 모두 가진 사람도 true (이관 검사와 같은 합산)
        "union": create_user(admin, roles=("INTEGRATION_OPERATOR", sales_copy)),
    }
    owner_exec(env, company, "UPDATE role SET is_active = false WHERE code = :c", c=switched_off)
    expected = {
        "rep": True,
        "manager": True,
        "integration": False,
        "admin-only": False,
        "sales-copy": True,
        "ops-copy": False,
        "stripped": False,
        "switched-off": False,
        "union": True,
    }
    got = _eligible(env.user("A", "rep"))
    for name, person in people.items():
        assert got[person["id"]] is expected[name], name
        # 같은 판정이 실제 비활성화 일괄 이관의 대상 검증과 일치한다
        target = create_user(admin)
        create_lead(manager, ownerUserId=target["id"])
        res = call(
            admin,
            "POST",
            f"{USERS}/{target['id']}/actions/deactivate",
            {"transferToUserId": person["id"]},
            version=target["version"],
        )
        assert res.status_code == (200 if expected[name] else 422), (name, res.text)
        if not expected[name]:
            assert [(e["field"], e["code"]) for e in res.json()["errors"]] == [
                ("transferToUserId", "INVALID_VALUE")
            ]
    # 목록에서 사람을 빼지 않는다
    assert {p["id"] for p in people.values()} <= set(got)


def test_assignable_members_query_count_does_not_grow_with_members(env: Env) -> None:
    from sqlalchemy import event
    from sqlalchemy.engine import Engine as SAEngine

    admin = env.user("A", "admin")
    viewer = env.user("A", "rep")
    counter = {"n": 0}

    def count(*_args: Any) -> None:
        counter["n"] += 1

    def measure() -> int:
        counter["n"] = 0
        event.listen(SAEngine, "before_cursor_execute", count)
        try:
            assert viewer.get(ASSIGNABLE).status_code == 200
        finally:
            event.remove(SAEngine, "before_cursor_execute", count)
        return counter["n"]

    measure()  # 예열
    before = measure()
    for _ in range(4):
        create_user(admin)
    assert measure() == before


# ---------------------------------------------------------------- /auth/me · 로그인 `roleRefs`


def test_role_refs_in_me_and_login_are_active_roles_of_this_company_only(env: Env) -> None:
    admin = env.user("A", "admin")
    custom = make_role(env, admin.company_id, name="내 새 역할")
    off = make_role(env, admin.company_id, name="꺼질 역할")
    created = create_user(admin, roles=("SALES_REP", custom, off))
    user = login_as(env, admin, created)
    # 다른 기업에 같은 사용자가 아닌 별개 역할이 있어도 섞이지 않는다
    make_role(env, env.user("B", "admin").company_id, name="B 기업 역할")

    me = user.get("/api/v1/auth/me").json()
    assert me["roles"] == sorted([custom, off, "SALES_REP"])
    assert {r["code"]: r["name"] for r in me["roleRefs"]} == {
        custom: "내 새 역할",
        off: "꺼질 역할",
        "SALES_REP": "영업 담당자",
    }
    assert [r["code"] for r in me["roleRefs"]] == me["roles"]  # roles와 같은 집합·순서

    owner_exec(env, admin.company_id, "UPDATE role SET is_active = false WHERE code = :c", c=off)
    me = user.get("/api/v1/auth/me").json()
    assert off not in me["roles"] and off not in [r["code"] for r in me["roleRefs"]]
    assert [r["code"] for r in me["roleRefs"]] == me["roles"]

    from tests.rbac.conftest import new_client

    res = new_client(env.app).post(
        "/api/v1/auth/login", json={"email": created["email"], "password": "settled-pw-123456"}
    )
    assert res.status_code == 200, res.text
    body = res.json()
    assert [r["code"] for r in body["roleRefs"]] == body["roles"] and off not in body["roles"]


def test_default_roles_have_role_refs_with_seed_names(env: Env) -> None:
    for key, code, name in (
        ("admin", "ADMIN", "운영 관리자"),
        ("rep", "SALES_REP", "영업 담당자"),
        ("manager", "SALES_MANAGER", "영업 관리자"),
        ("integration", "INTEGRATION_OPERATOR", "연동 운영자"),
    ):
        me = env.user("A", key).get("/api/v1/auth/me").json()
        assert me["roleRefs"] == [{"code": code, "name": name}]
