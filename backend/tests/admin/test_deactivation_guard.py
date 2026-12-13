"""P4 구성원 비활성화 가드(오너 결정 ①, api §3.3·§6.2 v1.0.22, rules §3.2·§4 v1.0.22). 가상 데이터.

- 가드: 열린 소유 레코드 종류별 건수(6키, 0 포함, 견적은 표시만) → 409 `OPEN_RECORDS_OWNED`, 거부는 버전 불변.
- 이관: `transferToUserId`면 같은 트랜잭션에서 모두 이관 + 비활성화, 레코드별 기존 감사 + `membership.deactivate` 건수.
- 원자성: 단계마다 실패 주입 → 소유자·감사·membership 전부 그대로.
- 잠금: 앱의 Unit of Work는 strict 잠금 검사(운영 외) — 기회 여러 건 + 견적 동기화 + 담당자 소속 고객 SHARE가 통과.
- 동시성: 독립 커넥션이 잠금을 쥐고 경합 순서를 만든다(rules §3.2: 비활성화 membership FOR UPDATE vs 배정 FOR SHARE).
"""

from __future__ import annotations

import time
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import Engine, create_engine, select, text
from sqlalchemy.engine import URL
from sqlalchemy.pool import NullPool

from chz_crm.composition import HOOK_POINTS, register_hook_implementations
from chz_crm.modules.activity.application import tasks as task_service
from chz_crm.modules.activity.infrastructure.models import Task
from chz_crm.modules.customer.application import accounts as account_service
from chz_crm.modules.customer.application import contacts as contact_service
from chz_crm.modules.customer.infrastructure.models import Account, Contact
from chz_crm.modules.iam import public as iam
from chz_crm.modules.iam.application import admin_users, auth_service
from chz_crm.modules.quotation.application.hooks import QuotationOwnerSync
from chz_crm.modules.quotation.infrastructure.models import Quotation
from chz_crm.modules.sales.application import leads as lead_service
from chz_crm.modules.sales.application import opportunities as opportunity_service
from chz_crm.modules.sales.infrastructure.lead_models import Lead
from chz_crm.modules.sales.infrastructure.opportunity_models import (
    Opportunity,
    OpportunityStageHistory,
)
from chz_crm.shared.audit import AuditLog
from chz_crm.shared.db_roles import APP_ROLE
from chz_crm.shared.hooks import HookRegistry, MissingHookError
from chz_crm.shared.tenancy import set_db_company_context
from tests.admin.conftest import USERS, call, create_user, get_user, login_as
from tests.conftest import role_url
from tests.customer.conftest import Env, User, create_account, create_contact, if_match
from tests.lead.conftest import code_id as lead_code_id
from tests.lead.conftest import create_lead
from tests.quotation.conftest import create_quotation
from tests.quotation.test_concurrency import _wait_until_blocked
from tests.sales.conftest import code_id as sales_code_id
from tests.sales.conftest import create_opportunity

TASKS = "/api/v1/tasks"
KINDS = ("leads", "accounts", "contacts", "opportunities", "quotations", "tasks")


@pytest.fixture(scope="module")
def app_engine(test_db_url: URL) -> Iterator[Engine]:
    engine = create_engine(role_url(test_db_url, APP_ROLE), poolclass=NullPool)
    yield engine
    engine.dispose()


# ---------------------------------------------------------------- 준비


def _deactivate(
    admin: User,
    user_id: Any,
    version: int,
    body: Any = None,
    *,
    key: str | None = None,
) -> Response:
    return call(
        admin, "POST", f"{USERS}/{user_id}/actions/deactivate", body, version=version, key=key
    )


def _create_task(user: User, **fields: Any) -> dict[str, Any]:
    res = user.post(
        TASKS, json={"title": f"가상 작업 {uuid4().hex[-6:]}", "dueDate": "2026-12-20", **fields}
    )
    assert res.status_code == 201, res.text
    data: dict[str, Any] = res.json()
    return data


def _ok(res: Response, status: int = 200) -> dict[str, Any]:
    assert res.status_code == status, res.text
    data: dict[str, Any] = res.json()
    return data


