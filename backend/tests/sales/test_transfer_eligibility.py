"""P7 BE-6 Lead·영업기회 단건 이관·재개의 새 담당자 자격(P7 §6-2, api-conventions v1.0.36 §3·§3.3).

새 담당자는 활성 구성원이고 활성 역할로 그 종류의 조회 권한(Lead `lead.read`, 영업기회 `opportunity.read`)을 FULL로
가져야 한다. 아니면 422 `ownerUserId`·`INVALID_CHOICE`(비활성은 기존 409 `INACTIVE_ASSIGNEE`). 판정은 한 함수
(`reopen_owner.owner_kind_errors` → `iam.can_own_kind` → `owner_read_permissions`)이고 `/lookups/assignable-members`의
`leadTransferEligible`·`opportunityTransferEligible`도 같은 원천이다 — 화면 후보와 서버 판정이 같은지 대조한다.
비활성화와 함께 하는 기존 일괄 이관(두 권한 모두, `INVALID_VALUE`)은 `tests/admin/test_deactivation_guard.py`가 본다.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest

from tests.admin.conftest import create_user
from tests.admin.test_roles_a1 import make_role
from tests.customer.conftest import Env, User, create_account, if_match
from tests.lead.conftest import LEADS, create_lead
from tests.sales.conftest import OPPS, create_opportunity
from tests.sales.pipeline_support import owner_exec
from tests.sales.test_reopen_owner import closed, deactivate, reopen

ASSIGNABLE = "/api/v1/lookups/assignable-members"


def _role(
    env: Env, *, copy_of: str, drop: tuple[str, ...] = (), summary: tuple[str, ...] = ()
) -> str:
    """시험 자료: 기본 역할을 복사하고 권한 행을 직접 빼거나 SUMMARY로 바꾼다(역할 편집 API는 권한을 묶는다)."""
    company = env.companies["A"]
    code = make_role(env, company, copy_of=copy_of)
    for permission in drop:
        owner_exec(
            env,
            company,
            "DELETE FROM role_permission WHERE permission = :p AND role_id = "
            "(SELECT id FROM role WHERE code = :c)",
            p=permission,
            c=code,
        )
    for permission in summary:
        owner_exec(
            env,
            company,
            "UPDATE role_permission SET access_level = 'SUMMARY' WHERE permission = :p AND role_id = "
            "(SELECT id FROM role WHERE code = :c)",
            p=permission,
            c=code,
        )
    return code


def _people(env: Env) -> dict[str, tuple[str, bool, bool]]:
    """이름 → (user id, Lead 자격, 영업기회 자격)."""
    admin = env.user("A", "admin")
    lead_only = _role(env, copy_of="SALES_REP", drop=("opportunity.read",))
    opp_only = _role(env, copy_of="SALES_REP", drop=("lead.read",))
    summary_lead = _role(env, copy_of="SALES_REP", summary=("lead.read",))
    switched_off = _role(env, copy_of="SALES_MANAGER")
    people = {
        "rep": (("SALES_REP",), True, True),
        "manager": (("SALES_MANAGER",), True, True),
        "integration": (("INTEGRATION_OPERATOR",), False, False),
        "admin-only": (("ADMIN",), False, False),
        "lead-only": ((lead_only,), True, False),
        "opportunity-only": ((opp_only,), False, True),
        "summary-lead": ((summary_lead,), False, True),
        "switched-off": ((switched_off,), False, False),
        "union": (("INTEGRATION_OPERATOR", lead_only), True, False),
    }
    out = {
        name: (create_user(admin, roles=roles)["id"], lead_ok, opp_ok)
        for name, (roles, lead_ok, opp_ok) in people.items()
    }
    owner_exec(
        env, env.companies["A"], "UPDATE role SET is_active = false WHERE code = :c", c=switched_off
    )
    return out


def _transfer(manager: User, kind: str, record: dict[str, Any], to: str) -> Any:
    path = LEADS if kind == "lead" else OPPS
    return manager.post(
        f"{path}/{record['id']}/actions/transfer",
        json={"ownerUserId": to},
        headers=if_match(record["version"]),
    )


def _fresh(manager: User, kind: str) -> dict[str, Any]:
    if kind == "lead":
        return create_lead(manager)
    return create_opportunity(manager, create_account(manager)["id"])


def _invalid_choice(res: Any) -> bool:
    if res.status_code != 422:
        return False
    errors = res.json()["errors"]
    return [(e["field"], e["code"]) for e in errors] == [("ownerUserId", "INVALID_CHOICE")]


def test_lookup_flags_and_single_transfer_agree_for_every_kind(env: Env) -> None:
    manager = env.user("A", "manager")
    people = _people(env)
    items = {i["userId"]: i for i in manager.get(ASSIGNABLE).json()["items"]}
    for name, (user_id, lead_ok, opp_ok) in people.items():
        item = items[user_id]
        assert (item["leadTransferEligible"], item["opportunityTransferEligible"]) == (
            lead_ok,
            opp_ok,
        ), name
        assert item["transferEligible"] is (lead_ok and opp_ok), name  # 일괄 이관(둘 다)
        for kind, expected in (("lead", lead_ok), ("opportunity", opp_ok)):
            record = _fresh(manager, kind)
            res = _transfer(manager, kind, record, user_id)
            if expected:
                assert res.status_code == 200, (name, kind, res.text)
                assert res.json()["owner"]["id"] == user_id
            else:
                assert _invalid_choice(res), (name, kind, res.text)
                path = LEADS if kind == "lead" else OPPS
                after = manager.get(f"{path}/{record['id']}").json()
                assert after["owner"]["id"] == record["owner"]["id"]  # 바뀌지 않았다
                assert after["version"] == record["version"]


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reopen_and_single_transfer_give_the_same_result(env: Env, kind: str) -> None:
    manager = env.user("A", "manager")
    people = _people(env)
    for name in ("lead-only", "opportunity-only", "rep"):
        user_id, lead_ok, opp_ok = people[name]
        expected = lead_ok if kind == "lead" else opp_ok
        moved = _transfer(manager, kind, _fresh(manager, kind), user_id)
        record = closed(env, kind, env.user("A", "rep").user_id)
        reopened = reopen(manager, kind, record, ownerUserId=user_id)
        assert (moved.status_code == 200) is expected, (name, moved.text)
        assert (reopened.status_code == 200) is expected, (name, reopened.text)
        if not expected:
            assert _invalid_choice(moved) and _invalid_choice(reopened), name


def test_same_owner_is_unchanged_and_inactive_target_stays_409(env: Env) -> None:
    manager = env.user("A", "manager")
    lead = _fresh(manager, "lead")
    same = _transfer(manager, "lead", lead, lead["owner"]["id"])
    assert same.status_code == 200 and same.json()["version"] == lead["version"]

    member = UUID(create_user(env.user("A", "admin"), roles=("SALES_REP",))["id"])
    deactivate(env, member)
    for kind in ("lead", "opportunity"):
        res = _transfer(manager, kind, _fresh(manager, kind), str(member))
        assert res.status_code == 409 and res.json()["code"] == "INACTIVE_ASSIGNEE", res.text


def test_other_company_member_is_409_not_422(env: Env) -> None:
    manager = env.user("A", "manager")
    other = env.user("B", "rep")
    res = _transfer(manager, "lead", _fresh(manager, "lead"), str(other.user_id))
    assert res.status_code == 409 and res.json()["code"] == "INACTIVE_ASSIGNEE", res.text
