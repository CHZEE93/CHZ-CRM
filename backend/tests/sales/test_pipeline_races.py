"""P6 BE-B2 경합: 실제 두 트랜잭션(독립 커넥션) — 설계 B-7 "경합 확인"의 경우마다 양쪽 순서.

한쪽은 실제 application 서비스를 독립 트랜잭션에서 실행하고 커밋하지 않은 채 잡아 두고(`holding`), 다른 쪽은
실제 API로 보낸다. 다른 쪽이 `pipeline` 행에서 잠금 대기에 들어간 것을 pg_stat_activity로 확인한 뒤 잡은 쪽을
커밋한다. 어느 경우에도 "비활성 단계에 열린 기회"가 남지 않아야 한다(불변식).
"""

from __future__ import annotations

from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import Engine

from chz_crm.composition import build_hook_registry
from chz_crm.modules.sales.application import lead_conversion, opportunities, pipeline_admin
from chz_crm.modules.sales.application.lead_dto import LeadConvertIn
from chz_crm.modules.sales.application.opportunity_dto import (
    ChangeStageIn,
    OpportunityCreateIn,
    ReopenIn,
)
from chz_crm.shared.model import new_id
from tests.conftest import T0
from tests.customer.conftest import Env, User, create_account
from tests.lead.conftest import act as lead_act
from tests.lead.conftest import convert_body, key, qualified_lead
from tests.sales.conftest import code_id
from tests.sales.pipeline_support import (
    OPPS,
    WAIT_CHANGE,
    WAIT_PLACEMENT,
    assert_no_open_in_inactive,
    fresh_company,
    get_opp,
    get_pipeline,
    holding,
    manager_authorization,
    new_opportunity,
    opp_act,
    patch_stage,
    stage,
    stage_act,
    wait_until_blocked,
)


def _number() -> str:
    return f"PR-{new_id().hex[-12:]}"


# ---------------------------------------------------------------- 잡아 두는 쪽 (실제 서비스)


def _deactivate(stage_id: str) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        view = pipeline_admin.lock_view(s)
        pipeline_admin.deactivate(s, view, view.stage(UUID(stage_id)))

    return fn


def _send_off(stage_id: str) -> Callable[[Any], None]:
    def fn(s: Any) -> None:
        view = pipeline_admin.lock_view(s)
        changed = pipeline_admin.update_stage(
            s, view, view.stage(UUID(stage_id)), {"allows_quote_send": False}
        )
        assert changed

    return fn


def _change_stage(manager: User, opp_id: str, stage_id: str) -> Callable[[Any], None]:
    auth = manager_authorization(manager)

    def fn(s: Any) -> None:
        target = opportunities.load_for_command(s, auth, UUID(opp_id), "opportunity.change_stage")
        opportunities.change_stage(s, target, ChangeStageIn.model_validate({"stageId": stage_id}))

    return fn


def _create(manager: User, account_id: str) -> Callable[[Any], UUID]:
    auth = manager_authorization(manager)
    body = OpportunityCreateIn.model_validate({"accountId": account_id, "name": "경합 기회"})

    def fn(s: Any) -> UUID:
        created: UUID = opportunities.create_opportunity(
            s, auth, body, allocate_number=_number
        ).id
        return created

    return fn


def _reopen(manager: User, opp_id: str) -> Callable[[Any], None]:
    auth = manager_authorization(manager)

    def fn(s: Any) -> None:
        target = opportunities.load_for_command(
            s, auth, UUID(opp_id), "opportunity.reopen", lock_account=True
        )
        opportunities.reopen(s, target, ReopenIn.model_validate({"reason": "경합 재개"}))

    return fn


def _convert(manager: User, lead_id: str) -> Callable[[Any], None]:
    auth = manager_authorization(manager)
    body = LeadConvertIn.model_validate(convert_body())

    def fn(s: Any) -> None:
        prepared = lead_conversion.prepare(s, auth, UUID(lead_id), body)
        lead_conversion.convert(
            s,
            auth,
            prepared,
            body,
            now=T0,
            allocate_account_number=_number,
            allocate_opportunity_number=_number,
            hooks=build_hook_registry(),
        )

    return fn