def seed(env: Env, owner: str) -> dict[str, list[str]]:
    """`owner` 소유의 열린 레코드(종류별) + 세지 않을 닫힌 레코드. 영업 관리자가 만든다(COMPANY 범위)."""
    manager = env.user("A", "manager")
    own = {"ownerUserId": owner}
    out: dict[str, list[str]] = {k: [] for k in (*KINDS, "closed", "accounts_closed")}

    # Lead: 열린 1, 부적격 1
    out["leads"].append(create_lead(manager, **own)["id"])
    closed = create_lead(manager, **own)
    reason = lead_code_id(env, "A", "DISQUALIFY_REASON", "NO_NEED")
    _ok(
        manager.post(
            f"/api/v1/leads/{closed['id']}/actions/disqualify",
            json={"reasonCode": reason},
            headers=if_match(closed["version"]),
        )
    )
    out["closed"].append(closed["id"])

    # 고객: 소유 활성 1(+담당자 2: 활성·비활성), 소유 보관 1(+담당자: 보관 고객 아래라 제외), 남의 고객 위 소유 담당자 1
    a1 = create_account(manager, **own)
    out["accounts"].append(a1["id"])
    out["contacts"].append(create_contact(manager, a1["id"], **own)["id"])
    inactive = create_contact(manager, a1["id"], **own)
    _ok(
        manager.post(
            f"/api/v1/contacts/{inactive['id']}/actions/deactivate",
            json={"reason": "퇴사"},
            headers=if_match(inactive["version"]),
        )
    )
    out["closed"].append(inactive["id"])
    a2 = create_account(manager, **own)
    under_archived = create_contact(manager, a2["id"], **own)
    _ok(
        manager.post(
            f"/api/v1/accounts/{a2['id']}/actions/archive", headers=if_match(a2["version"])
        )
    )
    out["accounts_closed"].append(a2["id"])
    out["closed"].append(under_archived["id"])
    others = create_account(manager)  # 소유자 = 영업 관리자
    out["contacts"].append(create_contact(manager, others["id"], **own)["id"])

    # 영업기회: 열린 2(각 견적 DRAFT 1), 실패 1
    for account_id in (a1["id"], others["id"]):
        opp = create_opportunity(manager, account_id, **own)
        out["opportunities"].append(opp["id"])
        out["quotations"].append(create_quotation(manager, opp)["id"])
    lost = create_opportunity(manager, a1["id"], **own)
    other = sales_code_id(env, manager, "LOSS_REASON", "OTHER")
    _ok(
        manager.post(
            f"/api/v1/opportunities/{lost['id']}/actions/lose",
            json={"lossReasonCode": other, "note": "가상 사유"},
            headers=if_match(lost["version"]),
        )
    )
    out["closed"].append(lost["id"])

    # Task: 열린 1, 완료 1
    out["tasks"].append(_create_task(manager, **own)["id"])
    done = _create_task(manager, **own)
    _ok(manager.post(f"{TASKS}/{done['id']}/actions/complete", headers=if_match(done["version"])))
    out["closed"].append(done["id"])
    return out


_MODELS: dict[str, Any] = {
    "leads": Lead,
    "accounts": Account,
    "contacts": Contact,
    "opportunities": Opportunity,
    "quotations": Quotation,
    "tasks": Task,
}


def owners(env: Env, ids: dict[str, list[str]]) -> dict[str, dict[str, UUID]]:
    """종류별 id → 현재 소유자(기업 A 컨텍스트)."""
    tenant = env.user("A", "manager").tenant

    def fn(s: Any) -> dict[str, dict[str, UUID]]:
        out: dict[str, dict[str, UUID]] = {}
        for kind, model in _MODELS.items():
            wanted = [UUID(i) for i in ids.get(kind, [])]
            rows = s.execute(
                select(model.id, model.owner_user_id).where(model.id.in_(wanted))
            ).all()
            out[kind] = {str(i): o for i, o in rows}
        return out

    result: dict[str, dict[str, UUID]] = env.run_as(tenant, fn)
    return result


def owner_of(env: Env, model: Any, entity_id: str) -> UUID:
    tenant = env.user("A", "manager").tenant
    value: UUID = env.run_as(
        tenant, lambda s: s.scalar(select(model.owner_user_id).where(model.id == UUID(entity_id)))
    )
    return value


def audits(env: Env, entity_ids: list[str]) -> list[tuple[str, str, dict[str, Any]]]:
    tenant = env.user("A", "manager").tenant

    def fn(s: Any) -> list[tuple[str, str, dict[str, Any]]]:
        rows = s.execute(
            select(AuditLog.action, AuditLog.entity_id, AuditLog.context, AuditLog.actor_user_id)
            .where(AuditLog.entity_id.in_([UUID(i) for i in entity_ids]))
            .order_by(AuditLog.occurred_at, AuditLog.id)
        ).all()
        return [(a, str(e), {**c, "_actor": str(actor)}) for a, e, c, actor in rows]

    result: list[tuple[str, str, dict[str, Any]]] = env.run_as(tenant, fn)
    return result


def membership_id(env: Env, user_id: str) -> str:
    tenant = env.user("A", "manager").tenant
    from chz_crm.modules.iam.infrastructure.models import CompanyMembership

    value = env.run_as(
        tenant,
        lambda s: s.scalar(
            select(CompanyMembership.id).where(
                CompanyMembership.company_id == tenant.company_id,
                CompanyMembership.user_id == UUID(user_id),
            )
        ),
    )
    return str(value)


