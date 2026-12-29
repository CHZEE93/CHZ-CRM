"""P7 BE-1 재개 담당자(설계 P7-security-usability §7, owner-decisions §8 C-9, api-conventions v1.0.36 §3).

담당자가 비활성인 Lead(부적격)·영업기회(실패)를 재개하면 지금은 비활성 사용자의 열린 건이 생긴다(rules §3.2 위반).
재개 요청의 `ownerUserId`로 새 담당자를 고르게 하고, 없으면 409 `INACTIVE_ASSIGNEE`(+ `CHOOSE_ASSIGNEE`)로 막는다.
담당자를 바꾸면 그 행의 이관 권한도 필요하고(403), 새 담당자는 활성(409)이며 그 종류의 조회 권한 FULL(422)을 가져야
한다. 확인 순서: 권한 → 범위(404) → `If-Match` → 상태 → 담당자. 모든 사용자·이름은 가상 데이터.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select

from chz_crm.modules.sales.infrastructure.opportunity_models import OpportunityStageHistory
from chz_crm.shared.audit import AuditLog
from tests.admin.conftest import USERS, call, create_user, get_user, login_as
from tests.admin.test_roles_a1 import make_role
from tests.customer.conftest import Env, User, create_account, if_match
from tests.lead.conftest import LEADS, create_lead
from tests.lead.conftest import code_id as lead_code_id
from tests.sales.conftest import OPPS, code_id
from tests.sales.pipeline_support import owner_exec

REASON = "가상 재개 사유"


# ---------------------------------------------------------------- 준비


def new_member(env: Env, roles: tuple[str, ...] = ("SALES_REP",), company: str = "A") -> UUID:
    created = create_user(env.user(company, "admin"), roles=roles, name="가상 담당자")
    return UUID(created["id"])


def deactivate(env: Env, user_id: UUID, company: str = "A") -> None:
    admin = env.user(company, "admin")
    version = get_user(admin, user_id)["version"]
    res = call(admin, "POST", f"{USERS}/{user_id}/actions/deactivate", version=version)
    assert res.status_code == 200, res.text


def disqualified_lead(env: Env, owner: UUID) -> dict[str, Any]:
    manager = env.user("A", "manager")
    lead = create_lead(manager, ownerUserId=str(owner))
    reason = lead_code_id(env, "A", "DISQUALIFY_REASON", "NO_NEED")
    res = manager.post(
        f"{LEADS}/{lead['id']}/actions/disqualify",
        json={"reasonCode": reason},
        headers=if_match(lead["version"]),
    )
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def lost_opportunity(env: Env, owner: UUID) -> dict[str, Any]:
    manager = env.user("A", "manager")
    account = create_account(manager)
    res = manager.post(
        OPPS,
        json={"accountId": account["id"], "name": "가상 재개 기회", "ownerUserId": str(owner)},
    )
    assert res.status_code == 201, res.text
    opp = res.json()
    lost = manager.post(
        f"{OPPS}/{opp['id']}/actions/lose",
        json={"lossReasonCode": code_id(env, manager, "LOSS_REASON", "PRICE")},
        headers=if_match(opp["version"]),
    )
    assert lost.status_code == 200, lost.text
    body: dict[str, Any] = lost.json()
    return body


#: 종류 → (경로, 준비 함수, 이관 권한, 조회 권한)
KINDS = {
    "lead": (LEADS, disqualified_lead, "lead.transfer", "lead.read"),
    "opportunity": (OPPS, lost_opportunity, "opportunity.transfer", "opportunity.read"),
}


def closed(env: Env, kind: str, owner: UUID) -> dict[str, Any]:
    record: dict[str, Any] = KINDS[kind][1](env, owner)
    return record


def reopen(
    user: User, kind: str, record: dict[str, Any], version: int | None = None, **extra: Any
) -> Any:
    return user.post(
        f"{KINDS[kind][0]}/{record['id']}/actions/reopen",
        json={"reason": REASON, **extra},
        headers=if_match(record["version"] if version is None else version),
    )


def fetch(user: User, kind: str, record_id: str) -> dict[str, Any]:
    res = user.get(f"{KINDS[kind][0]}/{record_id}")
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def audits(env: Env, record_id: str) -> list[tuple[str, str | None]]:
    admin = env.user("A", "admin")

    def fn(s: Any) -> list[tuple[str, str | None]]:
        rows = s.execute(
            select(AuditLog.action, AuditLog.trace_id)
            .where(AuditLog.entity_id == UUID(record_id))
            .order_by(AuditLog.occurred_at, AuditLog.id)
        ).all()
        return [(r.action, r.trace_id) for r in rows]

    result: list[tuple[str, str | None]] = env.run_as(admin.tenant, fn)
    return result


def transitions(env: Env, opp_id: str) -> list[str]:
    admin = env.user("A", "admin")

    def fn(s: Any) -> list[str]:
        q = select(OpportunityStageHistory.transition).where(
            OpportunityStageHistory.opportunity_id == UUID(opp_id)
        )
        return list(
            s.scalars(q.order_by(OpportunityStageHistory.changed_at, OpportunityStageHistory.id))
        )

    result: list[str] = env.run_as(admin.tenant, fn)
    return result


def manager_without(env: Env, *permissions: str) -> User:
    """영업 관리자 권한을 복사한 새 역할에서 `permissions`를 뺀 사용자(실제 로그인)."""
    admin = env.user("A", "admin")
    code = make_role(env, admin.company_id, copy_of="SALES_MANAGER")
    for permission in permissions:
        owner_exec(
            env,
            admin.company_id,
            "DELETE FROM role_permission WHERE permission = :p "
            "AND role_id = (SELECT id FROM role WHERE code = :c)",
            p=permission,
            c=code,
        )
    created = create_user(admin, roles=(code,), name="가상 재개 관리자")
    return login_as(env, admin, created)


def problem(res: Any) -> tuple[int, str]:
    return res.status_code, res.json().get("code")


def snapshot(env: Env, kind: str, record_id: str) -> tuple[Any, ...]:
    manager = env.user("A", "manager")
    body = fetch(manager, kind, record_id)
    history = transitions(env, record_id) if kind == "opportunity" else []
    return (body["status"], body["owner"]["id"], body["version"], history, audits(env, record_id))


# ---------------------------------------------------------------- 재현: 비활성 담당자의 열린 건


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reopen_with_an_inactive_owner_and_no_new_owner_is_409_choose_assignee(
    env: Env, kind: str
) -> None:
    owner = new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    before = snapshot(env, kind, record["id"])

    res = reopen(env.user("A", "manager"), kind, record)

    assert res.status_code == 409, res.text
    assert res.json()["code"] == "INACTIVE_ASSIGNEE"
    assert res.json()["nextAction"] == "CHOOSE_ASSIGNEE"
    assert snapshot(env, kind, record["id"]) == before  # 상태·담당자·이력·감사 그대로


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reopen_with_a_new_owner_reopens_then_transfers_with_two_audits(
    env: Env, kind: str
) -> None:
    owner, heir = new_member(env), new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    before = audits(env, record["id"])

    res = reopen(env.user("A", "manager"), kind, record, ownerUserId=str(heir))

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["status"] == ("CONTACTING" if kind == "lead" else "OPEN")
    assert body["owner"]["id"] == str(heir)
    added = audits(env, record["id"])[len(before) :]
    assert [a for a, _ in added] == [f"{kind}.reopen", f"{kind}.transfer"]
    assert added[0][1] is not None and added[0][1] == added[1][1]  # 같은 추적 id
    if kind == "opportunity":
        assert transitions(env, record["id"])[-2:] == ["REOPEN", "TRANSFER"]


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reopen_without_owner_keeps_an_active_owner_and_one_audit(env: Env, kind: str) -> None:
    owner = new_member(env)
    record = closed(env, kind, owner)
    before = audits(env, record["id"])

    res = reopen(env.user("A", "manager"), kind, record)

    assert res.status_code == 200, res.text
    assert res.json()["owner"]["id"] == str(owner)
    assert [a for a, _ in audits(env, record["id"])[len(before) :]] == [f"{kind}.reopen"]


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_explicit_same_owner_needs_no_transfer_permission(env: Env, kind: str) -> None:
    owner = new_member(env)
    record = closed(env, kind, owner)
    manager = manager_without(env, KINDS[kind][2])
    before = audits(env, record["id"])

    res = reopen(manager, kind, record, ownerUserId=str(owner))

    assert res.status_code == 200, res.text
    assert [a for a, _ in audits(env, record["id"])[len(before) :]] == [f"{kind}.reopen"]


# ---------------------------------------------------------------- 새 담당자 검사


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_new_owner_must_be_an_active_member_of_the_company(env: Env, kind: str) -> None:
    owner, gone = new_member(env), new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    deactivate(env, gone)
    manager = env.user("A", "manager")
    before = snapshot(env, kind, record["id"])
    other_company = env.user("B", "rep").user_id

    for candidate in (gone, other_company, UUID(int=7)):
        res = reopen(manager, kind, record, ownerUserId=str(candidate))
        assert res.status_code == 409, res.text
        assert res.json()["code"] == "INACTIVE_ASSIGNEE"
        assert res.json()["nextAction"] == "CHOOSE_ASSIGNEE"
    assert snapshot(env, kind, record["id"]) == before


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_new_owner_without_read_permission_is_422_invalid_choice(env: Env, kind: str) -> None:
    owner = new_member(env)
    no_read = new_member(env, roles=("INTEGRATION_OPERATOR",))
    record = closed(env, kind, owner)
    before = snapshot(env, kind, record["id"])

    res = reopen(env.user("A", "manager"), kind, record, ownerUserId=str(no_read))

    assert res.status_code == 422, res.text
    assert [(e["field"], e["code"]) for e in res.json()["errors"]] == [
        ("ownerUserId", "INVALID_CHOICE")
    ]
    assert snapshot(env, kind, record["id"]) == before


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_reason_and_owner_field_errors_come_together(env: Env, kind: str) -> None:
    owner = new_member(env)
    no_read = new_member(env, roles=("INTEGRATION_OPERATOR",))
    record = closed(env, kind, owner)

    res = env.user("A", "manager").post(
        f"{KINDS[kind][0]}/{record['id']}/actions/reopen",
        json={"reason": "  ", "ownerUserId": str(no_read)},
        headers=if_match(record["version"]),
    )

    assert res.status_code == 422, res.text
    assert sorted((e["field"], e["code"]) for e in res.json()["errors"]) == [
        ("ownerUserId", "INVALID_CHOICE"),
        ("reason", "REASON_REQUIRED"),
    ]


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_changing_the_owner_needs_the_transfer_permission(env: Env, kind: str) -> None:
    owner, heir = new_member(env), new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    manager = manager_without(env, KINDS[kind][2])
    before = snapshot(env, kind, record["id"])

    # 담당자 비활성 + 입력 없음 → 409(새 담당자를 고르라는 안내), 입력하면 이관 권한이 없어 403
    assert problem(reopen(manager, kind, record)) == (409, "INACTIVE_ASSIGNEE")
    assert problem(reopen(manager, kind, record, ownerUserId=str(heir))) == (403, "FORBIDDEN")
    assert snapshot(env, kind, record["id"]) == before


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_check_order_if_match_then_state_then_owner(env: Env, kind: str) -> None:
    owner = new_member(env)
    record = closed(env, kind, owner)
    deactivate(env, owner)
    manager = env.user("A", "manager")

    # 옛 If-Match가 담당자 오류보다 먼저
    stale = reopen(manager, kind, record, version=record["version"] - 1)
    assert problem(stale) == (412, "VERSION_CONFLICT")
    # 다른 기업·없는 레코드는 404(범위)가 먼저
    missing = manager.post(
        f"{KINDS[kind][0]}/{UUID(int=11)}/actions/reopen",
        json={"reason": REASON},
        headers=if_match(1),
    )
    assert missing.status_code == 404, missing.text


def test_state_error_comes_before_the_owner_error(env: Env) -> None:
    owner = new_member(env)
    manager = env.user("A", "manager")
    lead = create_lead(manager, ownerUserId=str(owner))  # NEW — 열린 건이라 비활성화 전 이관이 필요
    res = manager.post(
        f"{LEADS}/{lead['id']}/actions/transfer",
        json={"ownerUserId": str(manager.user_id)},
        headers=if_match(lead["version"]),
    )
    assert res.status_code == 200, res.text
    lead = res.json()
    # 열린 Lead의 재개 = 상태 오류(409 INVALID_STATE_TRANSITION), 담당자와 무관
    gone = new_member(env)
    deactivate(env, gone)
    assert problem(reopen(manager, "lead", lead, ownerUserId=str(gone))) == (
        409,
        "INVALID_STATE_TRANSITION",
    )


# ---------------------------------------------------------------- availableActions ↔ 실제 결과 (전수)


def _reopen_action(body: dict[str, Any]) -> dict[str, Any] | None:
    found = [a for a in body["availableActions"] if a["action"] == "reopen"]
    return found[0] if found else None


@pytest.mark.parametrize("kind", ["lead", "opportunity"])
def test_available_reopen_matches_the_actual_result_for_every_case(env: Env, kind: str) -> None:
    """요청자(영업 관리자·이관 권한 뺀 관리자·영업 담당자) × 담당자(활성·비활성) × 상태(종료·열림)마다
    `availableActions.reopen`과 화면이 보낼 요청(담당자가 비활성이면 활성 후보를 고른다)의 실제 결과를 맞춘다.

    `reopen`은 담당자를 보지 않는다(v1.0.36 계약 그대로): 담당자가 비활성이고 이관 권한이 없으면 버튼은 켜져 있고
    재개 창이 선택 칸 대신 권한 안내를 보인다 — 실제 요청은 403. 이 경우만 "켜짐 + 403"이다."""
    manager = env.user("A", "manager")
    requesters = {
        "manager": (manager, True),
        "no-transfer": (manager_without(env, KINDS[kind][2]), False),
        "rep": (env.user("A", "rep"), False),
    }
    seen: list[tuple[str, str, str, Any, int]] = []
    for who, (requester, can_transfer) in requesters.items():
        for owner_active in (True, False):
            for state in ("closed", "open"):
                if state == "open" and not owner_active:
                    continue  # 비활성 구성원의 열린 건은 만들 수 없다(비활성화가 막는다)
                owner = new_member(env)
                record = closed(env, kind, owner)
                if state == "open":
                    res = reopen(manager, kind, record)
                    assert res.status_code == 200, res.text
                    record = res.json()
                if not owner_active:
                    deactivate(env, owner)
                heir = new_member(env)
                detail = requester.get(f"{KINDS[kind][0]}/{record['id']}")
                if detail.status_code == 404:  # 범위 밖(영업 담당자는 남의 건을 못 본다)
                    res = reopen(requester, kind, record)
                    assert res.status_code in (403, 404), res.text
                    seen.append((who, str(owner_active), state, "not-visible", res.status_code))
                    continue
                action = _reopen_action(detail.json())
                extra = {} if owner_active else {"ownerUserId": str(heir)}
                res = reopen(requester, kind, record, **extra)
                if action is None:
                    assert res.status_code == 403, res.text
                elif not action["enabled"]:
                    assert problem(res) == (409, action["reasonCode"]), res.text
                elif owner_active or can_transfer:
                    assert res.status_code == 200, res.text
                else:
                    assert problem(res) == (403, "FORBIDDEN"), res.text
                seen.append(
                    (who, str(owner_active), state, action and action["enabled"], res.status_code)
                )
    assert ("manager", "False", "closed", True, 200) in seen
    assert ("no-transfer", "False", "closed", True, 403) in seen
    assert ("no-transfer", "True", "closed", True, 200) in seen
    assert ("manager", "True", "open", False, 409) in seen
