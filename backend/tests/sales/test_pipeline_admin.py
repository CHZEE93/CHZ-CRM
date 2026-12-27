"""P6 BE-B1 파이프라인 단계 관리 API (docs/project/tasks/P6-roles-stages.md B-1~B-9, 가상 데이터).

시험마다 새 기업(`fresh_company`)을 만든다 — 단계 설정은 기업마다 하나다. 실제 두 트랜잭션 경합은
test_pipeline_races.py, 마이그레이션 0024는 tests/test_migration_0024_pipeline_stage_manage.py.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.engine import URL
from sqlalchemy.exc import IntegrityError, ProgrammingError
from sqlalchemy.pool import NullPool

from chz_crm.modules.sales.domain.pipeline_data import STAGES as SEED
from chz_crm.provisioning import seed_company
from chz_crm.shared.db_roles import APP_ROLE, WORKER_ROLE
from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import set_db_company_context
from tests.conftest import T0, role_url
from tests.customer.conftest import Env, User, if_match
from tests.lead.conftest import act as lead_act
from tests.lead.conftest import convert_body, key, qualified_lead
from tests.sales.conftest import code_id
from tests.sales.pipeline_support import (
    OPPS,
    PIPE,
    STAGES,
    action,
    add_stage,
    assert_no_open_in_inactive,
    by_label,
    fresh_company,
    get_opp,
    get_pipeline,
    new_opportunity,
    opp_act,
    owner_exec,
    patch_stage,
    put,
    reorder,
    stage,
    stage_act,
)

SEED_KEYS = ["QUALIFICATION", "PROPOSAL", "NEGOTIATION", "WON", "LOST"]
AUDIT = "/api/v1/audit-logs"


def _ids(p: dict[str, Any], *keys: str) -> list[str]:
    return [stage(p, k)["id"] for k in keys]


def _open_ids(p: dict[str, Any]) -> list[str]:
    return [s["id"] for s in p["stages"] if s["category"] == "OPEN"]


def _error(res: Any, status: int, code: str) -> dict[str, Any]:
    assert res.status_code == status, res.text
    body: dict[str, Any] = res.json()
    assert body["code"] == code, body
    return body


def _field_error(res: Any, field: str, code: str) -> dict[str, Any]:
    body = _error(res, 422, "VALIDATION_ERROR")
    assert body["nextAction"] == "FIX_FIELDS"
    assert [(e["field"], e["code"]) for e in body["errors"]] == [(field, code)], body
    return body


def _lose(env: Env, manager: User, opp: dict[str, Any]) -> dict[str, Any]:
    reason = code_id(env, manager, "LOSS_REASON", "PRICE")
    res = opp_act(manager, opp, "lose", {"lossReasonCode": reason})
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def _move(manager: User, opp: dict[str, Any], stage_id: str, **extra: Any) -> Any:
    return opp_act(manager, opp, "change-stage", {"stageId": stage_id, **extra})


def _audit(admin: User, **params: Any) -> list[dict[str, Any]]:
    res = admin.get(AUDIT, limit=200, **params)
    assert res.status_code == 200, res.text
    items: list[dict[str, Any]] = res.json()["items"]
    return items


# ---------------------------------------------------------------- 조회


def test_get_pipeline_returns_seed_stages_counts_and_actions(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    assert p["version"] == 1 and p["name"]
    assert [s["stageKey"] for s in p["stages"]] == SEED_KEYS
    assert [s["label"] for s in p["stages"]] == [s.label for s in SEED]
    assert stage(p, "WON")["label"] == "성공" and stage(p, "LOST")["label"] == "실패"
    assert [s["sortOrder"] for s in p["stages"]] == [10, 20, 30, 40, 50]
    assert [s["allowsQuoteSend"] for s in p["stages"]] == [False, True, True, False, False]
    assert all(s["isActive"] and s["openOpportunityCount"] == 0 for s in p["stages"])
    q = stage(p, "QUALIFICATION")
    assert q["availableActions"] == [
        {"action": "update", "enabled": True, "reasonCode": None},
        {"action": "deactivate", "enabled": True, "reasonCode": None},
        {"action": "reactivate", "enabled": False, "reasonCode": "INVALID_STATE_TRANSITION"},
    ]
    for key_ in ("WON", "LOST"):
        s = stage(p, key_)
        assert action(s, "update") == {"action": "update", "enabled": True, "reasonCode": None}
        assert action(s, "deactivate")["reasonCode"] == "STAGE_PROTECTED"
        assert action(s, "reactivate")["reasonCode"] == "STAGE_PROTECTED"

    new_opportunity(co.manager)  # 첫 진행 단계에 놓인다
    q = stage(get_pipeline(co.admin), "QUALIFICATION")
    assert q["openOpportunityCount"] == 1
    assert action(q, "deactivate") == {
        "action": "deactivate",
        "enabled": False,
        "reasonCode": "STAGE_IN_USE",
    }


def test_open_count_is_company_wide_not_the_viewers_scope(env: Env) -> None:
    """건수는 조회 권한 범위가 아니라 기업 전체(B-3) — 운영 관리자는 영업기회 조회 권한이 없어도 건수를 본다."""
    co = fresh_company(env)
    assert co.admin.get(OPPS).status_code == 403
    for _ in range(3):
        new_opportunity(co.manager)
    assert stage(get_pipeline(co.admin), "QUALIFICATION")["openOpportunityCount"] == 3


# ---------------------------------------------------------------- 추가


def test_create_stage_appends_custom_key_renumbers_and_bumps_version(env: Env) -> None:
    co = fresh_company(env)
    p0 = get_pipeline(co.admin)
    res = co.admin.post(
        STAGES,
        json={"label": "  현장 실사  ", "allowsQuoteSend": True},
        headers=if_match(p0["version"]),
    )
    assert res.status_code == 201, res.text
    assert res.headers["Location"] == PIPE
    body = res.json()
    assert body["version"] == 2 and res.headers["ETag"] == '"2"'
    assert [s["stageKey"] for s in body["stages"]] == [
        "QUALIFICATION",
        "PROPOSAL",
        "NEGOTIATION",
        "CUSTOM_1",
        "WON",
        "LOST",
    ]
    assert [s["sortOrder"] for s in body["stages"]] == [10, 20, 30, 40, 50, 60]
    custom = stage(body, "CUSTOM_1")
    assert custom["label"] == "현장 실사"  # 앞뒤 공백 제외
    assert custom["category"] == "OPEN" and custom["isActive"] and custom["allowsQuoteSend"]

    second = add_stage(co.admin, "계약 검토")  # 견적 발송 기본 false
    assert [s["stageKey"] for s in second["stages"]][3:5] == ["CUSTOM_1", "CUSTOM_2"]
    assert stage(second, "CUSTOM_2")["allowsQuoteSend"] is False
    assert second["version"] == 3

    listed = co.manager.get("/api/v1/pipeline-stages").json()["items"]
    assert [s["stageKey"] for s in listed][3:5] == ["CUSTOM_1", "CUSTOM_2"]
    assert all(s["isActive"] for s in listed)
    me = co.manager.get("/api/v1/auth/me").json()
    assert "계약 검토" in [s["label"] for s in me["stages"]]


def test_custom_key_is_never_reused(env: Env) -> None:
    """단계는 지우지 않으므로 끈 사용자 정의 단계가 있어도 다음 키는 최댓값 + 1."""
    co = fresh_company(env)
    one = stage(add_stage(co.admin, "임시 단계"), "CUSTOM_1")
    assert stage_act(co.admin, one["id"], "deactivate").status_code == 200
    assert "CUSTOM_2" in [s["stageKey"] for s in add_stage(co.admin, "다른 단계")["stages"]]


# ---------------------------------------------------------------- If-Match


def test_every_stage_command_requires_current_pipeline_version(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, nid = _ids(p, "QUALIFICATION", "NEGOTIATION")
    calls = [
        lambda h: co.admin.post(STAGES, json={"label": "새 단계"}, headers=h),
        lambda h: co.admin.patch(f"{STAGES}/{qid}", json={"label": "바꿈"}, headers=h),
        lambda h: put(co.admin, f"{STAGES}/order", {"stageIds": _open_ids(p)[::-1]}, h),
        lambda h: co.admin.post(f"{STAGES}/{nid}/actions/deactivate", headers=h),
        lambda h: co.admin.post(f"{STAGES}/{nid}/actions/reactivate", headers=h),
    ]
    for call in calls:
        _error(call(None), 428, "PRECONDITION_REQUIRED")
        _error(call(if_match(p["version"] + 5)), 412, "VERSION_CONFLICT")
    assert get_pipeline(co.admin) == p  # 아무것도 바뀌지 않았다


# ---------------------------------------------------------------- 표시명


def test_label_rules_trim_length_and_active_duplicates(env: Env) -> None:
    co = fresh_company(env)
    add_stage(co.admin, "Site Visit")
    version = get_pipeline(co.admin)["version"]

    def post(body: Any) -> Any:
        return co.admin.post(STAGES, json=body, headers=if_match(version))

    _field_error(post({"label": "  site visit "}), "label", "INVALID_VALUE")  # 대소문자·공백 무시
    _field_error(post({"label": "제안"}), "label", "INVALID_VALUE")  # 기본 단계와도
    _field_error(post({"label": "   "}), "label", "REQUIRED")
    _field_error(post({"label": "가" * 101}), "label", "TOO_LONG")
    both = _error(post({"label": "가" * 101, "allowsQuoteSend": "아니오"}), 422, "VALIDATION_ERROR")
    assert sorted(e["field"] for e in both["errors"]) == ["allowsQuoteSend", "label"]  # 한 번에
    assert post({"label": "가" * 100}).status_code == 201

    p = get_pipeline(co.admin)
    proposal = stage(p, "PROPOSAL")
    _field_error(patch_stage(co.admin, proposal["id"], {"label": "협상"}), "label", "INVALID_VALUE")
    _field_error(patch_stage(co.admin, proposal["id"], {"label": " "}), "label", "REQUIRED")
    # 자기 이름의 대소문자만 바꾸는 것은 중복이 아니다
    site = by_label(p, "Site Visit")
    res = patch_stage(co.admin, site["id"], {"label": "SITE VISIT"})
    assert res.status_code == 200 and by_label(res.json(), "SITE VISIT")


def test_label_length_is_checked_after_trimming_on_create_and_patch(env: Env) -> None:
    """경계: 공백 포함 100자 초과라도 자르면 100자면 통과(자른 값 저장), 자른 뒤 101자는 422 TOO_LONG,
    공백만은 422 REQUIRED — 추가·수정 모두. 다른 필드 오류와도 한 응답에 모인다."""
    co = fresh_company(env)
    pad = " " * 5
    version = get_pipeline(co.admin)["version"]

    def post(body: Any) -> Any:
        return co.admin.post(STAGES, json=body, headers=if_match(version))

    res = post({"label": pad + "가" * 100 + pad})
    assert res.status_code == 201, res.text
    created = stage(res.json(), "CUSTOM_1")
    assert created["label"] == "가" * 100
    version = res.json()["version"]
    _field_error(post({"label": pad + "나" * 101 + pad}), "label", "TOO_LONG")
    _field_error(post({"label": pad + pad}), "label", "REQUIRED")
    both = _error(
        post({"label": pad + "나" * 101 + pad, "allowsQuoteSend": "아니오"}),
        422,
        "VALIDATION_ERROR",
    )
    assert sorted(e["field"] for e in both["errors"]) == ["allowsQuoteSend", "label"], both
    assert [e["code"] for e in both["errors"] if e["field"] == "label"] == ["TOO_LONG"], both
    only = _error(
        post({"label": pad + "나" * 100 + pad, "allowsQuoteSend": "아니오"}),
        422,
        "VALIDATION_ERROR",
    )
    assert [e["field"] for e in only["errors"]] == ["allowsQuoteSend"], only
    assert get_pipeline(co.admin)["version"] == version  # 거부는 버전을 올리지 않는다

    proposal = stage(get_pipeline(co.admin), "PROPOSAL")
    res = patch_stage(co.admin, proposal["id"], {"label": pad + "다" * 100 + pad})
    assert res.status_code == 200, res.text
    assert stage(res.json(), "PROPOSAL")["label"] == "다" * 100
    _field_error(
        patch_stage(co.admin, proposal["id"], {"label": pad + "라" * 101 + pad}),
        "label",
        "TOO_LONG",
    )
    _field_error(patch_stage(co.admin, proposal["id"], {"label": pad}), "label", "REQUIRED")
    assert stage(get_pipeline(co.admin), "PROPOSAL")["label"] == "다" * 100


def test_inactive_stage_label_can_be_reused_and_blocks_its_own_reactivation(env: Env) -> None:
    """중복은 사용 중인 단계끼리만 — 끈 단계의 이름은 다시 쓸 수 있고, 그 단계를 다시 켜려면 이름을 바꿔야 한다.
    재활성화의 이 422는 availableActions에 미리 싣지 않는다(실제 요청에서만)."""
    co = fresh_company(env)
    old = stage(add_stage(co.admin, "현장 방문"), "CUSTOM_1")
    assert stage_act(co.admin, old["id"], "deactivate").status_code == 200
    add_stage(co.admin, "현장 방문")  # 끈 단계와 같은 이름 허용

    p = get_pipeline(co.admin)
    assert action(stage(p, "CUSTOM_1"), "reactivate")["enabled"] is True
    _field_error(stage_act(co.admin, old["id"], "reactivate"), "label", "INVALID_VALUE")
    assert get_pipeline(co.admin)["version"] == p["version"]

    assert patch_stage(co.admin, old["id"], {"label": "현장 방문(구)"}).status_code == 200
    res = stage_act(co.admin, old["id"], "reactivate")
    assert res.status_code == 200 and stage(res.json(), "CUSTOM_1")["isActive"] is True


# ---------------------------------------------------------------- 성공·실패


def test_won_and_lost_allow_rename_only(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    won, lost = stage(p, "WON"), stage(p, "LOST")

    res = patch_stage(co.admin, won["id"], {"label": "수주"})
    assert res.status_code == 200 and stage(res.json(), "WON")["label"] == "수주"
    # 발송 여부를 그대로 보내는 것은 바꾸는 것이 아니다
    same = patch_stage(co.admin, lost["id"], {"label": "실주", "allowsQuoteSend": False})
    assert same.status_code == 200

    v = get_pipeline(co.admin)["version"]
    _error(patch_stage(co.admin, won["id"], {"allowsQuoteSend": True}, v), 409, "STAGE_PROTECTED")
    _error(stage_act(co.admin, won["id"], "deactivate", v), 409, "STAGE_PROTECTED")
    _error(stage_act(co.admin, lost["id"], "deactivate", v), 409, "STAGE_PROTECTED")
    _error(stage_act(co.admin, lost["id"], "reactivate", v), 409, "STAGE_PROTECTED")
    _field_error(reorder(co.admin, [*_open_ids(p), won["id"]], v), "stageIds", "INVALID_VALUE")
    assert get_pipeline(co.admin)["version"] == v

    # 바꾼 이름은 과거 이력에도 보인다(이력은 단계 id를 가리킨다, B-6)
    opp = _lose(env, co.manager, new_opportunity(co.manager))
    history = co.manager.get(f"{OPPS}/{opp['id']}/stage-history").json()["items"]
    assert history[-1]["toStage"]["label"] == "실주" and history[-1]["toStage"]["isActive"]
    assert patch_stage(co.admin, lost["id"], {"label": "놓침"}).status_code == 200
    history = co.manager.get(f"{OPPS}/{opp['id']}/stage-history").json()["items"]
    assert history[-1]["toStage"]["label"] == "놓침"
    assert stage(get_pipeline(co.admin), "WON")["label"] == "수주"


# ---------------------------------------------------------------- 수정(PATCH)


def test_patch_without_change_keeps_version_and_writes_no_audit(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    proposal = stage(p, "PROPOSAL")
    res = patch_stage(
        co.admin, proposal["id"], {"label": " 제안 ", "allowsQuoteSend": True}, p["version"]
    )
    assert res.status_code == 200, res.text
    assert res.json()["version"] == p["version"] and res.headers["ETag"] == f'"{p["version"]}"'
    assert _audit(co.admin, entityId=proposal["id"]) == []


def test_patch_with_empty_body_or_null_is_422(env: Env) -> None:
    co = fresh_company(env)
    qid = stage(get_pipeline(co.admin), "QUALIFICATION")["id"]
    empty = _error(patch_stage(co.admin, qid, {}), 422, "VALIDATION_ERROR")
    assert [e["code"] for e in empty["errors"]] == ["REQUIRED"]
    nulls = _error(
        patch_stage(co.admin, qid, {"label": None, "allowsQuoteSend": None}),
        422,
        "VALIDATION_ERROR",
    )
    assert sorted(e["field"] for e in nulls["errors"]) == ["allowsQuoteSend", "label"]
    assert get_pipeline(co.admin)["version"] == 1


# ---------------------------------------------------------------- 최소 조건 (B-4)


def test_last_quote_send_stage_and_last_open_stage_are_kept(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, pid, nid = _ids(p, "QUALIFICATION", "PROPOSAL", "NEGOTIATION")
    assert patch_stage(co.admin, nid, {"allowsQuoteSend": False}).status_code == 200

    p = get_pipeline(co.admin)
    assert action(stage(p, "PROPOSAL"), "deactivate")["reasonCode"] == "QUOTE_SEND_STAGE_REQUIRED"
    _error(patch_stage(co.admin, pid, {"allowsQuoteSend": False}), 409, "QUOTE_SEND_STAGE_REQUIRED")
    _error(stage_act(co.admin, pid, "deactivate"), 409, "QUOTE_SEND_STAGE_REQUIRED")
    # 끈 단계의 발송 끄기는 최소 조건과 무관하다
    assert stage_act(co.admin, nid, "deactivate").status_code == 200
    assert patch_stage(co.admin, nid, {"allowsQuoteSend": True}).status_code == 200
    assert patch_stage(co.admin, nid, {"allowsQuoteSend": False}).status_code == 200

    assert stage_act(co.admin, qid, "deactivate").status_code == 200
    p = get_pipeline(co.admin)
    # 진행 단계 최소 조건이 발송 가능 조건보다 먼저
    assert action(stage(p, "PROPOSAL"), "deactivate")["reasonCode"] == "OPEN_STAGE_REQUIRED"
    _error(stage_act(co.admin, pid, "deactivate"), 409, "OPEN_STAGE_REQUIRED")
    assert get_pipeline(co.admin)["version"] == p["version"]


# ---------------------------------------------------------------- 사용 중 (B-3)


def test_stage_in_use_is_409_with_count_until_opportunities_move(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, pid = _ids(p, "QUALIFICATION", "PROPOSAL")
    first, second = new_opportunity(co.manager), new_opportunity(co.manager)
    body = _error(stage_act(co.admin, qid, "deactivate"), 409, "STAGE_IN_USE")
    assert body["openOpportunityCount"] == 2
    assert get_pipeline(co.admin)["version"] == p["version"]

    assert _move(co.manager, first, pid).status_code == 200
    _lose(env, co.manager, second)  # Lost 기회는 막지 않는다
    res = stage_act(co.admin, qid, "deactivate")
    assert res.status_code == 200, res.text
    assert stage(res.json(), "QUALIFICATION")["isActive"] is False
    assert_no_open_in_inactive(co.admin)


# ---------------------------------------------------------------- 비활성 단계와 기회 명령 (B-6·B-7)


def test_inactive_stage_is_refused_by_every_placement_path(env: Env) -> None:
    """단계를 받는 경로(단계 이동 `stageId`·재개 `targetStageId`)는 꺼진·없는·다른 기업 단계를 같은 422로,
    단계를 받지 않는 경로(생성·Lead 전환)는 첫 사용 중 진행 단계에서 시작한다."""
    co, other = fresh_company(env), fresh_company(env, "다른")
    p = get_pipeline(co.admin)
    qid, pid, nid, won = _ids(p, "QUALIFICATION", "PROPOSAL", "NEGOTIATION", "WON")
    foreign = stage(get_pipeline(other.admin), "PROPOSAL")["id"]
    moved = new_opportunity(co.manager)
    assert _move(co.manager, moved, pid).status_code == 200
    lost = _lose(env, co.manager, new_opportunity(co.manager))  # 직전 진행 단계 = 자격 확인
    assert stage_act(co.admin, qid, "deactivate").status_code == 200
    moved = get_opp(co.manager, moved["id"])

    for bad in (qid, str(new_id()), foreign):
        _field_error(_move(co.manager, moved, bad), "stageId", "INVALID_CHOICE")
        _field_error(
            opp_act(co.manager, lost, "reopen", {"reason": "재검토", "targetStageId": bad}),
            "targetStageId",
            "INVALID_CHOICE",
        )
    # 직전 진행 단계가 꺼졌는데 대상을 안 보내면 대상 필수
    _field_error(
        opp_act(co.manager, lost, "reopen", {"reason": "재검토"}), "targetStageId", "REQUIRED"
    )
    assert get_opp(co.manager, moved["id"])["stage"]["id"] == pid

    created = new_opportunity(co.manager)
    assert created["stage"]["stageKey"] == "PROPOSAL"
    lead = qualified_lead(co.manager)
    conv = lead_act(co.manager, lead, "convert", convert_body(), key())
    assert conv.status_code == 200, conv.text
    converted = get_opp(co.manager, conv.json()["conversion"]["opportunity"]["id"])
    assert converted["stage"]["stageKey"] == "PROPOSAL"

    reopened = opp_act(co.manager, lost, "reopen", {"reason": "재검토", "targetStageId": nid})
    assert reopened.status_code == 200 and reopened.json()["stage"]["id"] == nid
    # 성공 단계로의 이동은 기존 규칙 그대로(견적 수락 경로만)
    _field_error(_move(co.manager, moved, won), "stageId", "INVALID_CHOICE")
    assert_no_open_in_inactive(co.admin)


def test_inactive_stage_still_shows_in_lists_history_and_filters(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, pid = _ids(p, "QUALIFICATION", "PROPOSAL")
    opp = new_opportunity(co.manager)
    assert _move(co.manager, opp, pid).status_code == 200
    assert stage_act(co.admin, qid, "deactivate").status_code == 200

    listed = {s["stageKey"]: s for s in co.manager.get("/api/v1/pipeline-stages").json()["items"]}
    assert listed["QUALIFICATION"]["isActive"] is False and listed["PROPOSAL"]["isActive"]
    me = co.manager.get("/api/v1/auth/me").json()
    assert "QUALIFICATION" not in [s["stageKey"] for s in me["stages"]]  # /auth/me는 활성만(기존)
    history = co.manager.get(f"{OPPS}/{opp['id']}/stage-history").json()["items"]
    assert history[-1]["fromStage"]["id"] == qid and history[-1]["fromStage"]["isActive"] is False
    assert co.manager.get(OPPS, stageId=qid).json()["items"] == []
    assert co.manager.get(OPPS, stageId=str(new_id())).json()["items"] == []


# ---------------------------------------------------------------- 순서 (B-8)


def test_reorder_changes_advance_and_regress_direction(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, pid, nid = _ids(p, "QUALIFICATION", "PROPOSAL", "NEGOTIATION")
    opp = new_opportunity(co.manager)  # 자격 확인
    res = reorder(co.admin, [nid, pid, qid], p["version"])
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["version"] == p["version"] + 1
    assert [s["stageKey"] for s in body["stages"]] == [
        "NEGOTIATION",
        "PROPOSAL",
        "QUALIFICATION",
        "WON",
        "LOST",
    ]
    assert [s["sortOrder"] for s in body["stages"]] == [10, 20, 30, 40, 50]

    _field_error(_move(co.manager, opp, nid), "reason", "REASON_REQUIRED")  # 이제 역행
    back = _move(co.manager, opp, nid, reason="순서 바뀜")
    assert back.status_code == 200, back.text
    assert _move(co.manager, back.json(), qid).status_code == 200  # 순행
    history = co.manager.get(f"{OPPS}/{opp['id']}/stage-history").json()["items"]
    assert [h["transition"] for h in history[-2:]] == ["REGRESS", "ADVANCE"]

    same = reorder(co.admin, [nid, pid, qid])
    assert same.status_code == 200 and same.json()["version"] == body["version"]  # 바뀐 것 없음
    assert len(_audit(co.admin, action="pipeline.reorder_stages")) == 1


def test_reorder_needs_every_open_stage_once(env: Env) -> None:
    co = fresh_company(env)
    custom = stage(add_stage(co.admin, "보류"), "CUSTOM_1")
    assert stage_act(co.admin, custom["id"], "deactivate").status_code == 200
    p = get_pipeline(co.admin)
    qid, pid, nid, lost = _ids(p, "QUALIFICATION", "PROPOSAL", "NEGOTIATION", "LOST")
    v = p["version"]
    for ids in (
        [qid, pid, nid],  # 끈 단계도 넣어야 한다
        [qid, pid, nid, custom["id"], qid],
        [qid, pid, nid, custom["id"], lost],
        [qid, pid, nid, custom["id"], str(new_id())],
    ):
        _field_error(reorder(co.admin, ids, v), "stageIds", "INVALID_VALUE")
    empty = _error(reorder(co.admin, [], v), 422, "VALIDATION_ERROR")
    assert [e["field"] for e in empty["errors"]] == ["stageIds"]
    res = reorder(co.admin, [custom["id"], qid, pid, nid], v)
    assert res.status_code == 200
    assert res.json()["stages"][0]["stageKey"] == "CUSTOM_1"
    assert new_opportunity(co.manager)["stage"]["stageKey"] == "QUALIFICATION"  # 첫 '사용 중' 단계


# ---------------------------------------------------------------- 비활성화·재활성화


def test_inactive_stage_can_be_renamed_and_reactivated_and_repeats_are_409(env: Env) -> None:
    co = fresh_company(env)
    sid = stage(add_stage(co.admin, "임시"), "CUSTOM_1")["id"]
    assert stage_act(co.admin, sid, "deactivate").status_code == 200
    again = _error(stage_act(co.admin, sid, "deactivate"), 409, "INVALID_STATE_TRANSITION")
    assert again["nextAction"] == "RELOAD"
    p = get_pipeline(co.admin)
    assert action(stage(p, "CUSTOM_1"), "deactivate")["reasonCode"] == "INVALID_STATE_TRANSITION"
    renamed = patch_stage(co.admin, sid, {"label": "임시2", "allowsQuoteSend": True})
    assert renamed.status_code == 200
    assert stage(renamed.json(), "CUSTOM_1")["isActive"] is False
    res = stage_act(co.admin, sid, "reactivate")
    assert res.status_code == 200 and stage(res.json(), "CUSTOM_1")["isActive"] is True
    _error(stage_act(co.admin, sid, "reactivate"), 409, "INVALID_STATE_TRANSITION")


def test_available_actions_match_actual_results_for_every_stage(env: Env) -> None:
    """전수 대조: 여러 상태에서 단계마다 deactivate·reactivate를 실제로 보내 availableActions의 enabled·
    reasonCode와 응답(200 / 409 code)이 같은지 본다. 성공하면 되돌린다. update는 항상 enabled."""
    co = fresh_company(env)
    add_stage(co.admin, "보류")
    p = get_pipeline(co.admin)
    custom1 = stage(p, "CUSTOM_1")["id"]
    assert stage_act(co.admin, custom1, "deactivate").status_code == 200
    custom2 = stage(add_stage(co.admin, "실사"), "CUSTOM_2")["id"]
    opp = new_opportunity(co.manager)
    opp = _move(co.manager, opp, custom2).json()
    seen: set[str] = set()

    def walk() -> None:
        for s in get_pipeline(co.admin)["stages"]:
            for verb, undo in (("deactivate", "reactivate"), ("reactivate", "deactivate")):
                p = get_pipeline(co.admin)
                current = next(x for x in p["stages"] if x["id"] == s["id"])
                assert action(current, "update") == {
                    "action": "update",
                    "enabled": True,
                    "reasonCode": None,
                }
                expected = action(current, verb)
                res = stage_act(co.admin, s["id"], verb, p["version"])
                if expected["enabled"]:
                    assert res.status_code == 200, (s["stageKey"], verb, res.text)
                    assert stage_act(co.admin, s["id"], undo).status_code == 200
                else:
                    body = _error(res, 409, expected["reasonCode"])
                    seen.add(expected["reasonCode"])
                    if expected["reasonCode"] == "STAGE_IN_USE":
                        assert body["openOpportunityCount"] == current["openOpportunityCount"]

    walk()  # 기본 + 끈 단계 + 사용 중 단계
    nid = stage(get_pipeline(co.admin), "NEGOTIATION")["id"]
    assert patch_stage(co.admin, nid, {"allowsQuoteSend": False}).status_code == 200
    walk()  # 발송 가능 단계가 하나
    p = get_pipeline(co.admin)
    qid, pid = _ids(p, "QUALIFICATION", "PROPOSAL")
    assert _move(co.manager, opp, pid, reason="정리").status_code == 200
    for sid in (qid, nid, custom2):
        assert stage_act(co.admin, sid, "deactivate").status_code == 200
    walk()  # 사용 중 진행 단계가 하나(기회 있음) — 최소 조건이 사용 중보다 먼저
    assert seen == {
        "STAGE_PROTECTED",
        "INVALID_STATE_TRANSITION",
        "STAGE_IN_USE",
        "QUOTE_SEND_STAGE_REQUIRED",
        "OPEN_STAGE_REQUIRED",
    }


# ---------------------------------------------------------------- 보안: 404·403·DB 권한


def test_other_company_stage_is_the_same_404_as_a_missing_one(env: Env) -> None:
    co, other = fresh_company(env), fresh_company(env, "다른")
    foreign = stage(get_pipeline(other.admin), "PROPOSAL")["id"]
    v = get_pipeline(co.admin)["version"]

    def strip(res: Any) -> dict[str, Any]:
        assert res.status_code == 404, res.text
        assert res.headers.get("ETag") is None
        return {k: x for k, x in res.json().items() if k != "traceId"}

    for target in (foreign, str(new_id())):
        assert strip(patch_stage(co.admin, target, {"label": "남의 단계"}, v)) == strip(
            patch_stage(co.admin, str(new_id()), {"label": "남의 단계"}, v)
        )
        for verb in ("deactivate", "reactivate"):
            assert strip(stage_act(co.admin, target, verb, v))["code"] == "NOT_FOUND"
    before = get_pipeline(other.admin)
    assert stage(before, "PROPOSAL")["label"] == "제안" and before["version"] == 1


def test_permission_removed_is_403_on_the_next_request_and_managers_never_pass(env: Env) -> None:
    co = fresh_company(env)
    assert co.manager.get(PIPE).status_code == 403
    assert (
        co.manager.post(STAGES, json={"label": "영업 관리자"}, headers=if_match(1)).status_code
        == 403
    )
    assert co.admin.get(PIPE).status_code == 200
    owner_exec(
        env,
        co.company_id,
        "DELETE FROM role_permission WHERE permission = 'admin.pipeline.manage' AND role_id = "
        "(SELECT id FROM role WHERE code = 'ADMIN')",
    )
    res = co.admin.get(PIPE)  # 같은 세션, 바로 다음 요청
    assert res.status_code == 403 and res.json()["code"] == "FORBIDDEN"
    qid = stage(get_pipeline(fresh_company(env).admin), "QUALIFICATION")["id"]
    for call in (
        lambda: co.admin.post(STAGES, json={"label": "권한 없음"}, headers=if_match(1)),
        lambda: co.admin.post(f"{STAGES}/{qid}/actions/deactivate", headers=if_match(1)),
        lambda: put(co.admin, f"{STAGES}/order", {"stageIds": [qid]}, if_match(1)),
    ):
        assert call().status_code == 403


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


_INSERT_STAGE = (
    "INSERT INTO pipeline_stage (id, company_id, created_at, updated_at, created_by, updated_by, "
    "pipeline_id, stage_key, label, sort_order, category, allows_quote_send, is_active) "
    "SELECT gen_random_uuid(), company_id, now(), now(), :u, :u, id, :k, :l, 99, 'OPEN', false, true "
    "FROM pipeline"
)
_INSERT_PIPELINE = (
    "INSERT INTO pipeline (id, company_id, created_at, updated_at, created_by, updated_by, name, "
    "is_default, is_active) VALUES (gen_random_uuid(), :c, now(), now(), :u, :u, 'x', false, true)"
)


def test_db_runtime_roles_cannot_delete_stages_or_create_pipelines_and_worker_cannot_write(
    env: Env, app_engine: Engine, worker_engine: Engine
) -> None:
    """B-9 4: crm_app은 pipeline SELECT·UPDATE, pipeline_stage SELECT·INSERT·UPDATE만. crm_worker는 SELECT만."""
    co = fresh_company(env)
    args = {"c": co.company_id, "u": env.system_user_id, "k": "CUSTOM_9", "l": "앱 단계"}
    with app_engine.begin() as conn:
        set_db_company_context(conn, co.company_id)
        conn.execute(text("SELECT id FROM pipeline FOR SHARE")).all()  # FOR SHARE에는 UPDATE 권한
        conn.execute(text("UPDATE pipeline SET name = name"))
        conn.execute(text(_INSERT_STAGE), args)
        conn.execute(text("UPDATE pipeline_stage SET label = label"))
    for stmt in (
        "DELETE FROM pipeline_stage",
        "DELETE FROM pipeline",
        _INSERT_PIPELINE,
        "TRUNCATE pipeline_stage",
    ):
        with pytest.raises(ProgrammingError, match="permission denied"), app_engine.begin() as conn:
            set_db_company_context(conn, co.company_id)
            conn.execute(text(stmt), args)
    with worker_engine.begin() as conn:
        set_db_company_context(conn, co.company_id)
        assert conn.execute(text("SELECT count(*) FROM pipeline_stage")).scalar_one() == 6
    for stmt in (
        _INSERT_STAGE,
        _INSERT_PIPELINE,
        "UPDATE pipeline SET name = name",
        "UPDATE pipeline_stage SET label = label",
        "DELETE FROM pipeline_stage",
    ):
        with (
            pytest.raises(ProgrammingError, match="permission denied"),
            worker_engine.begin() as conn,
        ):
            set_db_company_context(conn, co.company_id)
            conn.execute(text(stmt), args)


def test_db_checks_keep_closed_stages_fixed_and_stage_keys_known(env: Env) -> None:
    co = fresh_company(env)
    for stmt in (
        "UPDATE pipeline_stage SET is_active = false WHERE stage_key = 'WON'",
        "UPDATE pipeline_stage SET allows_quote_send = true WHERE stage_key = 'LOST'",
    ):
        with pytest.raises(IntegrityError, match="ck_pipeline_stage_closed_stage_fixed"):
            owner_exec(env, co.company_id, stmt)
    for bad in ("CUSTOM_0", "FOO", "CUSTOM_01", "custom_1"):
        with pytest.raises(IntegrityError, match="ck_pipeline_stage_stage_key"):
            owner_exec(env, co.company_id, _INSERT_STAGE, u=env.system_user_id, k=bad, l=bad)
    owner_exec(env, co.company_id, _INSERT_STAGE, u=env.system_user_id, k="CUSTOM_12", l="허용")


# ---------------------------------------------------------------- provisioning 재실행 (B-9 5)


def test_provisioning_rerun_keeps_every_admin_edit(env: Env) -> None:
    co = fresh_company(env)
    p = get_pipeline(co.admin)
    qid, pid, nid, won = _ids(p, "QUALIFICATION", "PROPOSAL", "NEGOTIATION", "WON")
    assert patch_stage(co.admin, won, {"label": "수주"}).status_code == 200
    assert patch_stage(co.admin, qid, {"label": "검증"}).status_code == 200  # 첫 판 이름과 같아도
    custom = stage(add_stage(co.admin, "현장 실사", send=True), "CUSTOM_1")["id"]
    assert reorder(co.admin, [custom, nid, pid, qid]).status_code == 200
    assert stage_act(co.admin, nid, "deactivate").status_code == 200
    before = get_pipeline(co.admin)

    for _ in range(2):
        with env.owner_engine.begin() as conn:
            seed_company(conn, company_id=co.company_id, now=T0)
    assert get_pipeline(co.admin) == before


# ---------------------------------------------------------------- 감사


def test_stage_changes_are_audited_with_before_and_after(env: Env) -> None:
    co = fresh_company(env)
    created = stage(add_stage(co.admin, "현장 실사"), "CUSTOM_1")
    assert patch_stage(co.admin, created["id"], {"label": "현장 확인"}).status_code == 200
    assert stage_act(co.admin, created["id"], "deactivate").status_code == 200
    assert stage_act(co.admin, created["id"], "reactivate").status_code == 200
    p = get_pipeline(co.admin)
    order = _open_ids(p)
    assert reorder(co.admin, [order[-1], *order[:-1]]).status_code == 200

    rows = {r["action"]: r for r in _audit(co.admin, entityId=created["id"])}
    assert set(rows) == {
        "pipeline_stage.create",
        "pipeline_stage.update",
        "pipeline_stage.deactivate",
        "pipeline_stage.reactivate",
    }
    assert rows["pipeline_stage.update"]["changes"]["label"] == ["현장 실사", "현장 확인"]
    assert rows["pipeline_stage.deactivate"]["changes"]["is_active"] == [True, False]
    assert rows["pipeline_stage.reactivate"]["changes"]["is_active"] == [False, True]
    (reordered,) = _audit(co.admin, entityId=p["id"], action="pipeline.reorder_stages")
    keys = ["QUALIFICATION", "PROPOSAL", "NEGOTIATION", "CUSTOM_1"]
    assert reordered["changes"]["stageOrder"] == [keys, [keys[-1], *keys[:-1]]]