def _open(ids: dict[str, list[str]]) -> list[str]:
    return [i for k in KINDS for i in ids[k]]


# ---------------------------------------------------------------- 가드


def test_guard_counts_open_records_per_kind_and_rejects_without_transfer(env: Env) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin, name="비활성화 대상")
    ids = seed(env, target["id"])
    res = _deactivate(admin, target["id"], target["version"])
    assert res.status_code == 409, res.text
    body = res.json()
    assert body["code"] == "OPEN_RECORDS_OWNED" and body["nextAction"] == "CHOOSE_ASSIGNEE"
    assert body["detail"] == "열린 소유 레코드가 있습니다. 이관받을 사용자를 선택해 주세요."
    assert body["openRecords"] == {
        "leads": 1,
        "accounts": 1,
        "contacts": 2,
        "opportunities": 2,
        "quotations": 2,
        "tasks": 1,
    }
    assert "transferLimit" not in body
    assert not body.get("related")
    after = get_user(admin, target["id"])
    assert after["status"] == "ACTIVE" and after["version"] == target["version"]  # 거부는 버전 불변
    # 같은 거부가 `{}` 본문에서도
    again = _deactivate(admin, target["id"], target["version"], {})
    assert again.status_code == 409 and again.json()["openRecords"]["leads"] == 1
    # 아무것도 바뀌지 않았다
    assert all(o == UUID(target["id"]) for k in KINDS for o in owners(env, ids)[k].values())


def test_guard_zero_records_keeps_old_behaviour_and_ignores_transfer_target(env: Env) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin)
    # 열린 레코드가 없으면 transferToUserId는 검사하지 않는다(없는 사용자여도 통과)
    res = _deactivate(admin, target["id"], target["version"], {"transferToUserId": str(uuid4())})
    body = _ok(res)
    assert body["status"] == "INACTIVE"
    deact = [
        a
        for a in audits(env, [membership_id(env, target["id"])])
        if a[0] == "membership.deactivate"
    ]
    ctx = deact[0][2]
    assert "transferred" not in ctx and "transferToUserId" not in ctx


def test_unknown_body_field_is_422(env: Env) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin)
    res = _deactivate(admin, target["id"], target["version"], {"transferTo": str(uuid4())})
    assert res.status_code == 422, res.text
    assert res.json()["errors"][0]["code"] == "UNKNOWN_FIELD"


# ---------------------------------------------------------------- 이관


def test_transfer_moves_all_open_records_atomically_with_audit(env: Env) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin, name="퇴사 예정")
    heir = create_user(admin, roles=("SALES_MANAGER",), name="인수자")
    ids = seed(env, target["id"])
    res = _deactivate(admin, target["id"], target["version"], {"transferToUserId": heir["id"]})
    body = _ok(res)
    assert body["status"] == "INACTIVE" and body["version"] > target["version"]

    now = owners(env, ids)
    for kind in KINDS:
        assert set(now[kind].values()) == {UUID(heir["id"])}, kind
    # 닫힌 레코드는 그대로
    assert owner_of(env, Lead, ids["closed"][0]) == UUID(target["id"])
    assert owner_of(env, Contact, ids["closed"][1]) == UUID(target["id"])
    assert owner_of(env, Account, ids["accounts_closed"][0]) == UUID(target["id"])
    assert owner_of(env, Contact, ids["closed"][2]) == UUID(target["id"])
    assert owner_of(env, Opportunity, ids["closed"][3]) == UUID(target["id"])
    assert owner_of(env, Task, ids["closed"][4]) == UUID(target["id"])

    # 레코드별 기존 감사(행위자 = 운영 관리자) + 기회 이력 TRANSFER
    log = audits(env, _open(ids))
    expected = {
        "leads": "lead.transfer",
        "accounts": "account.transfer",
        "contacts": "contact.transfer",
        "opportunities": "opportunity.transfer",
        "quotations": "quotation.owner_sync",
        "tasks": "task.reassign",
    }
    for kind, action in expected.items():
        for entity_id in ids[kind]:
            hits = [a for a in log if a[0] == action and a[1] == entity_id]
            assert len(hits) == 1, (kind, entity_id, log)
            assert hits[0][2]["_actor"] == str(admin.user_id)

    def history(s: Any) -> list[str]:
        return list(
            s.scalars(
                select(OpportunityStageHistory.transition).where(
                    OpportunityStageHistory.opportunity_id.in_(
                        [UUID(i) for i in ids["opportunities"]]
                    )
                )
            )
        )

    assert history_count(env, history) == 2

    deact = [
        a
        for a in audits(env, [membership_id(env, target["id"])])
        if a[0] == "membership.deactivate"
    ]
    assert len(deact) == 1
    ctx = deact[0][2]
    assert ctx["transferToUserId"] == heir["id"]
    assert ctx["transferred"] == {
        "leads": 1,
        "accounts": 1,
        "contacts": 2,
        "opportunities": 2,
        "quotations": 0,
        "tasks": 1,
    }
    # 이관된 레코드는 새 소유자에게 보인다(인수자 로그인 — 영업 관리자라 범위 무관, 단건 조회 성공)
    heir_user = login_as(env, admin, heir)
    assert heir_user.get(f"/api/v1/leads/{ids['leads'][0]}").status_code == 200


