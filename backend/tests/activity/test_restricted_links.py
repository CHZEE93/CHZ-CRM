"""P7 BE-5 Task·활동·홈에서 읽을 수 없는 거래명 가림 + 멱등 재응답
(P7 §5, 오너 C-7, api-conventions v1.0.36 §5·§8·§10.1).

이름을 내보내는 경로(전수, `present._Refs` 한 곳을 지난다):
- `GET /tasks`, `GET /tasks/{id}`, `GET /activities`, `GET /activities/{id}`, `GET /home/summary`(할 일 대상)
- 쓰기 응답: `POST·PATCH /tasks`, `POST /tasks/{id}/actions/{complete,cancel,change-due,reassign}`,
  `POST·PATCH /activities`
- 멱등 재응답: 위 쓰기 응답 + `POST /leads/{id}/actions/convert`의 `conversion.opportunity`

권한 조합: 담당자(OWN — 남에게 이관된 거래는 가림), 관리자(COMPANY — 보임), 조회 권한 없는 역할(시험 자료로 권한 행을
직접 뺀다 — 역할 편집 API로는 만들 수 없는 상태). 읽을 수 없으면 `{id, 이름: null, 번호: null, restricted: true}`,
이름·번호는 본문 어디에도 없다. 고객·연락처 참조는 그대로다.
"""

from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import event, text

from chz_crm.modules.activity.application import present
from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import set_db_company_context
from tests.activity.conftest import (
    ACTIVITIES,
    NOW,
    TASKS,
    Rig,
    User,
    create_account,
    create_activity,
    create_task,
    if_match,
)
from tests.admin.test_roles_a1 import make_role
from tests.lead.conftest import act as lead_act
from tests.lead.conftest import advance, convert_body, create_lead
from tests.rbac.conftest import add_member, login_client
from tests.sales.conftest import create_opportunity

LEADS = "/api/v1/leads"
OPPS = "/api/v1/opportunities"
QUOTES = "/api/v1/quotations"
HOME = "/api/v1/home/summary"


# ---------------------------------------------------------------- 도우미


def _key() -> dict[str, str]:
    return {"Idempotency-Key": str(new_id())}


def _transfer(manager: User, kind: str, record_id: str, to: User) -> None:
    path = LEADS if kind == "lead" else OPPS
    current = manager.get(f"{path}/{record_id}").json()
    res = manager.post(
        f"{path}/{record_id}/actions/transfer",
        json={"ownerUserId": str(to.user_id)},
        headers=if_match(current["version"]),
    )
    assert res.status_code == 200, res.text


def _deals(rig: Rig, owner: User) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    """(고객, Lead, 영업기회) — 모두 `owner` 소유."""
    account = create_account(owner)
    lead = create_lead(owner)
    opp = create_opportunity(owner, account["id"])
    return account, lead, opp


def _secrets(lead: dict[str, Any], opp: dict[str, Any]) -> list[str]:
    return [lead["companyName"], opp["name"], opp["opportunityNumber"]]


def _no_secret(payload: Any, secrets: list[str]) -> None:
    raw = json.dumps(payload, ensure_ascii=False)
    for secret in secrets:
        assert secret not in raw, secret


def _restricted(ref: dict[str, Any], record_id: str, *, opportunity: bool) -> None:
    if opportunity:
        assert ref == {"id": record_id, "name": None, "opportunityNumber": None, "restricted": True}
    else:
        assert ref == {"id": record_id, "companyName": None, "restricted": True}


def _visible(ref: dict[str, Any], record: dict[str, Any], *, opportunity: bool) -> None:
    assert ref["restricted"] is False and ref["id"] == record["id"]
    if opportunity:
        assert ref["name"] == record["name"]
        assert ref["opportunityNumber"] == record["opportunityNumber"]
    else:
        assert ref["companyName"] == record["companyName"]


def _custom_member(rig: Rig, prefix: str) -> tuple[User, str]:
    """SALES_REP을 복사한 사용자 정의 역할의 새 담당자(권한 행을 직접 바꿔도 다른 시험에 영향이 없다)."""
    env = rig.env
    company_id = env.companies["A"]
    code = make_role(env, company_id, copy_of="SALES_REP")
    user_id, email = add_member(
        env.owner_engine,
        env.database,
        env.system_user_id,
        company_id=company_id,
        roles=(code,),  # type: ignore[arg-type]
        prefix=prefix,
    )
    client, csrf = login_client(env.app, email)
    return User("A", prefix, company_id, user_id, email, client, csrf), code


