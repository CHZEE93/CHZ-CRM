"""P7-BE-1 M2: ERP 매핑 첫 등록 경합 — 마스터 단위 경로(`PUT /integration/mappings/{종류}/{id}`)와 요청 단위 정정
경로(`PUT /integration/requests/{id}/mappings`)가 같은 대상의 첫 등록을 동시에 할 때. 실제 두 트랜잭션(독립 커넥션).

한쪽은 실제 application 서비스를 독립 트랜잭션에서 실행하고 커밋하지 않은 채 잡아 두고(`holding`), 다른 쪽은 실제
API로 보낸다. 다른 쪽이 잠금 대기에 들어간 것을 pg_stat_activity로 본 뒤 잡은 쪽을 커밋한다. 잡는 쪽의 수정자는 두 번째
연동 운영자(가상)라 행의 `updated_by`로 이긴 쪽을 가린다.

기대: 두 경로 모두 대상(기업, 종류, id) 잠금(행이 있으면 `external_ref FOR UPDATE`, 없으면 같은 키의 어드바이저리
잠금)을 잡은 뒤 다시 읽어 판정한다. 진 쪽은 412 `VERSION_CONFLICT`(마스터 = `If-Match`가 다름, 요청 단위 = 기다리는
동안 매핑이 바뀜)이고 행은 하나, `version`·수정자는 이긴 쪽 값이다. 서로 다른 대상끼리는 기다리지 않는다.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import Engine, select, text

from chz_crm.modules.integration.application import mappings, master_mappings, requests
from chz_crm.modules.integration.application.dto import IntegrationMappingsIn, MappingUpdateIn
from chz_crm.modules.integration.infrastructure.models import ExternalRef, IntegrationRequest
from chz_crm.shared.tenancy import TenantContext
from tests.admin.conftest import create_user
from tests.conftest import T0
from tests.customer.conftest import User, create_account, if_match
from tests.integration.conftest import ERP_UOM, Rig, erp_customer_id, erp_item_id
from tests.quotation.conftest import create_opportunity, create_product, create_quotation, line, put
from tests.rbac.conftest import login_client
from tests.sales.pipeline_support import holding

MAPPINGS = "/api/v1/integration/mappings"
REQUESTS = "/api/v1/integration/requests"
#: 첫 등록 대기(어드바이저리) / 고치기 전 대기 문장(행 삽입 충돌)
WAIT_ADVISORY = "%pg_advisory_xact_lock%"
WAIT_INSERT = "%INSERT INTO external_ref%"


@pytest.fixture(scope="module")
def holder_id(rig: Rig) -> UUID:
    """잡는 쪽 수정자: 같은 기업의 두 번째 연동 운영자(가상)."""
    created = create_user(
        rig.env.user("A", "admin"), ("INTEGRATION_OPERATOR",), "가상 연동 운영자 2"
    )
    return UUID(created["id"])


def _tenant(rig: Rig, user_id: UUID) -> TenantContext:
    return TenantContext(company_id=rig.operator().company_id, user_id=user_id)


def _wait_lock(engine: Engine, timeout: float = 15) -> str:
    """다른 세션이 매핑 잠금(어드바이저리 또는 행 삽입 충돌)에서 기다릴 때까지 보고 그 문장을 돌려준다(관찰 전용)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with engine.connect() as conn:
            row = conn.execute(
                text(
                    "SELECT query FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
                    "AND (query ILIKE :a OR query ILIKE :b) LIMIT 1"
                ),
                {"a": WAIT_ADVISORY, "b": WAIT_INSERT},
            ).first()
        if row is not None:
            return str(row[0])
        time.sleep(0.05)
    raise AssertionError("매핑 잠금 대기 상태가 되지 않았다")


def _race(
    rig: Rig,
    engine: Engine,
    holder: UUID,
    hold: Callable[[Any], Any],
    request: Callable[[], Any],
) -> tuple[Any, str]:
    """`hold`(실제 서비스)를 잡아 둔 채 `request`(실제 API)가 매핑 잠금에서 기다린 것을 본 뒤 커밋한다."""
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(rig.env, _tenant(rig, holder), hold):
            future = pool.submit(request)
            waited = _wait_lock(engine)
            assert not future.done()
        return future.result(timeout=30), waited


