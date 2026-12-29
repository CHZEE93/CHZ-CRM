"""P7 BE-7 담당자 경고 `ownershipWarnings`·`ownershipWarningsTotal`
(P7 §6-1, 오너 C-8 — 막지 않고 경고만, api-conventions v1.0.36).

세 응답: `PUT /admin/roles/{id}/permissions`, `POST /admin/roles/{id}/actions/restore-defaults`,
`PUT /admin/users/{id}/roles`. 건수는 **변경 뒤 상태** 기준이다 — 그 사람이 지금 읽을 수 없는 종류의 열린 건수를 실제로
센다(변경 전후 차이가 아니다, 앞선 변경에서 이미 잃은 종류도 센다). 계속 읽을 수 있는 종류는 0, 두 건수 중 하나라도
1 이상인 사람만, displayName → userId 오름차순, 최대 50명 + 전체 수. 거래명은 싣지 않는다.
"""

from __future__ import annotations

from typing import Any

from chz_crm.shared.model import new_id
from tests.admin.conftest import USERS, call, create_user, get_user, new_company_admins
from tests.admin.test_roles_a2 import (
    ROLES,
    detail,
    editable_grants,
    member_with_roles,
    new_role,
    put_perms,
    role_id,
)
from tests.customer.conftest import Env, create_account

LEADS = "/api/v1/leads"
OPPS = "/api/v1/opportunities"
#: Lead 조회를 빼려면 그에 묶인 Lead 행위와 Task·활동 조회(두 조회 모두 필요)도 뺀다
LEAD_KIND = ("lead.", "task.", "activity.")
#: 영업기회 조회를 빼려면 견적·보고(영업기회 조회에 묶임)와 Task·활동도 뺀다
OPPORTUNITY_KIND = ("opportunity.", "quotation.", "report.", "task.", "activity.")


# ---------------------------------------------------------------- 도우미


class Shop:
    """새 기업 하나: 운영 관리자(ADMIN만), 영업 관리자(COMPANY 범위 — 남의 이름으로 거래를 만든다), 고객 하나."""

    def __init__(self, env: Env, label: str) -> None:
        self.env = env
        (self.admin,) = new_company_admins(env, 1, label)
        self.manager = member_with_roles(env, self.admin, ("SALES_MANAGER",))
        self.account = create_account(self.manager)
        self.secrets: list[str] = []

    def person(self, roles: tuple[str, ...], name: str) -> dict[str, Any]:
        return create_user(self.admin, roles=roles, name=name)

    def leads(self, owner: dict[str, Any], n: int) -> None:
        for _ in range(n):
            name = f"경고 리드사 {new_id().hex[-8:]}"
            res = self.manager.post(LEADS, json={"companyName": name, "ownerUserId": owner["id"]})
            assert res.status_code == 201, res.text
            self.secrets.append(name)

    def opportunities(self, owner: dict[str, Any], n: int) -> None:
        for _ in range(n):
            name = f"경고 기회 {new_id().hex[-8:]}"
            res = self.manager.post(
                OPPS,
                json={"accountId": self.account["id"], "name": name, "ownerUserId": owner["id"]},
            )
            assert res.status_code == 201, res.text
            self.secrets.extend([name, res.json()["opportunityNumber"]])

    def drop(self, role: dict[str, Any], prefixes: tuple[str, ...]) -> Any:
        current = detail(self.admin, role["id"])
        keep = [(p, s) for p, s in editable_grants(current) if not p.startswith(prefixes)]
        res = put_perms(self.admin, current, keep)
        assert res.status_code == 200, res.text
        self.no_secret(res)
        return res.json()

    def assign(self, user: dict[str, Any], roles: list[str]) -> Any:
        version = get_user(self.admin, user["id"])["version"]
        res = call(
            self.admin, "PUT", f"{USERS}/{user['id']}/roles", {"roles": roles}, version=version
        )
        assert res.status_code == 200, res.text
        self.no_secret(res)
        return res.json()

    def no_secret(self, res: Any) -> None:
        for secret in self.secrets:
            assert secret not in res.text, secret


