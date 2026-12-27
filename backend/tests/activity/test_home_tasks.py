"""P6 홈 요약 — Task 두 영역(오늘 할 일·지난 할 일): 건수·상위 N·정렬, 기업 시간대 자정 경계(Clock), 역할별 가용 여부,
권한 없는 영역 구분, 격리, 쿼리 수 고정. (승인 대기·조치 필요 영역은 tests/integration/test_home_summary.py)

기준 시각 `NOW` = 2026-11-30 12:00 KST(03:00Z, 월요일), 기업 시간대 Asia/Seoul.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event
from sqlalchemy.engine import Engine

from chz_crm.modules.iam import public as iam
from tests.activity.conftest import NOW, Rig, User, create_task, if_match
from tests.rbac.conftest import add_member, login_client

HOME = "/api/v1/home/summary"
END_OF_TODAY = datetime(2026, 11, 30, 15, 0, tzinfo=UTC)  # 12-01 00:00 KST


def _z(when: datetime) -> str:
    return when.astimezone(UTC).isoformat().replace("+00:00", "Z")


def _timed(user: User, due: datetime, title: str | None = None) -> dict[str, Any]:
    fields: dict[str, Any] = {"dueDate": None, "dueAt": _z(due)}
    if title is not None:
        fields["title"] = title
    return create_task(user, **fields)


def _home(user: User, **params: Any) -> dict[str, Any]:
    res = user.get(HOME, **params)
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def _close(user: User, task: dict[str, Any], verb: str, body: Any = None) -> None:
    res = user.post(
        f"/api/v1/tasks/{task['id']}/actions/{verb}", json=body, headers=if_match(task["version"])
    )
    assert res.status_code == 200, res.text


def _titles(area: dict[str, Any]) -> list[str]:
    return [i["title"] for i in area["items"]]


# ---------------------------------------------------------------- 건수·상위 N·정렬


def test_counts_top_n_and_sort_order(rig: Rig) -> None:
    # 담당자별로 격리하려고 이 테스트에서만 쓰는 새 사용자
    rep = _fresh_rep(rig, "A", "sort")
    overdue_dues = [NOW - timedelta(days=2), NOW - timedelta(days=1), NOW - timedelta(hours=1)]
    today_dues = [
        NOW + timedelta(hours=2),
        NOW + timedelta(hours=7),
        END_OF_TODAY - timedelta(seconds=1),
        END_OF_TODAY,  # 자정 정각 = 오늘의 끝(포함)
    ]
    later = END_OF_TODAY + timedelta(seconds=1)  # 내일 → 오늘·지난 어느 쪽도 아니다
    names: dict[str, datetime] = {}
    # 만든 순서를 섞어서(정렬이 만든 순서가 아님을 보인다)
    for i, due in enumerate([*reversed(overdue_dues), *reversed(today_dues), later]):
        title = f"가상 정렬 {i:02d}"
        _timed(rep, due, title)
        names[title] = due
    done = _timed(rep, NOW + timedelta(hours=3), "가상 완료")
    _close(rep, done, "complete")
    cancelled = _timed(rep, NOW - timedelta(hours=3), "가상 취소")
    _close(rep, cancelled, "cancel", {"reason": "가상 사유"})

    body = _home(rep, limit=2)
    assert body["limit"] == 2
    assert body["asOf"].startswith("2026-11-30T03:00:00")
    assert body["asOfDate"] == "2026-11-30" and body["timezone"] == "Asia/Seoul"
    assert body["today"]["available"] is True and body["overdue"]["available"] is True
    assert (body["today"]["count"], body["overdue"]["count"]) == (4, 3)
    # 상위 2건 = 기한 오름차순
    by_due = sorted(names, key=names.__getitem__)
    expected_overdue = [t for t in by_due if names[t] <= NOW][:2]
    expected_today = [t for t in by_due if NOW < names[t] <= END_OF_TODAY][:2]
    assert _titles(body["overdue"]) == expected_overdue
    assert _titles(body["today"]) == expected_today
    item = body["today"]["items"][0]
    assert set(item) == {"id", "title", "dueAt", "dueDateOnly", "dueDate", "target"}
    assert item["dueDateOnly"] is False and item["dueDate"] is None and item["target"] is None
    assert "availableActions" not in item

    full = _home(rep, limit=20)
    assert [i["title"] for i in full["today"]["items"]] == [
        t for t in by_due if NOW < names[t] <= END_OF_TODAY
    ]
    assert len(full["overdue"]["items"]) == 3 and full["overdue"]["count"] == 3
    # 기본 limit = 5
    assert _home(rep)["limit"] == 5


def test_target_summary_prefers_opportunity_then_lead_then_account(rig: Rig) -> None:
    from tests.activity.conftest import create_account
    from tests.quotation.conftest import create_opportunity

    rep = _fresh_rep(rig, "A", "target")
    account = create_account(rep)
    opp = create_opportunity(rep, account["id"])
    due = _z(NOW + timedelta(hours=1))
    create_task(rep, dueDate=None, dueAt=due, title="가상 기회 대상", opportunityId=opp["id"])
    create_task(rep, dueDate=None, dueAt=due, title="가상 고객 대상", accountId=account["id"])
    create_task(rep, dueDate=None, dueAt=due, title="가상 대상 없음")
    items = {i["title"]: i for i in _home(rep)["today"]["items"]}
    assert items["가상 기회 대상"]["target"]["type"] == "OPPORTUNITY"
    assert items["가상 기회 대상"]["target"]["id"] == opp["id"]
    assert items["가상 고객 대상"]["target"] == {
        "type": "ACCOUNT",
        "id": account["id"],
        "label": account["name"],
        "restricted": False,  # 고객은 가림 대상이 아니다(P7 §5)
    }
    assert items["가상 대상 없음"]["target"] is None


# ---------------------------------------------------------------- 날짜 경계


def test_midnight_boundary_in_company_timezone(rig: Rig) -> None:
    """날짜만 입력한 기한은 선택일의 기업 시간대 다음 날 00:00까지 '오늘', 그 순간부터 '지난'."""
    rep = _fresh_rep(rig, "A", "midnight")
    today_task = create_task(rep, dueDate="2026-11-30", title="가상 오늘 날짜")  # due 11-30T15:00Z
    yesterday = create_task(rep, dueDate="2026-11-29", title="가상 어제 날짜")  # due 11-29T15:00Z
    try:
        rig.at(datetime(2026, 11, 30, 14, 59, 59, tzinfo=UTC))  # 23:59:59 KST
        body = _home(rep)
        assert body["asOfDate"] == "2026-11-30"
        assert _titles(body["today"]) == [today_task["title"]]
        assert _titles(body["overdue"]) == [yesterday["title"]]
        assert body["today"]["items"][0]["dueDate"] == "2026-11-30"

        rig.at(datetime(2026, 11, 30, 15, 0, 0, tzinfo=UTC))  # 12-01 00:00 KST
        body = _home(rep)
        assert body["asOfDate"] == "2026-12-01"  # 기준 날짜는 기업 시간대
        assert body["today"]["count"] == 0 and body["today"]["items"] == []
        assert _titles(body["overdue"]) == [yesterday["title"], today_task["title"]]
        # 자정 직전 UTC 날짜는 같지만 기업 날짜가 다르다 — UTC 날짜 기준이 아니라는 확인
        rig.at(datetime(2026, 11, 30, 23, 59, 59, tzinfo=UTC))
        assert _home(rep)["asOfDate"] == "2026-12-01"
    finally:
        rig.reset()


def test_timed_due_moves_from_today_to_overdue_exactly_at_the_time(rig: Rig) -> None:
    rep = _fresh_rep(rig, "A", "timed")
    due = datetime(2026, 11, 30, 8, 0, tzinfo=UTC)
    task = _timed(rep, due, "가상 시각 기한")
    try:
        rig.at(due - timedelta(seconds=1))
        body = _home(rep)
        assert _titles(body["today"]) == [task["title"]] and body["overdue"]["count"] == 0
        rig.at(due)
        body = _home(rep)
        assert body["today"]["count"] == 0 and _titles(body["overdue"]) == [task["title"]]
    finally:
        rig.reset()


# ---------------------------------------------------------------- 역할·권한


def test_only_my_open_tasks_for_every_role_and_company_isolation(rig: Rig) -> None:
    rep = _fresh_rep(rig, "A", "mine")
    other = rig.user("A", "rep2")
    manager = rig.user("A", "manager")
    b_rep = rig.user("B", "rep")
    due = NOW + timedelta(hours=1)
    mine = _timed(rep, due, "가상 내 것")
    _timed(other, due, "가상 다른 담당자")
    owned_by_manager = _timed(manager, due, "가상 관리자 것")
    _timed(b_rep, due, "가상 타 기업")
    # 영업 관리자(COMPANY)가 남의 Task를 재배정해 와도 홈에는 "내 담당"만
    res = manager.post(
        f"/api/v1/tasks/{mine['id']}/actions/reassign",
        json={"ownerUserId": str(rep.user_id)},
        headers=if_match(mine["version"]),
    )
    assert res.status_code == 200, res.text

    assert _titles(_home(rep)["today"]) == ["가상 내 것"]
    manager_titles = _titles(_home(manager)["today"])
    assert manager_titles == [owned_by_manager["title"]]  # COMPANY 범위여도 남의 Task는 없다
    assert "가상 타 기업" not in manager_titles
    assert "가상 타 기업" in _titles(_home(b_rep, limit=20)["today"])
    assert "가상 내 것" not in _titles(_home(b_rep, limit=20)["today"])


def test_area_availability_follows_each_role_permissions(rig: Rig) -> None:
    for key in ("rep", "manager", "admin", "integration"):
        user = rig.user("A", key)
        me = user.get("/api/v1/auth/me").json()
        granted = {p["permission"] for p in me["permissions"]}
        body = _home(user)
        assert body["today"]["available"] is ("task.read" in granted), key
        assert body["overdue"]["available"] is ("task.read" in granted), key
        approvals = {"quotation.approve", "quotation.read"} <= granted
        assert body["pendingApproval"]["available"] is approvals, key
        assert body["actionRequired"]["available"] is ("integration.read" in granted), key
        for name in ("today", "overdue", "pendingApproval", "actionRequired"):
            area = body[name]
            if area["available"]:
                assert isinstance(area["count"], int) and isinstance(area["items"], list)
            else:  # 권한 없음 ≠ 0건: count·items가 null
                assert area["count"] is None and area["items"] is None
    # 명시적으로 알려진 값(권한 표 §3.2): 영업 담당자는 Task만, 연동 운영자는 조치 필요만
    rep_body = _home(rig.user("A", "rep"))
    assert (rep_body["today"]["available"], rep_body["pendingApproval"]["available"]) == (
        True,
        False,
    )
    op_body = _home(rig.user("A", "integration"))
    assert (op_body["today"]["available"], op_body["actionRequired"]["available"]) == (
        False,
        True,
    )


def test_no_permission_at_all_is_200_with_empty_unavailable_areas(rig: Rig) -> None:
    env = rig.env
    _, email = add_member(
        env.owner_engine,
        env.database,
        env.system_user_id,
        company_id=env.companies["A"],
        roles=(),
        prefix="home-none",
    )
    client, _csrf = login_client(env.app, email)
    res = client.get(HOME)
    assert res.status_code == 200, res.text
    body = res.json()
    for name in ("today", "overdue", "pendingApproval", "actionRequired"):
        assert body[name] == {"available": False, "count": None, "items": None}
    assert body["asOfDate"] == "2026-11-30"


def test_unauthenticated_is_401_and_bad_limit_is_422(rig: Rig) -> None:
    anonymous = TestClient(rig.env.app)
    assert anonymous.get(HOME).status_code == 401
    rep = rig.user("A", "rep")
    for bad in ("0", "21", "x"):
        assert rep.get(HOME, limit=bad).status_code == 422, bad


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


def test_query_count_does_not_depend_on_row_count(rig: Rig) -> None:
    from tests.activity.conftest import create_account

    rep = _fresh_rep(rig, "A", "queries")

    def add(i: int) -> None:
        account = create_account(rep)
        for sign, label in ((1, "오늘"), (-1, "지난")):
            create_task(
                rep,
                dueDate=None,
                dueAt=_z(NOW + sign * timedelta(hours=1 + i)),
                title=f"가상 쿼리 {label} {i}",
                accountId=account["id"],
            )

    add(0)
    one = _count(lambda: _home(rep, limit=20))
    for i in range(1, 7):
        add(i)
    full = _count(lambda: _home(rep, limit=20))
    body = _home(rep, limit=20)
    assert (body["today"]["count"], body["overdue"]["count"]) == (7, 7)
    assert full == one, (one, full)  # 행이 7배여도 쿼리 수는 같다(N+1 없음)


# ---------------------------------------------------------------- 지원


_fresh: dict[tuple[str, str], User] = {}


def _fresh_rep(rig: Rig, company: str, tag: str) -> User:
    """테스트마다 새 영업 담당자(담당 Task가 섞이지 않게)."""
    key = (company, tag)
    cached = _fresh.get(key)
    if cached is not None and cached.client is not None:
        return cached
    env = rig.env
    user_id, email = add_member(
        env.owner_engine,
        env.database,
        env.system_user_id,
        company_id=env.companies[company],
        roles=(iam.RoleCode.SALES_REP,),
        prefix=f"home-{tag}",
    )
    client, csrf = login_client(env.app, email)
    user = User(company, f"home-{tag}", env.companies[company], user_id, email, client, csrf)
    _fresh[key] = user
    return user


@pytest.fixture(autouse=True)
def _reset_clock(rig: Rig) -> Any:
    rig.reset()
    yield
    rig.reset()