def _race(
    env: Env,
    admin_engine: Engine,
    tenant_user: User,
    hold: Callable[[Any], Any],
    request: Callable[[], Response],
    wait_for: str,
) -> Response:
    """`hold`를 잡아 둔 채 `request`를 보내고, 그 요청이 `wait_for`에서 기다리는 것을 본 뒤 커밋한다."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(env, tenant_user.tenant, hold):
            future = pool.submit(request)
            wait_until_blocked(admin_engine, wait_for)
            assert not future.done()
        return future.result(timeout=30)


def _lose(env: Env, manager: User, opp: dict[str, Any]) -> dict[str, Any]:
    reason = code_id(env, manager, "LOSS_REASON", "PRICE")
    res = opp_act(manager, opp, "lose", {"lossReasonCode": reason})
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def _open_in(admin: User, key_: str) -> int:
    count: int = stage(get_pipeline(admin), key_)["openOpportunityCount"]
    return count


# ---------------------------------------------------------------- 단계 이동


def test_deactivate_first_then_change_stage_waits_and_is_refused(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    opp = new_opportunity(co.manager)  # 자격 확인
    pid = stage(get_pipeline(co.admin), "PROPOSAL")["id"]
    res = _race(
        env,
        admin_engine,
        co.admin,
        _deactivate(pid),
        lambda: opp_act(co.manager, opp, "change-stage", {"stageId": pid}),
        WAIT_PLACEMENT,
    )
    assert res.status_code == 422, res.text
    assert res.json()["errors"][0]["field"] == "stageId"
    assert res.json()["errors"][0]["code"] == "INVALID_CHOICE"
    assert get_opp(co.manager, opp["id"])["stage"]["stageKey"] == "QUALIFICATION"
    assert stage(get_pipeline(co.admin), "PROPOSAL")["isActive"] is False
    assert_no_open_in_inactive(co.admin)


def test_change_stage_first_then_deactivate_waits_and_sees_the_opportunity(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    opp = new_opportunity(co.manager)
    p = get_pipeline(co.admin)
    pid = stage(p, "PROPOSAL")["id"]
    res = _race(
        env,
        admin_engine,
        co.manager,
        _change_stage(co.manager, opp["id"], pid),
        lambda: stage_act(co.admin, pid, "deactivate", p["version"]),
        WAIT_CHANGE,
    )
    assert res.status_code == 409, res.text
    assert res.json()["code"] == "STAGE_IN_USE" and res.json()["openOpportunityCount"] == 1
    assert get_opp(co.manager, opp["id"])["stage"]["id"] == pid
    assert stage(get_pipeline(co.admin), "PROPOSAL")["isActive"] is True
    assert_no_open_in_inactive(co.admin)


# ---------------------------------------------------------------- 생성


def test_deactivate_first_then_create_waits_and_starts_at_the_next_active_stage(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    account = create_account(co.manager)
    qid = stage(get_pipeline(co.admin), "QUALIFICATION")["id"]
    res = _race(
        env,
        admin_engine,
        co.admin,
        _deactivate(qid),
        lambda: co.manager.post(OPPS, json={"accountId": account["id"], "name": "경합 생성"}),
        WAIT_PLACEMENT,
    )
    assert res.status_code == 201, res.text
    assert res.json()["stage"]["stageKey"] == "PROPOSAL"
    assert_no_open_in_inactive(co.admin)


def test_create_first_then_deactivate_waits_and_sees_the_opportunity(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    account = create_account(co.manager)
    p = get_pipeline(co.admin)
    qid = stage(p, "QUALIFICATION")["id"]
    res = _race(
        env,
        admin_engine,
        co.manager,
        _create(co.manager, account["id"]),
        lambda: stage_act(co.admin, qid, "deactivate", p["version"]),
        WAIT_CHANGE,
    )
    assert res.status_code == 409 and res.json()["code"] == "STAGE_IN_USE", res.text
    assert res.json()["openOpportunityCount"] == 1
    assert _open_in(co.admin, "QUALIFICATION") == 1
    assert_no_open_in_inactive(co.admin)


# ---------------------------------------------------------------- Lead 전환


def test_deactivate_first_then_lead_conversion_waits_and_starts_at_the_next_active_stage(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    lead = qualified_lead(co.manager)
    qid = stage(get_pipeline(co.admin), "QUALIFICATION")["id"]
    res = _race(
        env,
        admin_engine,
        co.admin,
        _deactivate(qid),
        lambda: lead_act(co.manager, lead, "convert", convert_body(), key()),
        WAIT_PLACEMENT,
    )
    assert res.status_code == 200, res.text
    opp = get_opp(co.manager, res.json()["conversion"]["opportunity"]["id"])
    assert opp["stage"]["stageKey"] == "PROPOSAL"
    assert_no_open_in_inactive(co.admin)


def test_lead_conversion_first_then_deactivate_waits_and_sees_the_opportunity(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    lead = qualified_lead(co.manager)
    p = get_pipeline(co.admin)
    qid = stage(p, "QUALIFICATION")["id"]
    res = _race(
        env,
        admin_engine,
        co.manager,
        _convert(co.manager, lead["id"]),
        lambda: stage_act(co.admin, qid, "deactivate", p["version"]),
        WAIT_CHANGE,
    )
    assert res.status_code == 409 and res.json()["code"] == "STAGE_IN_USE", res.text
    assert _open_in(co.admin, "QUALIFICATION") == 1
    assert_no_open_in_inactive(co.admin)


# ---------------------------------------------------------------- 재개


def test_deactivate_first_then_reopen_waits_and_requires_a_target(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    pid = stage(p, "PROPOSAL")["id"]
    opp = new_opportunity(co.manager)
    opp = opp_act(co.manager, opp, "change-stage", {"stageId": pid}).json()
    lost = _lose(env, co.manager, opp)  # 직전 진행 단계 = 제안
    res = _race(
        env,
        admin_engine,
        co.admin,
        _deactivate(pid),
        lambda: opp_act(co.manager, lost, "reopen", {"reason": "경합 재개"}),
        WAIT_PLACEMENT,
    )
    assert res.status_code == 422, res.text
    assert [(e["field"], e["code"]) for e in res.json()["errors"]] == [
        ("targetStageId", "REQUIRED")
    ]
    assert get_opp(co.manager, lost["id"])["status"] == "LOST"
    assert_no_open_in_inactive(co.admin)


def test_reopen_first_then_deactivate_waits_and_sees_the_opportunity(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    pid = stage(p, "PROPOSAL")["id"]
    opp = new_opportunity(co.manager)
    opp = opp_act(co.manager, opp, "change-stage", {"stageId": pid}).json()
    lost = _lose(env, co.manager, opp)
    res = _race(
        env,
        admin_engine,
        co.manager,
        _reopen(co.manager, lost["id"]),
        lambda: stage_act(co.admin, pid, "deactivate", p["version"]),
        WAIT_CHANGE,
    )
    assert res.status_code == 409 and res.json()["code"] == "STAGE_IN_USE", res.text
    reopened = get_opp(co.manager, lost["id"])
    assert reopened["status"] == "OPEN" and reopened["stage"]["id"] == pid
    assert_no_open_in_inactive(co.admin)


# ---------------------------------------------------------------- 단계 설정끼리 (최소 조건)


def test_two_different_stages_deactivated_at_once_keep_one_open_stage(
    env: Env, admin_engine: Engine
) -> None:
    """단계 행만 잠갔다면 둘 다 '하나 남는다'고 판단했을 경우(B-7 버린 안). `pipeline FOR UPDATE`로 직렬화되어
    뒤의 요청은 잠금 뒤 새로 읽은 단계로 판단한다 — If-Match는 앞의 변경 뒤 버전(잠금 뒤 비교)."""
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, pid, nid = (stage(p, k)["id"] for k in ("QUALIFICATION", "PROPOSAL", "NEGOTIATION"))
    assert stage_act(co.admin, qid, "deactivate").status_code == 200  # 남은 진행 단계: 제안·협상
    v = get_pipeline(co.admin)["version"]
    res = _race(
        env,
        admin_engine,
        co.admin,
        _deactivate(pid),
        lambda: stage_act(co.admin, nid, "deactivate", v + 1),
        WAIT_CHANGE,
    )
    assert res.status_code == 409 and res.json()["code"] == "OPEN_STAGE_REQUIRED", res.text
    after = get_pipeline(co.admin)
    assert [s["stageKey"] for s in after["stages"] if s["isActive"] and s["category"] == "OPEN"] == [
        "NEGOTIATION"
    ]


def test_concurrent_change_with_the_version_read_before_is_412(
    env: Env, admin_engine: Engine
) -> None:
    """같은 경합에서 앞의 변경 전 버전을 보낸 요청은 잠금을 기다린 뒤 412(아무것도 바꾸지 않는다)."""
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    pid, nid = stage(p, "PROPOSAL")["id"], stage(p, "NEGOTIATION")["id"]
    res = _race(
        env,
        admin_engine,
        co.admin,
        _deactivate(pid),
        lambda: stage_act(co.admin, nid, "deactivate", p["version"]),
        WAIT_CHANGE,
    )
    assert res.status_code == 412 and res.json()["code"] == "VERSION_CONFLICT", res.text
    assert stage(get_pipeline(co.admin), "NEGOTIATION")["isActive"] is True


def test_two_quote_send_offs_at_once_keep_one_quote_send_stage(
    env: Env, admin_engine: Engine
) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    pid, nid = stage(p, "PROPOSAL")["id"], stage(p, "NEGOTIATION")["id"]
    res = _race(
        env,
        admin_engine,
        co.admin,
        _send_off(pid),
        lambda: patch_stage(co.admin, nid, {"allowsQuoteSend": False}, p["version"] + 1),
        WAIT_CHANGE,
    )
    assert res.status_code == 409 and res.json()["code"] == "QUOTE_SEND_STAGE_REQUIRED", res.text
    after = get_pipeline(co.admin)
    assert [s["stageKey"] for s in after["stages"] if s["allowsQuoteSend"]] == ["NEGOTIATION"]


def test_placements_share_the_pipeline_lock_and_do_not_wait_for_each_other(env: Env) -> None:
    """기회 배치끼리는 `FOR SHARE`라 서로 막지 않는다 — 하나를 잡아 둔 채 다른 기회의 이동이 바로 끝난다."""
    co = fresh_company(env)
    first, second = new_opportunity(co.manager), new_opportunity(co.manager)
    pid = stage(get_pipeline(co.admin), "PROPOSAL")["id"]
    with holding(env, co.manager.tenant, _change_stage(co.manager, first["id"], pid)):
        res = opp_act(co.manager, second, "change-stage", {"stageId": pid})
        assert res.status_code == 200, res.text
    assert _open_in(co.admin, "PROPOSAL") == 2