def warned(user: dict[str, Any], leads: int, opportunities: int) -> dict[str, Any]:
    return {
        "userId": user["id"],
        "displayName": user["displayName"],
        "openLeads": leads,
        "openOpportunities": opportunities,
    }


def warnings(body: dict[str, Any]) -> tuple[list[dict[str, Any]], int]:
    return body["ownershipWarnings"], body["ownershipWarningsTotal"]


# ---------------------------------------------------------------- 역할 권한 교체


def test_role_edit_losing_lead_read_counts_only_open_leads_of_holders(env: Env) -> None:
    shop = Shop(env, "w-lead")
    role = new_role(shop.admin, "SALES_REP")
    leads_only = shop.person((role["code"],), "경고 가")
    opps_only = shop.person((role["code"],), "경고 나")
    nothing = shop.person((role["code"],), "경고 다")
    shop.leads(leads_only, 2)
    shop.opportunities(leads_only, 1)
    shop.opportunities(opps_only, 2)
    assert nothing

    body = shop.drop(role, LEAD_KIND)
    # 영업기회는 계속 읽으므로 0, 영업기회만 가진 사람·아무것도 없는 사람은 빠진다
    assert warnings(body) == ([warned(leads_only, 2, 0)], 1)


def test_role_edit_losing_both_kinds_counts_both_sorted_by_name(env: Env) -> None:
    shop = Shop(env, "w-both")
    role = new_role(shop.admin, "SALES_REP")
    later = shop.person((role["code"],), "경고 하")
    first = shop.person((role["code"],), "경고 가")
    shop.leads(later, 1)
    shop.opportunities(later, 3)
    shop.opportunities(first, 1)

    shop.drop(role, LEAD_KIND)
    body = shop.drop(role, OPPORTUNITY_KIND)
    assert warnings(body) == ([warned(first, 0, 1), warned(later, 1, 3)], 2)


def test_kind_lost_by_an_earlier_change_is_counted_again_after_an_unrelated_edit(
    env: Env,
) -> None:
    shop = Shop(env, "w-again")
    role = new_role(shop.admin, "SALES_REP")
    owner = shop.person((role["code"],), "경고 가")
    shop.leads(owner, 2)
    shop.opportunities(owner, 1)
    shop.drop(role, LEAD_KIND)

    body = shop.drop(role, ("account.update",))  # Lead·영업기회 조회와 무관한 변경
    assert warnings(body) == ([warned(owner, 2, 0)], 1)
    unchanged = shop.drop(
        role, ("account.update",)
    )  # 바뀐 것이 없어도(version 그대로) 변경 뒤 상태
    assert unchanged["version"] == body["version"]
    assert warnings(unchanged) == ([warned(owner, 2, 0)], 1)
    assert detail(shop.admin, role["id"]) == {
        k: v for k, v in body.items() if k not in ("ownershipWarnings", "ownershipWarningsTotal")
    }


def test_no_one_to_warn_is_an_empty_array_and_zero_and_a_rejected_save_has_no_warnings(
    env: Env,
) -> None:
    shop = Shop(env, "w-none")
    role = new_role(shop.admin, "SALES_REP")
    owner = shop.person((role["code"],), "경고 가")
    shop.leads(owner, 1)
    body = shop.drop(role, ("account.update",))
    assert warnings(body) == ([], 0)

    current = detail(shop.admin, role["id"])
    keep = [(p, s) for p, s in editable_grants(current) if not p.startswith(("lead.read",))]
    refused = put_perms(shop.admin, current, keep)  # 묶인 권한이 남아 규칙 위반 → 422
    assert refused.status_code == 422, refused.text
    assert "ownershipWarnings" not in refused.json()


def test_fifty_one_people_gives_fifty_in_order_and_the_full_total(env: Env) -> None:
    shop = Shop(env, "w-51")
    role = new_role(shop.admin, "SALES_REP")
    people = [shop.person((role["code"],), f"경고 {i:02d}") for i in range(51)]
    for person in people:
        shop.leads(person, 1)

    body = shop.drop(role, LEAD_KIND)
    items, total = warnings(body)
    assert total == 51 and len(items) == 50
    expected = sorted(people, key=lambda p: (p["displayName"], p["id"]))[:50]
    assert items == [warned(p, 1, 0) for p in expected]