def _grants(rig: Rig, code: str, permissions: tuple[str, ...], *, present: bool) -> None:
    """시험 자료: 역할의 권한 행을 직접 빼거나(OWN 행) 되돌린다 — 역할 편집 API는 행위·조회 권한을 함께 묶는다."""
    company_id = rig.env.companies["A"]
    with rig.env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        role_id = conn.execute(
            text("SELECT id FROM role WHERE code = :c AND company_id = :co"),
            {"c": code, "co": company_id},
        ).scalar_one()
        for permission in permissions:
            if present:
                conn.execute(
                    text(
                        "INSERT INTO role_permission (id, company_id, created_at, updated_at, "
                        "created_by, updated_by, role_id, permission, scope, access_level) VALUES "
                        "(gen_random_uuid(), :co, now(), now(), :u, :u, :r, :p, 'OWN', 'FULL') "
                        "ON CONFLICT DO NOTHING"
                    ),
                    {"co": company_id, "u": rig.env.system_user_id, "r": role_id, "p": permission},
                )
            else:
                conn.execute(
                    text("DELETE FROM role_permission WHERE role_id = :r AND permission = :p"),
                    {"r": role_id, "p": permission},
                )


def _stored(rig: Rig, user: User, key: dict[str, str]) -> list[tuple[Any, ...]]:
    """그 사용자·키의 멱등 기록 전부(행 수와 저장 본문·상태·머리글)."""
    with rig.env.owner_engine.begin() as conn:
        set_db_company_context(conn, rig.env.companies["A"])
        rows = conn.execute(
            text(
                "SELECT response_status, response_body, response_headers, resource_ref "
                "FROM idempotency_record WHERE user_id = :u AND idem_key = :k"
            ),
            {"u": user.user_id, "k": key["Idempotency-Key"]},
        ).all()
    return [tuple(r) for r in rows]


def _same_user(rig: Rig, user: User) -> User:
    """같은 사용자의 다른 세션(동시 요청용 — 클라이언트를 스레드끼리 나누지 않는다)."""
    client, csrf = login_client(rig.env.app, user.email)
    return User(user.company, user.key, user.company_id, user.user_id, user.email, client, csrf)


def _without_trace(res: Any) -> dict[str, Any]:
    body: dict[str, Any] = res.json()
    body.pop("traceId", None)
    return body


# ---------------------------------------------------------------- 조회·쓰기 응답 (OWN · COMPANY)