# ---------------------------------------------------------------- 준비


def _requests_on_shared_masters(rig: Rig, n: int) -> tuple[list[UUID], str, str]:
    """같은 고객·같은 품목으로 수락된 수주 요청 `n`개(서로 다른 기회) → (요청 id들, 고객 id, 품목 id)."""
    rep = rig.env.user("A", "rep")
    account = create_account(rep)
    product = create_product(rig.env, "A")
    ids = []
    for _ in range(n):
        quote = create_quotation(rep, create_opportunity(rep, account["id"]), lines=[line(product)])
        ids.append(rig.accepted(quote=quote))
    return ids, account["id"], product["id"]


def _mapping_row(rig: Rig, entity_type: str, entity_id: str) -> list[ExternalRef]:
    rows: list[ExternalRef] = rig.env.run_as(
        rig.tenant(),
        lambda s: list(
            s.scalars(
                select(ExternalRef).where(
                    ExternalRef.entity_type == entity_type,
                    ExternalRef.entity_id == UUID(entity_id),
                )
            )
        ),
    )
    return rows


def _master_put(rig: Rig, entity_type: str, entity_id: str, erp_id: str, version: int) -> Any:
    body: dict[str, Any] = {"erpId": erp_id}
    if entity_type == "PRODUCT":
        body["erpUom"] = ERP_UOM
    return put(
        rig.operator(),
        f"{MAPPINGS}/{entity_type}/{entity_id}",
        json=body,
        headers=if_match(version),
    )


def _request_put(rig: Rig, request_id: UUID, erp_customer: str) -> Any:
    version = rig.detail(request_id)["version"]
    return put(
        rig.operator(),
        f"{REQUESTS}/{request_id}/mappings",
        json={"customer": {"erpCustomerId": erp_customer}},
        headers=if_match(version),
    )


# ---------------------------------------------------------------- 잡는 쪽(실제 application 서비스)


def _hold_master(
    entity_type: str, entity_id: str, erp_id: str, actor: UUID
) -> Callable[[Any], Any]:
    def fn(s: Any) -> Any:
        item = master_mappings.load_for_update(s, entity_type, UUID(entity_id))
        assert item.version == 0
        body = {"erpId": erp_id, **({"erpUom": ERP_UOM} if entity_type == "PRODUCT" else {})}
        return master_mappings.update_mapping(
            s,
            entity_type,
            UUID(entity_id),
            MappingUpdateIn.model_validate(body),
            now=T0,
            actor=actor,
        )

    return fn


def _hold_request(request_id: UUID, erp_customer: str, actor: UUID) -> Callable[[Any], Any]:
    def fn(s: Any) -> Any:
        request = s.get(IntegrationRequest, request_id, with_for_update=True)
        body = IntegrationMappingsIn.model_validate({"customer": {"erpCustomerId": erp_customer}})
        return requests.update_mappings(s, request, body, now=T0, actor=actor)

    return fn


def _assert_one_row(
    rig: Rig, entity_type: str, entity_id: str, erp_id: str, version: int, by: UUID
) -> None:
    rows = _mapping_row(rig, entity_type, entity_id)
    assert [(r.external_id, r.version, r.updated_by) for r in rows] == [(erp_id, version, by)]


# ---------------------------------------------------------------- 두 경로 동시 (양쪽 순서)