def test_same_display_name_is_ordered_by_user_id(env: Env) -> None:
    shop = Shop(env, "w-tie")
    role = new_role(shop.admin, "SALES_REP")
    twins = [shop.person((role["code"],), "같은 이름") for _ in range(3)]
    for person in twins:
        shop.leads(person, 1)
    items, total = warnings(shop.drop(role, LEAD_KIND))
    assert total == 3
    assert [i["userId"] for i in items] == sorted(p["id"] for p in twins)


def test_other_company_people_are_never_counted(env: Env) -> None:
    here = Shop(env, "w-here")
    there = Shop(env, "w-there")
    mine = here.person(("SALES_REP",), "경고 가")
    theirs = there.person(("SALES_REP",), "경고 가")
    here.leads(mine, 1)
    there.leads(theirs, 4)
    here.secrets.extend(there.secrets)

    sales_rep = detail(here.admin, role_id(here.admin, "SALES_REP"))
    body = here.drop(sales_rep, LEAD_KIND)  # 같은 코드의 시스템 역할이지만 기업마다 다른 행
    assert warnings(body) == ([warned(mine, 1, 0)], 1)
    assert theirs["id"] not in str(body)


# ---------------------------------------------------------------- 기본값 복원


def test_restore_defaults_reports_the_state_after_restoring(env: Env) -> None:
    shop = Shop(env, "w-restore")
    owner = shop.person(("SALES_REP",), "경고 가")
    operator = shop.person(("INTEGRATION_OPERATOR",), "경고 나")
    shop.leads(owner, 1)
    shop.leads(operator, 2)  # 만들 때 담당자 지정은 조회 권한을 보지 않는다(이번 범위 밖)
    shop.opportunities(operator, 1)

    sales_rep = detail(shop.admin, role_id(shop.admin, "SALES_REP"))
    edited = shop.drop(sales_rep, LEAD_KIND)
    assert warnings(edited) == ([warned(owner, 1, 0)], 1)
    restored = call(
        shop.admin,
        "POST",
        f"{ROLES}/{sales_rep['id']}/actions/restore-defaults",
        version=edited["version"],
    )
    assert restored.status_code == 200, restored.text
    assert warnings(restored.json()) == ([], 0)  # 다시 읽을 수 있다

    integration = detail(shop.admin, role_id(shop.admin, "INTEGRATION_OPERATOR"))
    same = call(
        shop.admin,
        "POST",
        f"{ROLES}/{integration['id']}/actions/restore-defaults",
        version=integration["version"],
    )
    assert same.status_code == 200, same.text
    assert (
        same.json()["version"] == integration["version"]
    )  # 이미 기본값 — 그래도 변경 뒤 상태로 센다
    assert warnings(same.json()) == ([warned(operator, 2, 1)], 1)
    shop.no_secret(same)


# ---------------------------------------------------------------- 역할 배정


def test_assigning_roles_warns_only_that_user_and_not_when_another_role_still_reads(
    env: Env,
) -> None:
    shop = Shop(env, "w-assign")
    owner = shop.person(("SALES_REP",), "경고 가")
    bystander = shop.person(("SALES_REP",), "경고 나")
    shop.leads(owner, 2)
    shop.opportunities(owner, 1)
    shop.leads(bystander, 1)

    both = shop.assign(owner, ["SALES_REP", "INTEGRATION_OPERATOR"])  # 다른 역할로 계속 읽는다
    assert warnings(both) == ([], 0)
    lost = shop.assign(owner, ["INTEGRATION_OPERATOR"])
    assert warnings(lost) == ([warned(owner, 2, 1)], 1)

    role = new_role(shop.admin, "SALES_REP")
    shop.drop(role, OPPORTUNITY_KIND)
    lead_only = shop.assign(owner, [role["code"]])
    assert warnings(lead_only) == ([warned(owner, 0, 1)], 1)
    back = shop.assign(owner, ["SALES_REP"])
    assert warnings(back) == ([], 0)
