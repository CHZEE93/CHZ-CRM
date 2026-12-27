"""P6 BE-A3: 역할 비활성화·재활성화·기본값 복원, `availableActions` 전수 대조, Task·활동 조회 묶음 규칙
(docs/project/tasks/P6-roles-stages.md A-2·A-4·A-6·A-8·A-9·A-12). 실제 두 트랜잭션 경합은 `test_roles_a3_races.py`.

역할 설정은 기업마다라 시험끼리 섞이지 않게 **시험마다 새 기업**(`new_company_admins`)을 만든다.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import select

from chz_crm.modules.iam.application import rbac_admin, role_admin
from chz_crm.modules.iam.domain import role_rules
from chz_crm.modules.iam.domain.rbac import ROLE_GRANTS, RoleCode
from chz_crm.modules.iam.infrastructure.rbac_models import Role
from chz_crm.provisioning import seed_company
from chz_crm.shared.locking import LockMode, LockOrderViolation, tracker_of
from chz_crm.shared.tenancy import TenantContext
from tests.admin.conftest import (
    INITIAL_PASSWORD,
    USERS,
    call,
    create_user,
    get_user,
    login_as,
    new_company_admins,
)
from tests.admin.test_roles_a2 import (
    ROLES,
    action,
    audit_rows,
    default_grants,
    detail,
    editable_grants,
    errors_of,
    grants,
    new_role,
    put_perms,
    role_id,
    roles,
)
from tests.conftest import T0
from tests.customer.conftest import Env, User
from tests.f04.conftest import PASSWORD
from tests.rbac.conftest import login_client

REQUESTS = "/api/v1/integration/requests"
STATE_ACTIONS = ("deactivate", "reactivate", "restore-defaults")


def role_action(admin: User, role: dict[str, Any], name: str, **kw: Any) -> Response:
    version = kw.pop("version", role["version"])
    return call(admin, "POST", f"{ROLES}/{role['id']}/actions/{name}", None, version=version, **kw)


def assign(admin: User, user_id: Any, codes: list[str]) -> Response:
    version = get_user(admin, user_id)["version"]
    return call(admin, "PUT", f"{USERS}/{user_id}/roles", {"roles": codes}, version=version)


def set_member_active(admin: User, user_id: Any, active: bool) -> None:
    version = get_user(admin, user_id)["version"]
    name = "reactivate" if active else "deactivate"
    res = call(admin, "POST", f"{USERS}/{user_id}/actions/{name}", None, version=version)
    assert res.status_code == 200, res.text


def conflict_code(res: Response) -> str:
    assert res.status_code == 409, res.text
    code: str = res.json()["code"]
    return code


# ---------------------------------------------------------------- Task·활동 조회 묶음 규칙 (API)


def test_task_and_activity_reads_follow_both_lead_and_opportunity_reads(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3bound")
    role = new_role(admin, "SALES_MANAGER")
    base = editable_grants(role)
    # lead.read를 빼면 task.read·activity.read와 그 행위가 모두 거부된다(Lead 행위도)
    without_lead = [p for p in base if not p[0].startswith("lead.")]
    res = put_perms(admin, role, without_lead)
    bad = {without_lead[int(f[12:-1])][0] for f, _c in errors_of(res)}
    assert {"task.read", "activity.read"} <= bad
    assert all(p.startswith(("task.", "activity.")) for p in bad), bad
    assert {c for _f, c in errors_of(res)} == {"PERMISSION_NOT_ASSIGNABLE"}
    # opportunity.read만 OWN으로 줄이면 COMPANY로 남긴 Task·활동 조회가 거부된다
    narrowed = [(p, "OWN") if p == "opportunity.read" else (p, s) for p, s in base]
    res = put_perms(admin, role, narrowed)
    bad = {narrowed[int(f[12:-1])][0] for f, _c in errors_of(res)}
    assert {"task.read", "activity.read", "report.read"} <= bad
    assert detail(admin, role["id"])["version"] == role["version"]  # 아무것도 바뀌지 않았다
    # 둘 다 OWN으로 줄이고 Task·활동도 OWN이면 통과
    both_own = [
        (p, "OWN")
        if p.startswith(("lead.", "opportunity.", "task.", "activity.", "report.", "quotation."))
        else (p, s)
        for p, s in base
    ]
    ok = put_perms(admin, role, both_own)
    assert ok.status_code == 200, ok.text


# ---------------------------------------------------------------- 견적 조회 묶음 규칙 (Architect 판정, A-5 보강)


def test_default_role_tables_have_no_bound_violation_including_quotation_reads() -> None:
    """기본 역할 4종(시드 권한표 = 기본값 복원 결과) 모두 묶음 규칙 위반 0 — 묶인 모든 행의 저장 범위가 묶는 조회로
    줄어들지 않는다(`quotation.read`·`quotation.evidence.read`·Task·활동 포함)."""
    for code in RoleCode:
        table = ROLE_GRANTS[code]
        for grant in table:
            if role_rules.scope_bound(grant.permission) is None:
                continue
            assert role_rules.effective_scope(table, grant.permission) is grant.scope, (
                code,
                grant,
            )


def test_quotation_reads_are_bound_to_opportunity_read_chained() -> None:
    """`quotation.read` ≤ `opportunity.read`(FULL), `quotation.evidence.read` ≤ 둘 중 좁은 쪽. 견적의 다른 행위는
    `quotation.read`에 묶인 채 연쇄로 따라온다 — 조회와 행위가 함께 넓으면 둘 다 위반."""
    _, violations = role_rules.check_replacement(
        [
            ("opportunity.read", "OWN"),
            ("quotation.read", "COMPANY"),
            ("quotation.send", "COMPANY"),
            ("quotation.evidence.read", "COMPANY"),
        ],
        [],
    )
    assert [(v.field, v.message) for v in violations] == [
        ("permissions[1]", "opportunity.read 권한의 범위(본인(OWN))보다 넓게 줄 수 없습니다."),
        ("permissions[2]", "quotation.read 권한의 범위(본인(OWN))보다 넓게 줄 수 없습니다."),
        (
            "permissions[3]",
            "opportunity.read·quotation.read 권한의 범위 중 좁은 쪽(본인(OWN))보다 넓게 줄 수 없습니다.",
        ),
    ]
    _, violations = role_rules.check_replacement(
        [("quotation.read", "OWN"), ("quotation.create", "OWN")], []
    )
    assert [(v.field, v.message) for v in violations] == [
        ("permissions[0]", "opportunity.read 권한(전체 보기)이 없어 이 권한을 줄 수 없습니다."),
        ("permissions[1]", "quotation.read 권한(전체 보기)이 없어 이 권한을 줄 수 없습니다."),
    ]
    ok, violations = role_rules.check_replacement(
        [
            ("opportunity.read", "COMPANY"),
            ("quotation.read", "OWN"),
            ("quotation.evidence.read", "OWN"),
        ],
        [],
    )
    assert violations == [] and ok is not None


def test_quotation_reads_wider_than_or_without_opportunity_read_are_422(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3quote")
    role = new_role(admin, "SALES_MANAGER")
    base = editable_grants(role)
    quotation = {p for p, _s in base if p.startswith("quotation.")}
    assert {"quotation.read", "quotation.evidence.read", "quotation.send"} <= quotation
    # opportunity.read만 OWN으로 줄이고 견적 조회를 COMPANY로 두면 422(견적 권한 모두 — 연쇄)
    narrowed = [(p, "OWN") if p == "opportunity.read" else (p, s) for p, s in base]
    res = put_perms(admin, role, narrowed)
    bad = {narrowed[int(f[12:-1])][0] for f, _c in errors_of(res)}
    assert quotation <= bad, quotation - bad
    assert {c for _f, c in errors_of(res)} == {"PERMISSION_NOT_ASSIGNABLE"}
    # opportunity.read를 빼면서 quotation.*을 두면 422
    without = [(p, s) for p, s in base if p != "opportunity.read"]
    res = put_perms(admin, role, without)
    bad = {without[int(f[12:-1])][0] for f, _c in errors_of(res)}
    assert quotation <= bad, quotation - bad
    assert detail(admin, role["id"])["version"] == role["version"]  # 아무것도 바뀌지 않았다
    rows = {r["permission"]: r for r in role["permissions"]}
    assert rows["quotation.read"]["scopeBoundBy"] == ["opportunity.read"]
    assert rows["quotation.evidence.read"]["scopeBoundBy"] == ["opportunity.read", "quotation.read"]
    assert rows["quotation.send"]["scopeBoundBy"] == ["quotation.read"]
    assert {rows[p]["scopeBoundMode"] for p in quotation} == {"AT_MOST"}


def test_notice_is_only_on_the_integration_read_row(env: Env) -> None:
    """편집표 `notice`: 묶지 않은 `integration.read`의 노출 안내만 서버가 내린다(문구 상수 한 곳).
    모든 역할에서 같은 값이다."""
    admin, _ = new_company_admins(env, 2, "a3notice")
    for code in ("ADMIN", "SALES_REP", "INTEGRATION_OPERATOR"):
        role = detail(admin, role_id(admin, code))
        notices = {r["permission"]: r["notice"] for r in role["permissions"] if r["notice"]}
        assert notices == {"integration.read": role_rules.INTEGRATION_READ_NOTICE}, code
    assert role_rules.INTEGRATION_READ_NOTICE == (
        "회사 전체 연동 요청의 견적 내용(고객, 금액, 단가)이 보입니다."
    )
    custom = new_role(admin, "INTEGRATION_OPERATOR")
    assert {r["permission"] for r in custom["permissions"] if r["notice"]} == {"integration.read"}


def test_copies_of_every_default_role_pass_the_rules_unchanged(env: Env) -> None:
    """기본 역할(ADMIN 제외)의 복사본 편집 가능 권한을 그대로 보내면 통과하고 바뀌는 것이 없다."""
    admin, _ = new_company_admins(env, 2, "a3copies")
    for code in ("SALES_REP", "SALES_MANAGER", "INTEGRATION_OPERATOR"):
        role = new_role(admin, code)
        assert grants(role) == default_grants(RoleCode(code))
        res = put_perms(admin, role, editable_grants(role))
        assert res.status_code == 200, (code, res.text)
        assert res.json()["version"] == role["version"], code
    assert role_id(admin, "SALES_REP")


# ---------------------------------------------------------------- availableActions ↔ 실제 결과 전수 대조


def _cases(env: Env) -> dict[str, Callable[[], tuple[User, dict[str, Any]]]]:
    """역할 종류 × 상태 × 자기 역할 여부. 부를 때마다 새 상태를 만든다(행위가 상태를 바꾸므로)."""
    first, other = new_company_admins(env, 2, "a3matrix")
    box: dict[str, User] = {"actor": first}

    def give_actor(codes: list[str]) -> None:
        """다른 관리자가 actor에게 역할을 준다. 역할 배정은 그 사람의 세션을 끊으므로 다시 로그인한다."""
        assert assign(other, first.user_id, codes).status_code == 200
        client, csrf = login_client(env.app, first.email, PASSWORD)
        box["actor"] = replace(first, client=client, csrf=csrf)

    # actor에게 SALES_REP을 더 준다 — 자기 시스템 역할 사례
    give_actor(["ADMIN", "SALES_REP"])

    def actor() -> User:
        return box["actor"]

    def system(code: str) -> Callable[[], tuple[User, dict[str, Any]]]:
        return lambda: (actor(), detail(actor(), role_id(actor(), code)))

    def custom_free() -> tuple[User, dict[str, Any]]:
        a = actor()
        return a, new_role(a, "SALES_MANAGER")

    def custom_assigned() -> tuple[User, dict[str, Any]]:
        a = actor()
        role = new_role(a, "SALES_MANAGER")
        create_user(a, roles=(role["code"],))
        return a, detail(a, role["id"])

    def custom_inactive() -> tuple[User, dict[str, Any]]:
        a = actor()
        role = new_role(a, "SALES_MANAGER")
        res = role_action(a, role, "deactivate")
        assert res.status_code == 200, res.text
        return a, res.json()

    def custom_self() -> tuple[User, dict[str, Any]]:
        a = actor()
        role = new_role(a, "SALES_MANAGER")
        give_actor(["ADMIN", "SALES_REP", role["code"]])
        return actor(), detail(actor(), role["id"])

    def custom_inactive_held_by_inactive_member() -> tuple[User, dict[str, Any]]:
        a = actor()
        role = new_role(a, "SALES_MANAGER")
        member = create_user(a, roles=(role["code"],))
        set_member_active(a, member["id"], False)
        res = role_action(a, detail(a, role["id"]), "deactivate")
        assert res.status_code == 200, res.text  # 비활성 구성원만 가진 역할은 끌 수 있다
        return a, res.json()

    return {
        "ADMIN(자기 역할)": system("ADMIN"),
        "SALES_REP(자기 역할)": system("SALES_REP"),
        "SALES_MANAGER": system("SALES_MANAGER"),
        "INTEGRATION_OPERATOR": system("INTEGRATION_OPERATOR"),
        "새 역할(배정 없음)": custom_free,
        "새 역할(활성 구성원 배정)": custom_assigned,
        "새 역할(꺼짐)": custom_inactive,
        "새 역할(자기 역할)": custom_self,
        "새 역할(꺼짐, 비활성 구성원만)": custom_inactive_held_by_inactive_member,
    }


EXPECTED: dict[str, dict[str, str | None]] = {
    # 행위 → None(가능) / 거부 코드. restore-defaults 항목이 없는 경우는 "absent"
    "ADMIN(자기 역할)": {
        "deactivate": "SYSTEM_ROLE_PROTECTED",
        "reactivate": "SYSTEM_ROLE_PROTECTED",
        "restore-defaults": "SYSTEM_ROLE_PROTECTED",
    },
    "SALES_REP(자기 역할)": {
        "deactivate": "SYSTEM_ROLE_PROTECTED",
        "reactivate": "SYSTEM_ROLE_PROTECTED",
        "restore-defaults": "SELF_CHANGE_FORBIDDEN",
    },
    "SALES_MANAGER": {
        "deactivate": "SYSTEM_ROLE_PROTECTED",
        "reactivate": "SYSTEM_ROLE_PROTECTED",
        "restore-defaults": None,
    },
    "INTEGRATION_OPERATOR": {
        "deactivate": "SYSTEM_ROLE_PROTECTED",
        "reactivate": "SYSTEM_ROLE_PROTECTED",
        "restore-defaults": None,
    },
    "새 역할(배정 없음)": {
        "deactivate": None,
        "reactivate": "INVALID_STATE_TRANSITION",
        "restore-defaults": "absent",
    },
    "새 역할(활성 구성원 배정)": {
        "deactivate": "ROLE_IN_USE",
        "reactivate": "INVALID_STATE_TRANSITION",
        "restore-defaults": "absent",
    },
    "새 역할(꺼짐)": {
        "deactivate": "INVALID_STATE_TRANSITION",
        "reactivate": None,
        "restore-defaults": "absent",
    },
    "새 역할(자기 역할)": {
        "deactivate": "SELF_CHANGE_FORBIDDEN",
        "reactivate": "SELF_CHANGE_FORBIDDEN",
        "restore-defaults": "absent",
    },
    "새 역할(꺼짐, 비활성 구성원만)": {
        "deactivate": "INVALID_STATE_TRANSITION",
        "reactivate": None,
        "restore-defaults": "absent",
    },
}


def test_available_actions_match_the_actual_result_for_every_case(env: Env) -> None:
    """역할 종류 × 상태 × 자기 역할 여부마다: `availableActions`의 enabled·reasonCode = 실제 요청의 결과.
    항목이 없는 `restore-defaults`(새 역할)는 실제 요청이 409 `INVALID_STATE_TRANSITION`."""
    for name, make in _cases(env).items():
        for act in STATE_ACTIONS:
            actor, role = make()
            listed = {a["action"]: a for a in role["availableActions"]}
            expected = EXPECTED[name][act]
            if expected == "absent":
                assert act not in listed, (name, act)
                assert conflict_code(role_action(actor, role, act)) == "INVALID_STATE_TRANSITION"
                continue
            assert listed[act]["enabled"] is (expected is None), (name, act, listed[act])
            assert listed[act]["reasonCode"] == expected, (name, act, listed[act])
            res = role_action(actor, role, act)
            if expected is None:
                assert res.status_code == 200, (name, act, res.text)
            else:
                assert conflict_code(res) == expected, (name, act)
                assert detail(actor, role["id"])["version"] == role["version"], (name, act)


# ---------------------------------------------------------------- 비활성화·재활성화


def test_deactivate_and_reactivate_a_new_role(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3state")
    role = new_role(admin, "SALES_REP", "끌 역할")
    member = create_user(admin, roles=("SALES_REP",))

    assert call(admin, "POST", f"{ROLES}/{role['id']}/actions/deactivate").status_code == 428
    assert role_action(admin, role, "deactivate", version=role["version"] + 5).status_code == 412
    off = role_action(admin, role, "deactivate")
    assert off.status_code == 200, off.text
    body = off.json()
    assert body["isActive"] is False and body["version"] == role["version"] + 1
    assert off.headers["ETag"] == f'"{body["version"]}"'
    assert grants(body) == grants(role)  # 권한 행은 그대로
    assert action(body, "deactivate")["reasonCode"] == "INVALID_STATE_TRANSITION"
    assert action(body, "reactivate")["enabled"] is True
    [log] = audit_rows(admin, role["id"], "role.deactivate")
    assert log["changes"] == {"isActive": [True, False]}

    # 꺼진 역할: 기본 목록에서 빠지고(includeInactive면 나온다) 배정·생성 422
    assert role["code"] not in roles_active(admin)
    assert roles(admin)[role["code"]]["isActive"] is False
    res = assign(admin, member["id"], [role["code"]])
    assert errors_of(res) == [("roles", "INVALID_CHOICE")]
    res = call(
        admin,
        "POST",
        USERS,
        {
            "email": "a3-off@admin.test",
            "displayName": "가상 사용자",
            "password": INITIAL_PASSWORD,
            "roles": [role["code"]],
        },
    )
    assert errors_of(res) == [("roles", "INVALID_CHOICE")]

    on = role_action(admin, body, "reactivate")
    assert on.status_code == 200, on.text
    assert on.json()["isActive"] is True and on.json()["version"] == body["version"] + 1
    [log] = audit_rows(admin, role["id"], "role.reactivate")
    assert log["changes"] == {"isActive": [False, True]}
    assert assign(admin, member["id"], [role["code"]]).status_code == 200


def roles_active(admin: User) -> set[str]:
    res = admin.get(ROLES)
    assert res.status_code == 200, res.text
    return {i["code"] for i in res.json()["items"]}


def test_role_in_use_by_an_active_member_is_409_with_assigned_count(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3inuse")
    role = new_role(admin, "SALES_REP", "사용 중 역할")
    a = create_user(admin, roles=(role["code"],))
    create_user(admin, roles=("SALES_REP", role["code"]))
    role = detail(admin, role["id"])
    assert role["assignedCount"] == 2
    assert action(role, "deactivate") == {
        "action": "deactivate",
        "enabled": False,
        "reasonCode": "ROLE_IN_USE",
    }
    res = role_action(admin, role, "deactivate")
    assert res.status_code == 409 and res.json()["code"] == "ROLE_IN_USE"
    assert res.json()["assignedCount"] == 2
    assert "email" not in res.text and "displayName" not in res.text
    assert detail(admin, role["id"])["version"] == role["version"]
    # 한 명은 역할을 바꾸고 한 명은 비활성화 — 활성 구성원 0이면 끌 수 있다
    assert assign(admin, a["id"], ["SALES_REP"]).status_code == 200
    users = admin.get(USERS, role=role["code"]).json()["items"]
    [b] = users
    set_member_active(admin, b["id"], False)
    role = detail(admin, role["id"])
    assert role["assignedCount"] == 0
    assert role_action(admin, role, "deactivate").status_code == 200


def test_inactive_role_gives_no_permissions_even_after_its_member_is_reactivated(env: Env) -> None:
    """A-2 안전장치·A-6: 비활성 구성원만 가진 역할을 끈 뒤 그 구성원을 다시 켜도 꺼진 역할의 권한은 생기지 않는다.
    관리자 사용자 상세는 배정된 역할 코드를 그대로 보여 주고(바꿀 수 있게), `/auth/me`는 활성 역할만."""
    admin, _ = new_company_admins(env, 2, "a3safety")
    role = new_role(admin, "SALES_MANAGER", "끈 뒤 남은 역할")
    created = create_user(admin, roles=("SALES_REP", role["code"]))
    member = login_as(env, admin, created)
    assert set(member.get("/api/v1/auth/me").json()["roles"]) == {"SALES_REP", role["code"]}
    set_member_active(admin, created["id"], False)
    assert role_action(admin, detail(admin, role["id"]), "deactivate").status_code == 200
    set_member_active(admin, created["id"], True)

    member = login_as(env, admin, created)
    me = member.get("/api/v1/auth/me").json()
    assert me["roles"] == ["SALES_REP"]
    assert [r["code"] for r in me["roleRefs"]] == ["SALES_REP"]
    assert {(p["permission"], p["scope"], p["accessLevel"]) for p in me["permissions"]} == (
        default_grants(RoleCode.SALES_REP)
    )
    assert member.get("/api/v1/opportunities").status_code == 200  # SALES_REP 권한(OWN)은 그대로
    assert get_user(admin, created["id"])["roles"] == ["SALES_REP", role["code"]]
    # 활성 구성원이 꺼진 역할을 가진 상태 — 다시 켜면 배정 수에 잡힌다(끄기 전 상태로)
    assert roles(admin)[role["code"]]["assignedCount"] == 1


def test_other_company_role_is_404_for_state_actions(env: Env) -> None:
    admin_a, _ = new_company_admins(env, 2, "a3fa")
    admin_b, _ = new_company_admins(env, 2, "a3fb")
    foreign = new_role(admin_b, "SALES_REP")
    for act in STATE_ACTIONS:
        assert role_action(admin_a, foreign, act).status_code == 404, act
    sys_b = detail(admin_b, role_id(admin_b, "SALES_REP"))
    assert role_action(admin_a, sys_b, "restore-defaults").status_code == 404


# ---------------------------------------------------------------- 기본값 복원 (A-8)


def test_restore_defaults_returns_a_system_role_to_the_seed_table(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3restore")
    rep = detail(admin, role_id(admin, "SALES_REP"))
    edited = put_perms(
        admin,
        rep,
        [
            *[p for p in editable_grants(rep) if p[0] != "quotation.send"],
            ("integration.read", "COMPANY"),
        ],
    )
    assert edited.status_code == 200, edited.text
    edited_body = edited.json()

    assert call(admin, "POST", f"{ROLES}/{rep['id']}/actions/restore-defaults").status_code == 428
    stale = role_action(admin, edited_body, "restore-defaults", version=rep["version"])
    assert stale.status_code == 412
    res = role_action(admin, edited_body, "restore-defaults")
    assert res.status_code == 200, res.text
    restored = res.json()
    assert grants(restored) == default_grants(RoleCode.SALES_REP)
    assert restored["version"] == edited_body["version"] + 1
    [log] = audit_rows(admin, rep["id"], "role.restore_defaults")
    assert log["changes"] == {
        "permissions": [["integration.read:COMPANY:FULL"], ["quotation.send:OWN:FULL"]]
    }
    # 복원 결과도 규칙(A-3~A-5, Task·활동 묶음)을 만족한다 — 그대로 다시 보내면 통과·변화 없음
    again_put = put_perms(admin, restored, editable_grants(restored))
    assert again_put.status_code == 200 and again_put.json()["version"] == restored["version"]
    # 이미 기본값: 200, version·감사 그대로
    again = role_action(admin, restored, "restore-defaults")
    assert again.status_code == 200 and again.json()["version"] == restored["version"]
    assert len(audit_rows(admin, rep["id"], "role.restore_defaults")) == 1


def test_restored_permissions_apply_on_the_next_request_of_the_same_session(env: Env) -> None:
    """A-6: 복원으로 권한이 빠지면 그 역할 사용자의 같은 세션 다음 요청이 403."""
    admin, _ = new_company_admins(env, 2, "a3restore403")
    created = create_user(admin, roles=("SALES_REP",))
    rep_user = login_as(env, admin, created)
    rep = detail(admin, role_id(admin, "SALES_REP"))
    added = put_perms(admin, rep, [*editable_grants(rep), ("integration.read", "COMPANY")])
    assert added.status_code == 200, added.text
    assert rep_user.get(REQUESTS).status_code == 200
    assert role_action(admin, added.json(), "restore-defaults").status_code == 200
    nxt = rep_user.get(REQUESTS)
    assert nxt.status_code == 403 and nxt.json()["code"] == "FORBIDDEN"
    assert rep_user.get("/api/v1/auth/me").status_code == 200  # 세션은 그대로


# ---------------------------------------------------------------- A-9 provisioning 재실행


def test_provisioning_rerun_keeps_inactive_roles_and_restored_or_edited_tables(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3seed")
    off = new_role(admin, "SALES_REP", "꺼 둔 역할")
    assert role_action(admin, off, "deactivate").status_code == 200
    manager = detail(admin, role_id(admin, "SALES_MANAGER"))
    edited = put_perms(
        admin, manager, [p for p in editable_grants(manager) if p[0] != "account.transfer"]
    )
    assert edited.status_code == 200, edited.text
    rep = detail(admin, role_id(admin, "SALES_REP"))
    changed = put_perms(admin, rep, [p for p in editable_grants(rep) if p[0] != "task.create"])
    assert role_action(admin, changed.json(), "restore-defaults").status_code == 200
    before = {c: detail(admin, i["id"]) for c, i in roles(admin).items()}

    for _ in range(2):
        with env.owner_engine.begin() as conn:
            seed_company(conn, company_id=admin.company_id, now=T0)

    after = {c: detail(admin, i["id"]) for c, i in roles(admin).items()}
    assert after == before
    assert after[off["code"]]["isActive"] is False
    assert ("account.transfer", "COMPANY", "FULL") not in grants(after["SALES_MANAGER"])
    assert grants(after["SALES_REP"]) == default_grants(RoleCode.SALES_REP)


def test_default_grants_preview_equals_the_table_after_restore(env: Env) -> None:
    """편집표 `defaultGrants`로 예상한 표 = 복원 뒤 `grants`(시스템 역할 전부). 운영 관리자·새 역할은 모든 행 null."""
    admin, _ = new_company_admins(env, 2, "a3preview")
    for code in ("SALES_REP", "SALES_MANAGER", "INTEGRATION_OPERATOR"):
        role = detail(admin, role_id(admin, code))
        changed = put_perms(
            admin,
            role,
            [p for p in editable_grants(role) if p[0].endswith(".read")],  # 행위 권한을 모두 뺀다
        )
        assert changed.status_code == 200, (code, changed.text)
        before = changed.json()
        preview = {r["permission"]: r["defaultGrants"] for r in before["permissions"]}
        assert all(v is not None for v in preview.values()), code
        res = role_action(admin, before, "restore-defaults")
        assert res.status_code == 200, (code, res.text)
        after = {r["permission"]: r["grants"] for r in res.json()["permissions"]}
        assert after == preview, code
        # 복원 뒤에도 미리 보기는 같은 표(= 지금 값)
        assert {r["permission"]: r["defaultGrants"] for r in res.json()["permissions"]} == after
    for role in (detail(admin, role_id(admin, "ADMIN")), new_role(admin, "SALES_REP")):
        assert all(r["defaultGrants"] is None for r in role["permissions"]), role["code"]
    rep = detail(admin, role_id(admin, "SALES_REP"))
    opp = next(r for r in rep["permissions"] if r["permission"] == "opportunity.read")
    assert opp["defaultGrants"] == [{"scope": "OWN", "accessLevel": "FULL"}]


# ---------------------------------------------------------------- 배정 잠금과 잠금 순서 추적기 (Architect 검수 M1)


def test_assignment_locks_are_recorded_by_the_lock_order_tracker(env: Env) -> None:
    """역할 배정은 `company_membership FOR UPDATE` → `role FOR SHARE`를 모두 `lock_rows`로 잡는다 — 추적기에 순서대로
    남고, 역할을 먼저 잡은 트랜잭션에서 배정하면 추적기가 순서 위반으로 막는다(membership 잠금이 보이기 때문)."""
    admin, _ = new_company_admins(env, 2, "a3track")
    member = create_user(admin)
    tenant = TenantContext(company_id=admin.company_id, user_id=admin.user_id)

    def assign_in_order(s: Any) -> None:
        assert rbac_admin.assign_roles(
            s,
            company_id=admin.company_id,
            user_id=UUID(member["id"]),
            roles=["SALES_MANAGER"],
            now=T0,
        )
        tracker = tracker_of(s)
        held = {(table, mode) for (table, _id), mode in tracker.held.items()}
        assert held == {("company_membership", LockMode.UPDATE), ("role", LockMode.SHARE)}
        assert tracker.last is not None and tracker.last[1] == "role"
        assert tracker.violations == []

    env.database.unit_of_work(now=T0, tenant=tenant).run(assign_in_order)

    def role_first(s: Any) -> None:
        rid = s.scalar(select(Role.id).where(Role.code == RoleCode.SALES_REP.value))
        role_admin.lock_roles(s, [rid], LockMode.SHARE)
        with pytest.raises(LockOrderViolation, match="company_membership"):
            rbac_admin.assign_roles(
                s,
                company_id=admin.company_id,
                user_id=UUID(member["id"]),
                roles=["SALES_REP"],
                now=T0,
            )

    env.database.unit_of_work(now=T0, tenant=tenant).run(role_first)
    assert get_user(admin, member["id"])["roles"] == [
        "SALES_MANAGER"
    ]  # 막힌 배정은 아무것도 바꾸지 않았다