def test_master_first_registration_waits_for_request_correction(
    rig: Rig, admin_engine: Engine, holder_id: UUID
) -> None:
    """요청 단위 정정이 첫 등록을 잡고 있는 동안 마스터 첫 등록(If-Match 0)은 기다렸다가 412(덮어쓰지 않음)."""
    [request_id], customer_id, _ = _requests_on_shared_masters(rig, 1)
    held, sent = erp_customer_id(), erp_customer_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_request(request_id, held, holder_id),
        lambda: _master_put(rig, "CUSTOMER", customer_id, sent, 0),
    )
    assert res.status_code == 412, res.text
    assert res.json()["code"] == "VERSION_CONFLICT" and res.json()["currentVersion"] == 1
    _assert_one_row(rig, "CUSTOMER", customer_id, held, 1, holder_id)
    assert "pg_advisory_xact_lock" in waited  # 같은 잠금에서 기다렸다


def test_request_correction_waits_for_master_first_registration(
    rig: Rig, admin_engine: Engine, holder_id: UUID
) -> None:
    """마스터 첫 등록이 잡고 있는 동안 요청 단위 정정은 기다렸다가 412(기다리는 동안 매핑이 바뀜, 덮어쓰지 않음)."""
    [request_id], customer_id, _ = _requests_on_shared_masters(rig, 1)
    before = rig.detail(request_id)["version"]
    held, sent = erp_customer_id(), erp_customer_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_master("CUSTOMER", customer_id, held, holder_id),
        lambda: _request_put(rig, request_id, sent),
    )
    assert res.status_code == 412, res.text
    assert res.json()["code"] == "VERSION_CONFLICT"
    _assert_one_row(rig, "CUSTOMER", customer_id, held, 1, holder_id)
    assert rig.detail(request_id)["version"] == before  # 진 쪽은 아무것도 바꾸지 않았다
    assert "pg_advisory_xact_lock" in waited


# ---------------------------------------------------------------- 같은 경로 둘 동시


def test_two_master_first_registrations(rig: Rig, admin_engine: Engine, holder_id: UUID) -> None:
    _, _, product_id = _requests_on_shared_masters(rig, 1)
    held, sent = erp_item_id(), erp_item_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_master("PRODUCT", product_id, held, holder_id),
        lambda: _master_put(rig, "PRODUCT", product_id, sent, 0),
    )
    assert res.status_code == 412, res.text
    assert res.json()["currentVersion"] == 1
    _assert_one_row(rig, "PRODUCT", product_id, held, 1, holder_id)
    assert "pg_advisory_xact_lock" in waited


def test_two_request_corrections_on_the_same_customer(
    rig: Rig, admin_engine: Engine, holder_id: UUID
) -> None:
    """서로 다른 요청이 같은 고객의 첫 등록을 동시에: 요청 행 잠금은 겹치지 않고 매핑 잠금에서 만난다."""
    [first, second], customer_id, _ = _requests_on_shared_masters(rig, 2)
    held, sent = erp_customer_id(), erp_customer_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_request(first, held, holder_id),
        lambda: _request_put(rig, second, sent),
    )
    assert res.status_code == 412, res.text
    _assert_one_row(rig, "CUSTOMER", customer_id, held, 1, holder_id)
    assert "pg_advisory_xact_lock" in waited


# ---------------------------------------------------------------- 서로 다른 대상은 기다리지 않는다


def test_different_targets_do_not_wait(rig: Rig, holder_id: UUID) -> None:
    [request_a], customer_a, _ = _requests_on_shared_masters(rig, 1)
    [request_b], customer_b, product_b = _requests_on_shared_masters(rig, 1)
    erp_a = erp_customer_id()
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(
            rig.env, _tenant(rig, holder_id), _hold_master("CUSTOMER", customer_a, erp_a, holder_id)
        ):
            # 다른 고객의 마스터 첫 등록, 다른 요청(다른 고객)의 정정, 다른 품목 — 잡은 쪽이 커밋하기 전에 끝난다
            calls: list[Callable[[], Any]] = [
                lambda: _master_put(rig, "CUSTOMER", customer_b, erp_customer_id(), 0),
                lambda: _master_put(rig, "PRODUCT", product_b, erp_item_id(), 0),
            ]
            for call in calls:
                res = pool.submit(call).result(timeout=10)
                assert res.status_code == 200, res.text
        assert _mapping_row(rig, "CUSTOMER", customer_a)[0].external_id == erp_a
    # 요청 단위 정정도 다른 대상의 잠금을 기다리지 않는다
    erp_b = erp_customer_id()
    with ThreadPoolExecutor(max_workers=1) as pool:
        with holding(
            rig.env, _tenant(rig, holder_id), _hold_request(request_a, erp_customer_id(), holder_id)
        ):
            res = pool.submit(
                lambda: _master_put(rig, "PRODUCT", _new_product(rig), erp_item_id(), 0)
            ).result(timeout=10)
            assert res.status_code == 200, res.text
            res = pool.submit(lambda: _request_put(rig, request_b, erp_b)).result(timeout=10)
            assert res.status_code == 200, res.text