def test_every_read_and_write_response_hides_transferred_deal_names(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    account, lead, opp = _deals(rig, rep2)
    task = create_task(
        rep2,
        dueDate=None,
        dueAt=(NOW + timedelta(hours=1)).isoformat(),
        leadId=lead["id"],
        opportunityId=opp["id"],
        accountId=account["id"],
    )
    activity = create_activity(rep2, leadId=lead["id"], opportunityId=opp["id"])
    _visible(task["lead"], lead, opportunity=False)
    _visible(task["opportunity"], opp, opportunity=True)

    _transfer(manager, "lead", lead["id"], rep)
    _transfer(manager, "opportunity", opp["id"], rep)
    secrets = _secrets(lead, opp)

    detail = rep2.get(f"{TASKS}/{task['id']}").json()
    responses: dict[str, Any] = {
        "GET /tasks": rep2.get(TASKS).json(),
        "GET /tasks/{id}": detail,
        "GET /activities": rep2.get(ACTIVITIES, leadId=lead["id"]).json(),
        "GET /activities (own)": rep2.get(ACTIVITIES).json(),
        "GET /activities/{id}": rep2.get(f"{ACTIVITIES}/{activity['id']}").json(),
        "GET /home/summary": rep2.get(HOME).json(),
    }
    patched = rep2.patch(
        f"{TASKS}/{task['id']}", json={"title": "바꾼 제목"}, headers=if_match(detail["version"])
    )
    assert patched.status_code == 200, patched.text
    responses["PATCH /tasks/{id}"] = patched.json()
    changed = rep2.post(
        f"{TASKS}/{task['id']}/actions/change-due",
        json={"dueDate": "2026-12-20"},
        headers=if_match(patched.json()["version"]),
    )
    assert changed.status_code == 200, changed.text
    responses["POST change-due"] = changed.json()
    done = rep2.post(
        f"{TASKS}/{task['id']}/actions/complete", headers=if_match(changed.json()["version"])
    )
    assert done.status_code == 200, done.text
    responses["POST complete"] = done.json()
    a_detail = responses["GET /activities/{id}"]
    a_patched = rep2.patch(
        f"{ACTIVITIES}/{activity['id']}",
        json={"subject": "바꾼 활동"},
        headers=if_match(a_detail["version"]),
    )
    assert a_patched.status_code == 200, a_patched.text
    responses["PATCH /activities/{id}"] = a_patched.json()

    for payload in responses.values():
        _no_secret(payload, secrets)
    for payload in (detail, done.json(), a_patched.json()):
        _restricted(payload["lead"], lead["id"], opportunity=False)
        _restricted(payload["opportunity"], opp["id"], opportunity=True)
        if "account" in payload and payload["account"] is not None:
            assert payload["account"]["name"] == account["name"]  # 고객은 가리지 않는다
    # 완료·수정해도 연결은 지워지지 않는다(관리자 조회로 확인 — COMPANY 범위는 이름이 보인다)
    seen = manager.get(f"{TASKS}/{task['id']}").json()
    _visible(seen["lead"], lead, opportunity=False)
    _visible(seen["opportunity"], opp, opportunity=True)
    seen_activity = manager.get(f"{ACTIVITIES}/{activity['id']}").json()
    _visible(seen_activity["opportunity"], opp, opportunity=True)


def test_home_target_is_restricted_without_label(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    _, lead, opp = _deals(rig, rep2)
    title = f"홈 가림 {new_id().hex[-6:]}"
    create_task(
        rep2,
        title=title,
        dueDate=None,
        dueAt=(NOW + timedelta(hours=2)).isoformat(),
        opportunityId=opp["id"],
    )
    lead_title = f"홈 Lead 가림 {new_id().hex[-6:]}"
    create_task(
        rep2,
        title=lead_title,
        dueDate=None,
        dueAt=(NOW + timedelta(hours=2)).isoformat(),
        leadId=lead["id"],
    )
    _transfer(manager, "opportunity", opp["id"], rep)
    _transfer(manager, "lead", lead["id"], rep)
    items = {i["title"]: i for i in rep2.get(HOME).json()["today"]["items"]}
    assert items[title]["target"] == {
        "type": "OPPORTUNITY",
        "id": opp["id"],
        "label": None,
        "restricted": True,
    }
    assert items[lead_title]["target"] == {
        "type": "LEAD",
        "id": lead["id"],
        "label": None,
        "restricted": True,
    }


def test_mixed_list_keeps_each_row_and_query_count_is_flat(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    tag = f"섞임 {new_id().hex[-6:]}"
    kept_account, kept_lead, kept_opp = _deals(rig, rep2)
    create_task(rep2, title=f"{tag} 보임", leadId=kept_lead["id"], opportunityId=kept_opp["id"])
    hidden: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for i in range(3):
        _, lead, opp = _deals(rig, rep2)
        create_task(rep2, title=f"{tag} 가림 {i}", leadId=lead["id"], opportunityId=opp["id"])
        _transfer(manager, "lead", lead["id"], rep)
        _transfer(manager, "opportunity", opp["id"], rep)
        hidden.append((lead, opp))

    statements: list[str] = []

    def count(*args: Any) -> None:
        statements.append(str(args[2]))

    engine = rig.env.database.engine
    event.listen(engine, "before_cursor_execute", count)
    try:
        one = rep2.get(TASKS, q=f"{tag} 보임").json()
        before = len(statements)
        everything = rep2.get(TASKS, q=tag).json()
        many = len(statements) - before
    finally:
        event.remove(engine, "before_cursor_execute", count)
    assert len(one["items"]) == 1 and len(everything["items"]) == 4
    assert many == before  # 1건과 4건의 쿼리 수가 같다

    rows = {i["title"]: i for i in everything["items"]}
    _visible(rows[f"{tag} 보임"]["lead"], kept_lead, opportunity=False)
    _visible(rows[f"{tag} 보임"]["opportunity"], kept_opp, opportunity=True)
    for i, (lead, opp) in enumerate(hidden):
        _restricted(rows[f"{tag} 가림 {i}"]["lead"], lead["id"], opportunity=False)
        _restricted(rows[f"{tag} 가림 {i}"]["opportunity"], opp["id"], opportunity=True)
        _no_secret(everything, _secrets(lead, opp))
    assert kept_account  # 고객 참조는 위에서 바뀌지 않음


def test_role_without_lead_and_opportunity_read_sees_no_names(rig: Rig) -> None:
    member, code = _custom_member(rig, "p7-noread")
    account, lead, opp = _deals(rig, member)
    task = create_task(member, leadId=lead["id"], opportunityId=opp["id"], accountId=account["id"])
    _grants(rig, code, ("lead.read", "opportunity.read"), present=False)
    try:
        detail = member.get(f"{TASKS}/{task['id']}").json()
        listing = member.get(TASKS).json()
    finally:
        _grants(rig, code, ("lead.read", "opportunity.read"), present=True)
    _restricted(detail["lead"], lead["id"], opportunity=False)
    _restricted(detail["opportunity"], opp["id"], opportunity=True)
    _no_secret([detail, listing], _secrets(lead, opp))
    assert detail["account"]["name"] == account["name"]
    again = member.get(f"{TASKS}/{task['id']}").json()  # 권한을 되돌린 다음 요청부터 다시 보인다
    _visible(again["opportunity"], opp, opportunity=True)


def test_other_company_ids_never_appear(rig: Rig) -> None:
    rep_b = rig.user("B", "rep")
    rep_a = rig.user("A", "rep2")
    _, lead_b, _ = _deals(rig, rep_b)
    res = rep_a.post(
        TASKS, json={"title": "다른 기업", "dueDate": "2026-12-10", "leadId": lead_b["id"]}
    )
    assert res.status_code == 404, res.text  # 연결 자체가 안 된다(기존 규칙)
    _no_secret(rep_a.get(TASKS).json(), [lead_b["companyName"], lead_b["id"]])


# ---------------------------------------------------------------- 멱등 재응답: 연결 가림


def test_replayed_task_response_is_masked_then_unmasked(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    _, lead, opp = _deals(rig, rep2)
    key = _key()
    body = {
        "title": "재응답",
        "dueDate": "2026-12-10",
        "leadId": lead["id"],
        "opportunityId": opp["id"],
    }
    first = rep2.post(TASKS, json=body, headers=key)
    assert first.status_code == 201, first.text
    stored = _stored(rig, rep2, key)

    _transfer(manager, "lead", lead["id"], rep)
    _transfer(manager, "opportunity", opp["id"], rep)
    masked = rep2.post(TASKS, json=body, headers=key)
    assert masked.status_code == 201
    assert _stored(rig, rep2, key) == stored  # 복사본에 적용 — 저장된 기록은 그대로, 새 행 없음
    assert masked.headers["ETag"] == first.headers["ETag"]
    assert masked.headers["Location"] == first.headers["Location"]
    _restricted(masked.json()["lead"], lead["id"], opportunity=False)
    _restricted(masked.json()["opportunity"], opp["id"], opportunity=True)
    _no_secret(masked.json(), _secrets(lead, opp))
    assert {k: v for k, v in masked.json().items() if k not in ("lead", "opportunity")} == {
        k: v for k, v in first.json().items() if k not in ("lead", "opportunity")
    }

    _transfer(manager, "lead", lead["id"], rep2)
    _transfer(manager, "opportunity", opp["id"], rep2)
    back = rep2.post(TASKS, json=body, headers=key)
    assert back.json() == first.json()  # 다시 보인다(restricted: false)
    assert (
        len(
            [
                t
                for t in rep2.get(TASKS, q="재응답").json()["items"]
                if t["id"] == first.json()["id"]
            ]
        )
        == 1
    )


def test_masked_at_store_time_is_filled_after_access_returns_and_old_bodies_are_masked(
    rig: Rig,
) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    _, lead, opp = _deals(rig, rep2)
    task = create_task(rep2, leadId=lead["id"], opportunityId=opp["id"])
    _transfer(manager, "opportunity", opp["id"], rep)
    key = _key()
    patch = {"title": "가려진 채 저장"}
    stored = rep2.patch(
        f"{TASKS}/{task['id']}", json=patch, headers={**key, **if_match(task["version"])}
    )
    assert stored.status_code == 200, stored.text
    _restricted(stored.json()["opportunity"], opp["id"], opportunity=True)

    _transfer(manager, "opportunity", opp["id"], rep2)
    filled = rep2.patch(
        f"{TASKS}/{task['id']}", json=patch, headers={**key, **if_match(task["version"])}
    )
    _visible(filled.json()["opportunity"], opp, opportunity=True)

    # restricted가 없는 옛 본문(배포 전 저장)도 같은 길로 가려진다
    with rig.env.owner_engine.begin() as conn:
        set_db_company_context(conn, rig.env.companies["A"])
        conn.execute(
            text(
                "UPDATE idempotency_record SET response_body = response_body "
                "#- '{opportunity,restricted}' #- '{lead,restricted}' "
                "WHERE user_id = :u AND idem_key = :k"
            ),
            {"u": rep2.user_id, "k": key["Idempotency-Key"]},
        )
    _transfer(manager, "opportunity", opp["id"], rep)
    old = rep2.patch(
        f"{TASKS}/{task['id']}", json=patch, headers={**key, **if_match(task["version"])}
    )
    _restricted(old.json()["opportunity"], opp["id"], opportunity=True)
    assert old.json()["lead"]["restricted"] is False


def test_replay_after_read_permission_removed_directly_and_via_role_api(rig: Rig) -> None:
    member, code = _custom_member(rig, "p7-replay")
    _, lead, opp = _deals(rig, member)
    key = _key()
    body = {
        "title": "권한 재응답",
        "dueDate": "2026-12-10",
        "leadId": lead["id"],
        "opportunityId": opp["id"],
    }
    first = member.post(TASKS, json=body, headers=key)
    assert first.status_code == 201, first.text
    _grants(rig, code, ("lead.read", "opportunity.read"), present=False)
    try:
        masked = member.post(TASKS, json=body, headers=key)
    finally:
        _grants(rig, code, ("lead.read", "opportunity.read"), present=True)
    assert masked.status_code == 201
    _restricted(masked.json()["lead"], lead["id"], opportunity=False)
    _restricted(masked.json()["opportunity"], opp["id"], opportunity=True)
    assert member.post(TASKS, json=body, headers=key).json() == first.json()

    # 행위 권한까지 빠지면(역할 편집 API로 뺀 상태) 재요청은 403이 먼저이고 이름이 없다
    _grants(rig, code, ("task.create",), present=False)
    try:
        refused = member.post(TASKS, json=body, headers=key)
    finally:
        _grants(rig, code, ("task.create",), present=True)
    assert refused.status_code == 403 and refused.json()["code"] == "FORBIDDEN"
    _no_secret(refused.json(), _secrets(lead, opp))


# ---------------------------------------------------------------- 멱등 재응답: 주 리소스 범위


def test_replay_of_a_reassigned_task_is_the_missing_record_404(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    key = _key()
    body = {"title": "재배정 재응답", "dueDate": "2026-12-10"}
    first = rep2.post(TASKS, json=body, headers=key)
    assert first.status_code == 201
    task = first.json()
    res = manager.post(
        f"{TASKS}/{task['id']}/actions/reassign",
        json={"ownerUserId": str(rep.user_id)},
        headers=if_match(task["version"]),
    )
    assert res.status_code == 200, res.text
    replay = rep2.post(TASKS, json=body, headers=key)
    missing = rep2.get(f"{TASKS}/{new_id()}")
    assert replay.status_code == missing.status_code == 404
    assert _without_trace(replay) == _without_trace(missing)
    assert replay.headers.get("ETag") is None and replay.headers.get("Location") is None


def test_replay_of_lead_opportunity_and_quotation_commands_after_transfer(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    account = create_account(rep2)

    lead_key, lead_body = _key(), {"companyName": f"재응답 리드 {new_id().hex[-6:]}"}
    lead = rep2.post(LEADS, json=lead_body, headers=lead_key)
    assert lead.status_code == 201, lead.text
    opp_key = _key()
    opp_body = {"accountId": account["id"], "name": f"재응답 기회 {new_id().hex[-6:]}"}
    opp = rep2.post(OPPS, json=opp_body, headers=opp_key)
    assert opp.status_code == 201, opp.text
    quote_key = _key()
    quote_body = {"opportunityId": opp.json()["id"], "validUntil": "2026-12-31"}
    quote = rep2.post(QUOTES, json=quote_body, headers=quote_key)
    assert quote.status_code == 201, quote.text

    _transfer(manager, "lead", lead.json()["id"], rep)
    _transfer(manager, "opportunity", opp.json()["id"], rep)  # 견적은 기회 소유자를 따른다
    calls = [
        (LEADS, lead_body, lead_key, f"{LEADS}/{new_id()}"),
        (OPPS, opp_body, opp_key, f"{OPPS}/{new_id()}"),
        (QUOTES, quote_body, quote_key, f"{QUOTES}/{new_id()}"),
    ]
    for path, body, key, missing_path in calls:
        replay = rep2.post(path, json=body, headers=key)
        missing = rep2.get(missing_path)
        assert replay.status_code == missing.status_code == 404, (path, replay.text)
        assert _without_trace(replay) == _without_trace(missing), path
        raw = replay.text + json.dumps(dict(replay.headers))
        for secret in (lead_body["companyName"], opp_body["name"], opp.json()["opportunityNumber"]):
            assert secret not in raw

    _transfer(manager, "lead", lead.json()["id"], rep2)
    _transfer(manager, "opportunity", opp.json()["id"], rep2)
    for (path, body, key, _), first in zip(calls, (lead, opp, quote), strict=True):
        again = rep2.post(path, json=body, headers=key)
        assert again.status_code == 201 and again.json() == first.json(), path
        assert again.headers["ETag"] == first.headers["ETag"]
        assert again.headers["Location"] == first.headers["Location"]


def test_company_scope_manager_gets_the_first_response_after_transfer(rig: Rig) -> None:
    manager = rig.user("A", "manager")
    rep = rig.user("A", "rep")
    account = create_account(manager)
    key = _key()
    body = {"accountId": account["id"], "name": f"관리자 재응답 {new_id().hex[-6:]}"}
    first = manager.post(OPPS, json=body, headers=key)
    assert first.status_code == 201, first.text
    quote_key = _key()
    quote_body = {"opportunityId": first.json()["id"], "validUntil": "2026-12-31"}
    quote = manager.post(QUOTES, json=quote_body, headers=quote_key)
    assert quote.status_code == 201, quote.text
    _transfer(manager, "opportunity", first.json()["id"], rep)
    assert manager.post(OPPS, json=body, headers=key).json() == first.json()
    again = manager.post(QUOTES, json=quote_body, headers=quote_key)
    assert again.status_code == 201 and again.json() == quote.json()
    assert again.json()["opportunity"]["name"] == body["name"]


def test_lead_convert_replay_hides_an_unreadable_opportunity(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    lead = advance(rep2, create_lead(rep2), "start-contact", "qualify")
    key = {"Idempotency-Key": str(new_id())}
    payload = convert_body()
    first = lead_act(rep2, lead, "convert", payload, key)
    assert first.status_code == 200, first.text
    conversion = first.json()["conversion"]
    opp_id = conversion["opportunity"]["id"]
    _transfer(manager, "opportunity", opp_id, rep)
    replay = lead_act(rep2, lead, "convert", payload, key)
    assert replay.status_code == 200
    assert replay.json()["conversion"]["opportunity"] is None
    assert replay.json()["conversion"]["account"] == conversion["account"]  # 고객 참조는 그대로
    _no_secret(replay.json(), [conversion["opportunity"]["name"]])
    _transfer(manager, "opportunity", opp_id, rep2)
    assert lead_act(rep2, lead, "convert", payload, key).json() == first.json()


def test_activity_replay_is_masked(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    _, lead, opp = _deals(rig, rep2)
    key = _key()
    body = {"activityType": "CALL", "subject": "재응답 활동", "opportunityId": opp["id"]}
    first = rep2.post(ACTIVITIES, json=body, headers=key)
    assert first.status_code == 201, first.text
    _transfer(manager, "opportunity", opp["id"], rep)
    replay = rep2.post(ACTIVITIES, json=body, headers=key)
    assert replay.status_code == 201  # 자기 활동은 계속 보인다
    _restricted(replay.json()["opportunity"], opp["id"], opportunity=True)
    _no_secret(replay.json(), _secrets(lead, opp))
    assert replay.json()["id"] == first.json()["id"]


# ---------------------------------------------------------------- 경합


def test_same_key_request_waiting_on_the_first_replays_with_current_access(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """같은 키의 뒤 요청이 앞 요청 커밋을 기다렸다가 재생(`_replay_committed`)할 때도 지금 권한으로 가린다."""
    member, code = _custom_member(rig, "p7-wait")
    _, _, opp = _deals(rig, member)
    other = _same_user(rig, member)
    key = _key()
    body = {"title": "기다린 재응답", "dueDate": "2026-12-10", "opportunityId": opp["id"]}
    computed, release = threading.Event(), threading.Event()
    original = present.task_detail

    def held(*args: Any, **kwargs: Any) -> Any:
        out = original(*args, **kwargs)
        if not computed.is_set():  # 앞 요청만: 본문을 만든 뒤 커밋 전에 멈춘다
            computed.set()
            assert release.wait(30)
        return out

    monkeypatch.setattr(present, "task_detail", held)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first_f = pool.submit(member.post, TASKS, body, key)
        assert computed.wait(30)
        second_f = pool.submit(other.post, TASKS, body, key)
        time.sleep(0.5)  # 뒤 요청이 앞 요청의 멱등 기록을 기다리는 자리까지 간다
        _grants(rig, code, ("opportunity.read",), present=False)
        try:
            release.set()
            first, second = first_f.result(60), second_f.result(60)
        finally:
            _grants(rig, code, ("opportunity.read",), present=True)
    assert first.status_code == second.status_code == 201, (first.text, second.text)
    _visible(
        first.json()["opportunity"], opp, opportunity=True
    )  # 앞 요청은 권한을 빼기 전에 만든 본문
    _restricted(second.json()["opportunity"], opp["id"], opportunity=True)
    _no_secret(second.json(), [opp["name"], opp["opportunityNumber"]])
    assert second.json()["id"] == first.json()["id"]
    assert len(_stored(rig, member, key)) == 1


def test_replay_racing_a_transfer_is_the_first_response_or_the_missing_404(rig: Rig) -> None:
    rep2 = rig.user("A", "rep2")
    rep = rig.user("A", "rep")
    manager = rig.user("A", "manager")
    missing = _without_trace(rep2.get(f"{LEADS}/{new_id()}"))
    outcomes: list[int] = []
    for _ in range(5):
        key, body = _key(), {"companyName": f"경합 재응답 {new_id().hex[-6:]}"}
        first = rep2.post(LEADS, json=body, headers=key)
        assert first.status_code == 201, first.text
        lead_id = first.json()["id"]
        version = manager.get(f"{LEADS}/{lead_id}").json()["version"]
        barrier = threading.Barrier(2)

        def replay(
            body: dict[str, Any] = body,
            key: dict[str, str] = key,
            barrier: threading.Barrier = barrier,
        ) -> Any:
            barrier.wait()
            return rep2.post(LEADS, json=body, headers=key)

        def transfer(
            lead_id: str = lead_id, version: int = version, barrier: threading.Barrier = barrier
        ) -> Any:
            barrier.wait()
            return manager.post(
                f"{LEADS}/{lead_id}/actions/transfer",
                json={"ownerUserId": str(rep.user_id)},
                headers=if_match(version),
            )

        with ThreadPoolExecutor(max_workers=2) as pool:
            replayed_f, moved_f = pool.submit(replay), pool.submit(transfer)
            replayed, moved = replayed_f.result(60), moved_f.result(60)
        assert moved.status_code == 200, moved.text
        if replayed.status_code == 201:  # 이관 커밋 전
            assert replayed.json() == first.json()
        else:  # 이관 커밋 뒤
            assert replayed.status_code == 404 and _without_trace(replayed) == missing
            assert body["companyName"] not in replayed.text
        outcomes.append(replayed.status_code)
        after = rep2.post(LEADS, json=body, headers=key)
        assert after.status_code == 404 and _without_trace(after) == missing
    assert set(outcomes) <= {201, 404}