def history_count(env: Env, fn: Any) -> int:
    rows: list[str] = env.run_as(env.user("A", "manager").tenant, fn)
    return sum(1 for r in rows if r == "TRANSFER")


def test_audit_log_view_lists_bulk_transfer(env: Env) -> None:
    """감사 조회(가림 적용)가 일괄 이관 뒤 `membership.deactivate`와 레코드 이관 행위를 정상으로 돌려준다."""
    admin = env.user("A", "admin")
    target = create_user(admin)
    heir = create_user(admin)
    lead = create_lead(env.user("A", "manager"), ownerUserId=target["id"])
    _ok(_deactivate(admin, target["id"], target["version"], {"transferToUserId": heir["id"]}))
    res = admin.get(
        "/api/v1/audit-logs",
        entityId=membership_id(env, target["id"]),
        action="membership.deactivate",
    )
    items = _ok(res)["items"]
    assert len(items) == 1 and items[0]["actor"]["id"] == str(admin.user_id)
    moved = _ok(admin.get("/api/v1/audit-logs", entityId=lead["id"], action="lead.transfer"))
    assert len(moved["items"]) == 1


# ---------------------------------------------------------------- 원자성(실패 주입)

_FAULTS: dict[str, tuple[Any, str]] = {
    "LEAD": (lead_service, "transfer"),
    "ACCOUNT": (account_service, "transfer_account"),
    "OPPORTUNITY": (opportunity_service, "_record_transfer"),
    "QUOTATION_SYNC": (QuotationOwnerSync, "owners_changed"),
    "LEAF_CONTACT": (contact_service, "transfer_contact"),
    "LEAF_TASK": (task_service, "reassign"),
    "DEACTIVATE": (auth_service, "deactivate_membership"),
}