def _new_product(rig: Rig) -> str:
    product_id: str = create_product(rig.env, "A")["id"]
    return product_id


# ---------------------------------------------------------------- 서로 다른 대상이 같은 ERP ID로 동시에 첫 등록


def _duplicate(res: Any, field: str, noun: str) -> None:
    """먼저 커밋된 쪽이 이기고 진 쪽은 기존 중복 응답과 같은 422(같은 코드·field·문구, 500 아님)."""
    assert res.status_code == 422, res.text
    assert res.json()["errors"] == [
        {
            "field": field,
            "code": "EXTERNAL_ID_ALREADY_LINKED",
            "message": f"이 ERP ID는 다른 {noun}에 이미 연결되어 있습니다.",
        }
    ]


def test_same_erp_id_first_registered_for_two_customers_at_once(
    rig: Rig, admin_engine: Engine, holder_id: UUID
) -> None:
    """두 고객의 첫 등록은 대상 잠금이 달라 서로 기다리지 않고 사전 확인을 함께 지난다 — 뒤쪽은
    `UNIQUE(…, external_id)` 삽입 충돌에서 기다렸다가 422."""
    rep = rig.env.user("A", "rep")
    customer_a, customer_b = create_account(rep)["id"], create_account(rep)["id"]
    erp = erp_customer_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_master("CUSTOMER", customer_a, erp, holder_id),
        lambda: _master_put(rig, "CUSTOMER", customer_b, erp, 0),
    )
    _duplicate(res, "erpId", "고객")
    assert "INSERT INTO external_ref" in waited  # 사전 확인을 지나 삽입 충돌에서 기다렸다
    _assert_one_row(rig, "CUSTOMER", customer_a, erp, 1, holder_id)
    assert _mapping_row(rig, "CUSTOMER", customer_b) == []


def test_same_erp_id_first_registered_for_two_products_at_once(
    rig: Rig, admin_engine: Engine, holder_id: UUID
) -> None:
    product_a, product_b = _new_product(rig), _new_product(rig)
    erp = erp_item_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_master("PRODUCT", product_a, erp, holder_id),
        lambda: _master_put(rig, "PRODUCT", product_b, erp, 0),
    )
    _duplicate(res, "erpId", "품목")
    assert "INSERT INTO external_ref" in waited
    _assert_one_row(rig, "PRODUCT", product_a, erp, 1, holder_id)
    assert _mapping_row(rig, "PRODUCT", product_b) == []


def test_request_correction_racing_a_master_registration_of_another_customer(
    rig: Rig, admin_engine: Engine, holder_id: UUID
) -> None:
    """요청 단위 정정(고객 B)이 마스터 첫 등록(고객 A)과 같은 ERP ID로 겹치면 요청 쪽 field로 422, 요청은 그대로."""
    [request_id], customer_b, _ = _requests_on_shared_masters(rig, 1)
    customer_a = create_account(rig.env.user("A", "rep"))["id"]
    before = rig.detail(request_id)["version"]
    erp = erp_customer_id()
    res, waited = _race(
        rig,
        admin_engine,
        holder_id,
        _hold_master("CUSTOMER", customer_a, erp, holder_id),
        lambda: _request_put(rig, request_id, erp),
    )
    _duplicate(res, "customer.erpCustomerId", "고객")
    assert "INSERT INTO external_ref" in waited
    _assert_one_row(rig, "CUSTOMER", customer_a, erp, 1, holder_id)
    assert _mapping_row(rig, "CUSTOMER", customer_b) == []
    assert rig.detail(request_id)["version"] == before


