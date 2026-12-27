"""P6 홈 요약 — 승인 대기(견적, 만료 반영·범위·본인 제출 포함)·조치 필요(연동 요청) 영역과 기업 격리·쿼리 수.

Task 영역은 tests/activity/test_home_tasks.py. 가상 데이터.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import event, select
from sqlalchemy.engine import Engine

from chz_crm.modules.quotation.infrastructure.models import QuotationRevision
from tests.conftest import T0
from tests.customer.conftest import User
from tests.integration.conftest import Rig
from tests.quotation.transition_support import new_quote, prepare

HOME = "/api/v1/home/summary"


def _home(user: User, **params: Any) -> dict[str, Any]:
    res = user.get(HOME, **params)
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def _submitted_at(rig: Rig, quote: dict[str, Any], hours_ago: int, company: str = "A") -> None:
    """제출 시각을 정해 정렬을 검증한다(`prepare`는 모두 같은 시각)."""

    def fn(s: Any) -> None:
        rev = s.scalars(
            select(QuotationRevision).where(QuotationRevision.quotation_id == UUID(quote["id"]))
        ).one()
        rev.submitted_at = T0 - timedelta(hours=hours_ago)

    rig.env.run_as(rig.tenant(company), fn)


# ---------------------------------------------------------------- 승인 대기


def test_pending_approval_count_order_expiry_and_scope(rig: Rig) -> None:
    manager = rig.env.user("A", "manager")
    rep = rig.env.user("A", "rep")
    old = new_quote(rig.env)
    mid = new_quote(rig.env)
    new = new_quote(rig.env)
    for q in (old, mid, new):
        prepare(rig.env, q, "PENDING_APPROVAL")
    _submitted_at(rig, old, 30)
    _submitted_at(rig, mid, 20)
    _submitted_at(rig, new, 10)
    expired = new_quote(rig.env)
    prepare(rig.env, expired, "PENDING_APPROVAL", expired=True)  # 유효기간 지남 → EXPIRED
    approved = new_quote(rig.env)
    prepare(rig.env, approved, "APPROVED")
    draft = new_quote(rig.env)
    prepare(rig.env, draft, "DRAFT")
    new_quote(rig.env, "B")  # 다른 기업(DRAFT) — 영향 없음
    b_pending = new_quote(rig.env, "B")
    prepare(rig.env, b_pending, "PENDING_APPROVAL", company="B")

    body = _home(manager, limit=2)
    area = body["pendingApproval"]
    assert area["available"] is True and area["count"] == 3  # 만료·승인됨·DRAFT 제외
    # 오래 기다린 순(제출 시각 오름차순), 상위 2건
    assert [i["id"] for i in area["items"]] == [old["id"], mid["id"]]
    item = area["items"][0]
    assert set(item) == {
        "id",
        "quoteNumber",
        "accountId",
        "accountName",
        "submittedAt",
        "expiresAt",
    }
    assert item["quoteNumber"] == old["quoteNumber"]
    assert item["accountId"] == old["account"]["id"] and item["accountName"]
    assert "availableActions" not in item
    # 승인함(견적 목록)과 같은 대상·건수
    inbox = manager.get(
        "/api/v1/quotations", effectiveStatus="PENDING_APPROVAL", sort="submittedAt", pageSize=200
    ).json()
    assert inbox["total"] == area["count"]
    assert [i["id"] for i in inbox["items"][:2]] == [i["id"] for i in area["items"]]
    # 영업 담당자는 승인 권한이 없어 영역 자체가 없다(0건이 아니다)
    assert _home(rep)["pendingApproval"] == {"available": False, "count": None, "items": None}
    # 기업 격리
    assert _home(rig.env.user("B", "manager"))["pendingApproval"]["count"] == 1


def test_pending_approval_includes_own_submissions_like_the_inbox(rig: Rig) -> None:
    manager = rig.env.user("A", "manager")
    before = _home(manager)["pendingApproval"]["count"]
    own = new_quote(rig.env)
    prepare(rig.env, own, "PENDING_APPROVAL", submitter="manager")
    area = _home(manager, limit=20)["pendingApproval"]
    assert area["count"] == before + 1 and own["id"] in {i["id"] for i in area["items"]}
    inbox = manager.get(
        "/api/v1/quotations", effectiveStatus="PENDING_APPROVAL", pageSize=200
    ).json()
    assert inbox["total"] == area["count"]


def test_pending_approval_expires_with_the_clock_not_stored_status(rig: Rig) -> None:
    """저장 상태는 PENDING_APPROVAL이어도 만료 시각이 지나면 건수에서 빠진다(목록 effectiveStatus와 같은 식)."""
    manager = rig.env.user("A", "manager")
    quote = new_quote(rig.env)
    prepare(rig.env, quote, "PENDING_APPROVAL")
    before = _home(manager)["pendingApproval"]["count"]
    prepare(rig.env, quote, "PENDING_APPROVAL", expired=True)
    after = _home(manager)["pendingApproval"]["count"]
    assert after == before - 1


# ---------------------------------------------------------------- 조치 필요


def _action_required(rig: Rig) -> UUID:
    request_id = rig.accepted()
    rig.step(rig.delivery(), request_id)
    assert rig.row(request_id).status == "ACTION_REQUIRED"
    return request_id


def test_action_required_for_integration_operator_only(rig: Rig) -> None:
    op = rig.operator()
    before = _home(op)["actionRequired"]["count"]
    request_id = _action_required(rig)
    row = rig.row(request_id)
    body = _home(op, limit=20)
    area = body["actionRequired"]
    assert area["available"] is True and area["count"] == before + 1
    mine = next(i for i in area["items"] if i["id"] == str(request_id))
    assert mine == {
        "id": str(request_id),
        "quoteNumber": row.commercial_snapshot["quotation"]["quoteNumber"],
        "customerName": row.commercial_snapshot["customer"]["name"],
        "actionCode": "UNMAPPED_CUSTOMER",
        "updatedAt": mine["updatedAt"],
    }
    # 영업·관리자 역할은 연동 조회 권한이 없어 영역이 없다(명세에 없는 "내 견적의 조치 필요"는 만들지 않았다)
    for key in ("rep", "manager", "admin"):
        assert _home(rig.env.user("A", key))["actionRequired"] == {
            "available": False,
            "count": None,
            "items": None,
        }
    # 다른 기업 운영자에게는 보이지 않는다
    b_items = _home(rig.operator("B"), limit=20)["actionRequired"]
    assert b_items["available"] is True
    assert str(request_id) not in {i["id"] for i in b_items["items"]}
    # 조치 후 재개·성공하면 빠진다
    rig.map_all(request_id)
    assert rig.retry(request_id).status_code == 200
    rig.step(rig.delivery(), request_id)
    assert rig.row(request_id).status == "SUCCEEDED"
    assert _home(op)["actionRequired"]["count"] == before


def test_operator_sees_tasks_and_approvals_unavailable(rig: Rig) -> None:
    body = _home(rig.operator())
    assert body["today"]["available"] is False and body["overdue"]["available"] is False
    assert body["pendingApproval"]["available"] is False
    assert body["actionRequired"]["available"] is True


# ---------------------------------------------------------------- 쿼리 수


def _count(fn: Callable[[], Any]) -> int:
    statements: list[str] = []

    def before(*args: Any) -> None:
        statements.append(str(args[2]))

    event.listen(Engine, "before_cursor_execute", before)
    try:
        fn()
    finally:
        event.remove(Engine, "before_cursor_execute", before)
    return len(statements)


def test_query_count_fixed_for_manager_and_operator(rig: Rig) -> None:
    manager = rig.env.user("A", "manager")
    op = rig.operator()
    # 이 시점에 이미 행이 있다 — 먼저 행이 없는 기업 B로 기준을 잡는다
    base_manager = _count(lambda: _home(rig.env.user("B", "manager"), limit=20))
    base_op = _count(lambda: _home(rig.operator("B"), limit=20))
    # B의 요청들이 따로 행을 갖게 되기 전, A 쪽에 행을 더 만든다
    for _ in range(3):
        q = new_quote(rig.env)
        prepare(rig.env, q, "PENDING_APPROVAL")
        _action_required(rig)
    assert _home(manager, limit=20)["pendingApproval"]["count"] >= 3
    assert _home(op, limit=20)["actionRequired"]["count"] >= 3
    assert _count(lambda: _home(manager, limit=20)) == base_manager
    assert _count(lambda: _home(op, limit=20)) == base_op


# ---------------------------------------------------------------- 훅 조립


def test_action_required_hook_is_required_and_registered_by_composition() -> None:
    """조치 필요 영역의 훅은 필수(연동 구현) — 진입점(API·Worker)이 거치는 `composition.assemble`이 등록한다."""
    import pytest

    from chz_crm.composition import HOOK_POINTS, assemble
    from chz_crm.modules.reporting import public as reporting
    from chz_crm.shared.hooks import HookRegistry, MissingHookError

    registry = assemble()
    assert registry.providers(reporting.HOME_ACTION_REQUIRED_PROVIDER) == ("integration",)
    empty = HookRegistry(HOOK_POINTS)
    with pytest.raises(MissingHookError, match=r"reporting\.HomeActionRequiredProvider"):
        empty.validate()