@pytest.mark.parametrize("stage", list(_FAULTS))
def test_failure_in_any_stage_rolls_back_everything(
    env: Env, monkeypatch: pytest.MonkeyPatch, stage: str
) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin)
    heir = create_user(admin)
    ids = seed(env, target["id"])
    before_owners = owners(env, ids)
    before_audit = audits(env, [*_open(ids), membership_id(env, target["id"])])
    holder, name = _FAULTS[stage]

    def boom(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError(f"실패 주입: {stage}")

    monkeypatch.setattr(holder, name, boom)
    res = _deactivate(admin, target["id"], target["version"], {"transferToUserId": heir["id"]})
    monkeypatch.undo()
    assert res.status_code == 500, res.text
    assert owners(env, ids) == before_owners
    assert audits(env, [*_open(ids), membership_id(env, target["id"])]) == before_audit
    after = get_user(admin, target["id"])
    assert after["status"] == "ACTIVE" and after["version"] == target["version"]


# ---------------------------------------------------------------- 이관 대상 검증·검사 순서


def test_transfer_target_validation(env: Env) -> None:
    admin = env.user("A", "admin")
    manager = env.user("A", "manager")
    target = create_user(admin)
    create_lead(manager, ownerUserId=target["id"])
    gone = create_user(admin)
    _ok(_deactivate(admin, gone["id"], gone["version"]))
    for bad in (str(uuid4()), str(env.user("B", "rep").user_id), gone["id"]):
        res = _deactivate(admin, target["id"], target["version"], {"transferToUserId": bad})
        assert res.status_code == 409, res.text
        assert res.json()["code"] == "INACTIVE_ASSIGNEE"
        assert res.json()["nextAction"] == "CHOOSE_ASSIGNEE"
    # 영업 역할 없음(운영 관리자·연동 운영자) → 422
    for role in ("ADMIN", "INTEGRATION_OPERATOR"):
        no_sales = create_user(admin, roles=(role,))
        res = _deactivate(
            admin, target["id"], target["version"], {"transferToUserId": no_sales["id"]}
        )
        assert res.status_code == 422, res.text
        errors = res.json()["errors"]
        assert [(e["field"], e["code"]) for e in errors] == [("transferToUserId", "INVALID_VALUE")]
    # 자기 자신(영업 역할 있음) → 422 하나
    res = _deactivate(admin, target["id"], target["version"], {"transferToUserId": target["id"]})
    assert res.status_code == 422
    assert [e["message"] for e in res.json()["errors"]] == [
        "비활성화할 사용자에게는 이관할 수 없습니다."
    ]
    # 자기 자신이고 영업 역할도 없음 → 두 오류를 한 번에
    plain = create_user(admin, roles=("ADMIN",))
    create_lead(manager, ownerUserId=plain["id"])
    res = _deactivate(admin, plain["id"], plain["version"], {"transferToUserId": plain["id"]})
    assert res.status_code == 422, res.text
    assert len(res.json()["errors"]) == 2
    assert get_user(admin, target["id"])["status"] == "ACTIVE"


def test_check_order_inactive_self_last_admin_before_open_records(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = env.user("A", "admin")
    manager = env.user("A", "manager")
    # 이미 비활성: 훅 없이(서비스 직접) 비활성화해 열린 레코드를 남긴 뒤 → 409 INVALID_STATE_TRANSITION
    ghost = create_user(admin)
    create_lead(manager, ownerUserId=ghost["id"])

    def raw_deactivate(s: Any) -> None:
        row = admin_users.lock_row(s, company_id=admin.company_id, user_id=UUID(ghost["id"]))
        admin_users.deactivate(s, row, actor_user_id=admin.user_id, now=row.membership.created_at)

    env.run_as(admin.tenant, raw_deactivate)
    version = get_user(admin, ghost["id"])["version"]
    res = _deactivate(admin, ghost["id"], version)
    assert res.json()["code"] == "INVALID_STATE_TRANSITION", res.text

    # 자기 자신 → 409 SELF_CHANGE_FORBIDDEN (열린 레코드가 있어도)
    lone = create_user(admin, roles=("ADMIN", "SALES_REP"))
    create_lead(manager, ownerUserId=lone["id"])
    lone_user = login_as(env, admin, lone)
    res = _deactivate(lone_user, lone["id"], lone["version"])
    assert res.json()["code"] == "SELF_CHANGE_FORBIDDEN", res.text

    # 마지막 관리자: 서비스 수준(다른 관리자 행위자)으로 확인 — 별도 기업의 유일한 관리자
    from tests.admin.conftest import new_company_admins

    (only,) = new_company_admins(env, 1, "p4last")
    hooks = env.app.state.hooks
    # 그 사용자에게 열린 레코드가 있다고 가정(건수 결과 주입) — 검사 순서만 본다
    fake = dict.fromkeys(iam.OwnedRecordKind, 0) | {iam.OwnedRecordKind.LEADS: 1}
    monkeypatch.setattr(admin_users, "count_open_records", lambda *a, **k: fake)

    def check(s: Any) -> str:
        row = admin_users.lock_row(s, company_id=only.company_id, user_id=only.user_id)
        try:
            admin_users.deactivate(
                s, row, actor_user_id=uuid4(), now=row.membership.created_at, hooks=hooks
            )
        except Exception as exc:
            return getattr(exc, "code", repr(exc))
        return "NO_ERROR"

    assert env.run_as(only.tenant, check) == "LAST_ADMIN_REQUIRED"
    # 주입한 건수는 실제로 쓰인다: 마지막 관리자가 아니면(관리자 2명) OPEN_RECORDS_OWNED
    pair = new_company_admins(env, 2, "p4pair")
    actor = pair[1].user_id

    def check_pair(s: Any) -> str:
        row = admin_users.lock_row(s, company_id=pair[0].company_id, user_id=pair[0].user_id)
        try:
            admin_users.deactivate(s, row, actor_user_id=actor, now=row.membership.created_at)
        except Exception as exc:
            return getattr(exc, "code", repr(exc))
        return "NO_ERROR"

    assert env.run_as(pair[0].tenant, check_pair) == "OPEN_RECORDS_OWNED"


def test_transfer_limit_exceeded_rejects_with_limit(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = env.user("A", "admin")
    manager = env.user("A", "manager")
    target = create_user(admin)
    heir = create_user(admin)
    assert iam.TRANSFER_LIMIT == admin_users.TRANSFER_LIMIT == 500  # PM 결정(2026-12-13)
    for _ in range(3):
        create_lead(manager, ownerUserId=target["id"])
    monkeypatch.setattr(admin_users, "TRANSFER_LIMIT", 2)
    for body in (None, {"transferToUserId": heir["id"]}):
        res = _deactivate(admin, target["id"], target["version"], body)
        assert res.status_code == 409, res.text
        data = res.json()
        assert data["code"] == "OPEN_RECORDS_OWNED" and data["transferLimit"] == 2
        assert data["openRecords"]["leads"] == 3
        assert data["detail"] == (
            "열린 소유 레코드가 한 번에 이관할 수 있는 2건을 넘습니다. 단건 이관으로 먼저 줄여 주세요."
        )
    assert get_user(admin, target["id"])["status"] == "ACTIVE"


# ---------------------------------------------------------------- If-Match·멱등


def test_if_match_and_idempotent_retry(env: Env) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin)
    heir = create_user(admin)
    create_lead(env.user("A", "manager"), ownerUserId=target["id"])
    path = f"{USERS}/{target['id']}/actions/deactivate"
    body = {"transferToUserId": heir["id"]}
    assert call(admin, "POST", path, body).status_code == 428
    stale = call(admin, "POST", path, body, version=target["version"] + 5)
    assert stale.status_code == 412 and stale.json()["code"] == "VERSION_CONFLICT"
    rejected = _deactivate(admin, target["id"], target["version"])  # 409, 버전 불변
    assert rejected.status_code == 409
    key = f"p4-{uuid4().hex}"
    first = _deactivate(admin, target["id"], target["version"], body, key=key)
    second = _deactivate(admin, target["id"], target["version"], body, key=key)
    assert first.status_code == 200 and second.status_code == 200, second.text
    assert first.json() == second.json()  # 재생: 같은 결과, 한 번만 실행
    deact = [
        a
        for a in audits(env, [membership_id(env, target["id"])])
        if a[0] == "membership.deactivate"
    ]
    assert len(deact) == 1
    reused = _deactivate(
        admin, target["id"], target["version"], {"transferToUserId": None}, key=key
    )
    assert reused.status_code == 422 and reused.json()["code"] == "IDEMPOTENCY_KEY_REUSED"


# ---------------------------------------------------------------- 격리·권한


def test_other_company_records_are_not_counted_or_moved(env: Env) -> None:
    admin_a = env.user("A", "admin")
    target = create_user(admin_a)
    heir = create_user(admin_a)
    # B사 레코드(B사 사용자 소유)는 A사 사용자의 건수·이관에 섞이지 않는다
    b_lead = create_lead(env.user("B", "manager"), ownerUserId=str(env.user("B", "rep").user_id))
    a_lead = create_lead(env.user("A", "manager"), ownerUserId=target["id"])
    rejected = _deactivate(admin_a, target["id"], target["version"])
    assert rejected.json()["openRecords"]["leads"] == 1
    _ok(_deactivate(admin_a, target["id"], target["version"], {"transferToUserId": heir["id"]}))
    assert owner_of(env, Lead, a_lead["id"]) == UUID(heir["id"])
    b_owner = env.run_as(
        env.user("B", "manager").tenant,
        lambda s: s.scalar(select(Lead.owner_user_id).where(Lead.id == UUID(b_lead["id"]))),
    )
    assert b_owner == env.user("B", "rep").user_id
    # 다른 기업 관리자는 404(기존 격리)
    other = _deactivate(
        env.user("B", "admin"), heir["id"], heir["version"], {"transferToUserId": heir["id"]}
    )
    assert other.status_code == 404


def test_non_admin_roles_cannot_bulk_transfer(env: Env) -> None:
    admin = env.user("A", "admin")
    target = create_user(admin)
    heir = create_user(admin)
    create_lead(env.user("A", "manager"), ownerUserId=target["id"])
    for key in ("manager", "rep", "integration"):
        res = _deactivate(
            env.user("A", key), target["id"], target["version"], {"transferToUserId": heir["id"]}
        )
        assert res.status_code == 403, (key, res.text)


# ---------------------------------------------------------------- 훅 등록


def test_missing_owned_record_hook_provider_fails_startup() -> None:
    from chz_crm.composition import assemble

    assemble()  # API·Worker 공통 진입점 — 지금 구성은 통과
    registry = HookRegistry(HOOK_POINTS)
    register_hook_implementations(registry)
    registry.validate()
    for point in (iam.OWNED_RECORD_COUNTER, iam.OWNED_RECORD_TRANSFER):
        partial = HookRegistry(HOOK_POINTS)
        for other in HOOK_POINTS:
            if other is point:
                continue
            for provider, impl in zip(
                registry.providers(other), registry.implementations(other), strict=True
            ):
                partial.register(other, impl, provider=provider)
        # 필수 구현 모듈 하나(activity)만 빠져도 시작 실패
        for provider, impl in zip(
            registry.providers(point), registry.implementations(point), strict=True
        ):
            if provider != "activity":
                partial.register(point, impl, provider=provider)
        with pytest.raises(MissingHookError) as caught:
            partial.validate()
        assert caught.value.missing_providers[point.name] == ("activity",)


def test_without_hooks_service_counts_zero(env: Env) -> None:
    """훅 레지스트리 없이(서비스 직접 호출) 건수는 0 — 가드 없이 지금 동작 그대로."""
    admin = env.user("A", "admin")
    target = create_user(admin)
    create_lead(env.user("A", "manager"), ownerUserId=target["id"])

    def fn(s: Any) -> dict[Any, int]:
        return admin_users.count_open_records(
            s, None, company_id=admin.company_id, user_id=UUID(target["id"])
        )

    assert set(env.run_as(admin.tenant, fn).values()) == {0}

    def with_hooks(s: Any) -> dict[Any, int]:
        return admin_users.count_open_records(
            s, env.app.state.hooks, company_id=admin.company_id, user_id=UUID(target["id"])
        )

    assert env.run_as(admin.tenant, with_hooks)[iam.OwnedRecordKind.LEADS] == 1


# ---------------------------------------------------------------- 단건 이관 회귀


def test_single_opportunity_transfer_still_syncs_quotation(env: Env) -> None:
    manager = env.user("A", "manager")
    rep, rep2 = env.user("A", "rep"), env.user("A", "rep2")
    account = create_account(manager)
    opp = create_opportunity(manager, account["id"], ownerUserId=str(rep.user_id))
    quote = create_quotation(manager, opp)
    res = manager.post(
        f"/api/v1/opportunities/{opp['id']}/actions/transfer",
        json={"ownerUserId": str(rep2.user_id)},
        headers=if_match(opp["version"]),
    )
    _ok(res)
    assert owner_of(env, Quotation, quote["id"]) == rep2.user_id
    acts = [a[0] for a in audits(env, [opp["id"], quote["id"]])]
    assert acts.count("opportunity.transfer") == 1 and acts.count("quotation.owner_sync") == 1


# ---------------------------------------------------------------- 동시성 (독립 커넥션)


def _hold(app_engine: Engine, company_id: UUID, sql: str, params: dict[str, Any]) -> Any:
    conn = app_engine.connect()
    trans = conn.begin()
    set_db_company_context(conn, company_id)
    conn.execute(text(sql), params)
    return conn, trans


def test_assignment_first_then_deactivation_sees_it(
    env: Env, app_engine: Engine, admin_engine: Engine
) -> None:
    """배정(membership FOR SHARE)이 먼저 → 비활성화는 기다렸다가 그 배정을 센다(열린 레코드가 남지 않는다)."""
    admin = env.user("A", "admin")
    manager = env.relogin(env.user("A", "manager"))
    target = create_user(admin)
    lead = create_lead(env.user("A", "manager"))  # 영업 관리자 소유
    conn, trans = _hold(
        app_engine,
        admin.company_id,
        "SELECT id FROM lead WHERE id = :id FOR UPDATE",
        {"id": lead["id"]},
    )
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            # 이관: 새 소유자(target) membership FOR SHARE 를 잡은 뒤 lead 에서 기다린다
            transfer = pool.submit(
                manager.post,
                f"/api/v1/leads/{lead['id']}/actions/transfer",
                {"ownerUserId": target["id"]},
                if_match(lead["version"]),
            )
            _wait_until_blocked(admin_engine, manager, "FROM lead")
            deact = pool.submit(_deactivate, admin, target["id"], target["version"])
            _wait_until_blocked(admin_engine, admin, "FROM company_membership")
            trans.commit()
            t_res, d_res = transfer.result(timeout=30), deact.result(timeout=30)
    finally:
        conn.close()
    assert t_res.status_code == 200, t_res.text
    assert d_res.status_code == 409 and d_res.json()["openRecords"]["leads"] == 1, d_res.text
    assert get_user(admin, target["id"])["status"] == "ACTIVE"


def test_deactivation_first_then_assignment_is_rejected(
    env: Env, app_engine: Engine, admin_engine: Engine
) -> None:
    """비활성화(membership FOR UPDATE)가 먼저 → 그 사이의 배정은 커밋 뒤 409 INACTIVE_ASSIGNEE."""
    admin = env.user("A", "admin")
    manager = env.relogin(env.user("A", "manager"))
    target = create_user(admin)
    heir = create_user(admin)
    own = create_lead(env.user("A", "manager"), ownerUserId=target["id"])
    conn, trans = _hold(
        app_engine,
        admin.company_id,
        "SELECT id FROM lead WHERE id = :id FOR UPDATE",
        {"id": own["id"]},
    )
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            # 비활성화: membership FOR UPDATE → 건수 → LEAD 단계에서 lead 를 기다린다
            deact = pool.submit(
                _deactivate,
                admin,
                target["id"],
                target["version"],
                {"transferToUserId": heir["id"]},
            )
            _wait_until_blocked(admin_engine, admin, "FROM lead")
            task_body = {"title": "경합 작업", "dueDate": "2026-12-20", "ownerUserId": target["id"]}
            assign = pool.submit(manager.post, TASKS, task_body)
            _wait_until_blocked(admin_engine, manager, "FROM company_membership")
            trans.commit()
            d_res, a_res = deact.result(timeout=30), assign.result(timeout=30)
    finally:
        conn.close()
    assert d_res.status_code == 200, d_res.text
    assert a_res.status_code == 409 and a_res.json()["code"] == "INACTIVE_ASSIGNEE", a_res.text
    assert owner_of(env, Lead, own["id"]) == UUID(heir["id"])
    rejected = _deactivate(admin, target["id"], get_user(admin, target["id"])["version"])
    assert rejected.json()["code"] == "INVALID_STATE_TRANSITION"


def test_transferee_deactivated_concurrently_does_not_strand_records(
    env: Env, app_engine: Engine, admin_engine: Engine
) -> None:
    """T1 → T2 이관 중에 T2 비활성화가 들어오면 직렬화된다: T2 비활성화는 이관받은 레코드를 보고 거부된다."""
    admin = env.user("A", "admin")
    admin2 = env.relogin(admin)
    t1 = create_user(admin)
    t2 = create_user(admin)
    own = create_lead(env.user("A", "manager"), ownerUserId=t1["id"])
    conn, trans = _hold(
        app_engine,
        admin.company_id,
        "SELECT id FROM lead WHERE id = :id FOR UPDATE",
        {"id": own["id"]},
    )
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            first = pool.submit(
                _deactivate, admin, t1["id"], t1["version"], {"transferToUserId": t2["id"]}
            )
            _wait_until_blocked(admin_engine, admin, "FROM lead")
            second = pool.submit(_deactivate, admin2, t2["id"], t2["version"])
            _wait_until_blocked(admin_engine, admin2, "FROM company_membership")
            trans.commit()
            r1, r2 = first.result(timeout=30), second.result(timeout=30)
    finally:
        conn.close()
    assert r1.status_code == 200, r1.text
    assert r2.status_code == 409 and r2.json()["code"] == "OPEN_RECORDS_OWNED", r2.text
    assert get_user(admin, t2["id"])["status"] == "ACTIVE"
    assert owner_of(env, Lead, own["id"]) == UUID(t2["id"])


# ---------------------------------------------------------------- 1,000건 이관 시간(측정 기록)


def _clone(
    conn: Any, model: Any, template_id: str, n: int, unique: dict[str, str] | None = None
) -> None:
    cols = [c.name for c in model.__table__.columns]
    exprs = []
    for c in cols:
        if c == "id":
            exprs.append("gen_random_uuid()")
        elif unique and c in unique:
            exprs.append(unique[c])
        else:
            exprs.append(c)
    table = model.__table__.name
    conn.execute(
        text(
            f"INSERT INTO {table} ({', '.join(cols)}) "
            f"SELECT {', '.join(exprs)} FROM {table}, generate_series(1, :n) AS g WHERE id = :tpl"
        ),
        {"n": n, "tpl": template_id},
    )


def test_bulk_transfer_of_1000_records_timing(
    env: Env, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """측정 기록용: 운영 상한(500)을 넘는 1,000건을 상한을 잠시 올려 잰다."""
    monkeypatch.setattr(admin_users, "TRANSFER_LIMIT", 1000)
    admin = env.user("A", "admin")
    manager = env.user("A", "manager")
    target = create_user(admin)
    heir = create_user(admin)
    lead = create_lead(manager, ownerUserId=target["id"])
    task = _create_task(manager, ownerUserId=target["id"])
    account = create_account(manager)
    opp = create_opportunity(manager, account["id"], ownerUserId=target["id"])
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, admin.company_id)
        _clone(conn, Lead, lead["id"], 399)
        _clone(conn, Task, task["id"], 399)
        _clone(
            conn,
            Opportunity,
            opp["id"],
            199,
            {"opportunity_number": "opportunity_number || '-' || g"},
        )
    rejected = _deactivate(admin, target["id"], target["version"])
    counts = rejected.json()["openRecords"]
    assert (counts["leads"], counts["tasks"], counts["opportunities"]) == (400, 400, 200)
    started = time.perf_counter()
    res = _deactivate(admin, target["id"], target["version"], {"transferToUserId": heir["id"]})
    elapsed = time.perf_counter() - started
    assert res.status_code == 200, res.text
    with capsys.disabled():
        print(f"\n[P4 timing] 1,000건 일괄 이관(lead 400·task 400·opportunity 200): {elapsed:.2f}s")
    assert elapsed < 60