# ---------------------------------------------------------------- 여러 ERP ID를 엇갈린 순서로 (교착 없음)


def _two_line_request(rig: Rig) -> tuple[UUID, str, str]:
    """품목 두 개(라인 1·2)로 수락된 수주 요청 → (요청 id, 라인 1 품목, 라인 2 품목)."""
    rep = rig.env.user("A", "rep")
    first, second = create_product(rig.env, "A"), create_product(rig.env, "A")
    quote = create_quotation(
        rep,
        create_opportunity(rep, create_account(rep)["id"]),
        lines=[line(first), line(second)],
    )
    return rig.accepted(quote=quote), first["id"], second["id"]


def test_crossed_multi_id_corrections_do_not_deadlock(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """요청 1은 라인 1 → X, 라인 2 → Y, 요청 2는 라인 1 → Y, 라인 2 → X(서로 다른 품목 넷, 대상 잠금은 겹치지 않음).
    본문 순서대로 쓰면 각자 첫 행을 쓴 뒤 상대의 삽입을 기다려 교착(40P01)이 된다. 쓰는 순서를 (종류, ERP ID)로
    정렬하면 둘 다 같은 ID부터 써서 뒤쪽이 기다렸다가 기존 중복 422가 된다. 첫 행을 쓴 뒤 두 요청이 서로를
    기다리게(최대 3초) 해 엇갈림을 강제한다(정렬 뒤에는 뒤쪽이 첫 행에서 기다려 만나지 못하고 시간이 지나 풀린다)."""
    request_1, p1, p2 = _two_line_request(rig)
    request_2, p3, p4 = _two_line_request(rig)
    x, y = erp_item_id(), erp_item_id()
    bodies = {
        request_1: [(1, x), (2, y)],
        request_2: [(1, y), (2, x)],
    }
    operator = rig.operator()
    other_client, other_csrf = login_client(rig.env.app, operator.email)
    clients = {
        request_1: operator,
        request_2: User(
            operator.company,
            operator.key,
            operator.company_id,
            operator.user_id,
            operator.email,
            other_client,
            other_csrf,
        ),
    }
    versions = {r: rig.detail(r)["version"] for r in bodies}

    meet = threading.Barrier(2)
    local = threading.local()
    original = mappings.upsert

    def crossing(*args: Any, **kwargs: Any) -> Any:
        out = original(*args, **kwargs)
        if not getattr(local, "met", False):
            local.met = True
            try:
                meet.wait(3)
            except threading.BrokenBarrierError:
                pass
        return out

    monkeypatch.setattr(mappings, "upsert", crossing)

    def send(request_id: UUID) -> Any:
        lines = [{"lineNo": n, "erpItemId": i, "erpUom": ERP_UOM} for n, i in bodies[request_id]]
        return put(
            clients[request_id],
            f"{REQUESTS}/{request_id}/mappings",
            json={"lines": lines},
            headers=if_match(versions[request_id]),
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        futures = {r: pool.submit(send, r) for r in bodies}
        results = {r: f.result(timeout=60) for r, f in futures.items()}
    statuses = sorted(r.status_code for r in results.values())
    assert statuses == [200, 422], [(r.status_code, r.text[:300]) for r in results.values()]
    winner = next(r for r, res in results.items() if res.status_code == 200)
    loser = next(res for res in results.values() if res.status_code == 422)
    assert [e["code"] for e in loser.json()["errors"]] == ["EXTERNAL_ID_ALREADY_LINKED"]
    won = {p1: x, p2: y} if winner == request_1 else {p3: y, p4: x}
    for product_id in (p1, p2, p3, p4):
        rows = _mapping_row(rig, "PRODUCT", product_id)
        assert [r.external_id for r in rows] == ([won[product_id]] if product_id in won else [])
