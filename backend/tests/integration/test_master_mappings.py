"""P6 고객·품목 마스터 단위 ERP 매핑 — 목록(대상 종류·필터·검색·정렬·페이지)·권한·정정 규칙(중복 ID 422·If-Match)·
감사·기업 격리, 마스터 정정이 대기·조치 필요 요청의 다음 전달에 반영되는지. 가상 데이터."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import select

from chz_crm.modules.integration.infrastructure.models import ExternalRef
from chz_crm.shared.audit import AuditLog
from chz_crm.shared.model import new_id
from tests.customer.conftest import User, create_account, if_match
from tests.integration.conftest import ERP_UOM, Rig, erp_customer_id, erp_item_id
from tests.quotation.conftest import create_product, put

MAPPINGS = "/api/v1/integration/mappings"


def _tag() -> str:
    return f"매핑{new_id().hex[-8:]}"


def _customers(rig: Rig, tag: str, n: int, company: str = "A") -> list[dict[str, Any]]:
    rep = rig.env.user(company, "rep")
    return [create_account(rep, name=f"가상 {tag} 고객 {i}") for i in range(n)]


def _products(rig: Rig, tag: str, n: int, company: str = "A") -> list[dict[str, Any]]:
    return [
        create_product(rig.env, company, name=f"가상 {tag} 품목 {i}", code=f"{tag[-6:]}-{i}")
        for i in range(n)
    ]


def _list(user: User, target: str, **params: Any) -> dict[str, Any]:
    res = user.get(MAPPINGS, targetType=target, **params)
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def _put(
    user: User,
    target: str,
    entity_id: str,
    body: dict[str, Any],
    version: int | str | None = 0,
    **extra_headers: str,
) -> Any:
    headers = dict(extra_headers)
    if version is not None:
        headers.update(if_match(version) if isinstance(version, int) else {"If-Match": version})
    return put(user, f"{MAPPINGS}/{target}/{entity_id}", json=body, headers=headers)


def _audits(rig: Rig, entity_id: UUID) -> list[AuditLog]:
    def fn(s: Any) -> list[AuditLog]:
        return list(
            s.scalars(
                select(AuditLog)
                .where(
                    AuditLog.action == "integration.mapping.update", AuditLog.entity_id == entity_id
                )
                .order_by(AuditLog.occurred_at, AuditLog.id)
            )
        )

    rows: list[AuditLog] = rig.env.run_as(rig.tenant(), fn)
    return rows


def _ref_row_id(rig: Rig, target: str, entity_id: str) -> UUID:
    row: UUID = rig.env.run_as(
        rig.tenant(),
        lambda s: s.scalar(
            select(ExternalRef.id).where(
                ExternalRef.entity_type == target, ExternalRef.entity_id == UUID(entity_id)
            )
        ),
    )
    return row


# ---------------------------------------------------------------- 권한


def test_permissions_read_and_manage(rig: Rig) -> None:
    [customer] = _customers(rig, _tag(), 1)
    for key in ("rep", "manager", "admin"):
        user = rig.env.user("A", key)
        assert user.get(MAPPINGS, targetType="CUSTOMER").status_code == 403
        res = _put(user, "CUSTOMER", customer["id"], {"erpId": erp_customer_id()})
        assert res.status_code == 403
    assert rig.operator().get(MAPPINGS, targetType="CUSTOMER").status_code == 200


def test_target_type_is_required_and_validated(rig: Rig) -> None:
    op = rig.operator()
    assert op.get(MAPPINGS).status_code == 400
    assert op.get(MAPPINGS, targetType="SUPPLIER").status_code == 400
    res = op.get(MAPPINGS, targetType="CUSTOMER", mappingStatus="MAYBE")
    assert res.status_code == 400 and res.json()["code"] == "INVALID_FILTER"
    assert op.get(MAPPINGS, targetType="CUSTOMER", status="NOPE").status_code == 400
    assert op.get(MAPPINGS, targetType="CUSTOMER", sort="-nope").status_code == 400
    assert op.get(MAPPINGS, targetType="CUSTOMER", pageSize="201").status_code == 400
    assert op.get(MAPPINGS, targetType="CUSTOMER", targetType2="x").status_code == 400


# ---------------------------------------------------------------- 목록


def test_customer_list_filter_search_sort_and_paging(rig: Rig) -> None:
    tag = _tag()
    customers = _customers(rig, tag, 3)
    op = rig.operator()
    erp_id = erp_customer_id()
    mapped = customers[1]
    assert _put(op, "CUSTOMER", mapped["id"], {"erpId": erp_id}).status_code == 200

    every = _list(op, "CUSTOMER", q=tag, sort="name")
    assert every["total"] == 3 and [i["name"] for i in every["items"]] == sorted(
        c["name"] for c in customers
    )
    item = next(i for i in every["items"] if i["id"] == mapped["id"])
    assert item["targetType"] == "CUSTOMER" and item["number"] == mapped["accountNumber"]
    assert item["status"] == "ACTIVE" and item["mappingStatus"] == "MAPPED"
    assert item["erpId"] == erp_id and item["erpUom"] is None
    assert item["mappingUpdatedAt"] is not None
    assert item["mappingUpdatedBy"] == {
        "id": str(rig.operator().user_id),
        "name": item["mappingUpdatedBy"]["name"],
    }
    assert item["version"] > 0 and "availableActions" not in item
    blank = next(i for i in every["items"] if i["id"] != mapped["id"])
    assert blank["mappingStatus"] == "UNMAPPED" and blank["erpId"] is None
    assert blank["mappingUpdatedAt"] is None and blank["mappingUpdatedBy"] is None
    assert blank["version"] == 0

    assert _list(op, "CUSTOMER", q=tag, mappingStatus="MAPPED")["total"] == 1
    assert _list(op, "CUSTOMER", q=tag, mappingStatus="UNMAPPED")["total"] == 2
    # q: 번호·이름·ERP ID
    assert [i["id"] for i in _list(op, "CUSTOMER", q=erp_id)["items"]] == [mapped["id"]]
    assert [i["id"] for i in _list(op, "CUSTOMER", q=mapped["accountNumber"])["items"]] == [
        mapped["id"]
    ]
    assert _list(op, "CUSTOMER", q=f"{tag} 고객 2")["total"] == 1
    assert _list(op, "CUSTOMER", q=tag, status="ARCHIVED")["total"] == 0
    assert _list(op, "CUSTOMER", q="%")["total"] == 0  # LIKE 와일드카드는 문자 그대로

    # 정렬: ERP ID(NULL 포함)·페이지
    page1 = _list(op, "CUSTOMER", q=tag, sort="-name", pageSize=2, page=1)
    page2 = _list(op, "CUSTOMER", q=tag, sort="-name", pageSize=2, page=2)
    assert (page1["page"], page1["pageSize"], page1["total"]) == (1, 2, 3)
    assert len(page1["items"]) == 2 and len(page2["items"]) == 1
    names = [i["name"] for i in page1["items"] + page2["items"]]
    assert names == sorted(names, reverse=True)
    assert _list(op, "CUSTOMER", q=tag, sort="erpId,name")["total"] == 3
    assert _list(op, "CUSTOMER", q=tag, sort="-mappingUpdatedAt")["total"] == 3
    assert _list(op, "CUSTOMER", q=tag, page=9)["items"] == []


def test_product_list_has_uom_and_status(rig: Rig) -> None:
    tag = _tag()
    products = _products(rig, tag, 2)
    op = rig.operator()
    item_id = erp_item_id()
    res = _put(op, "PRODUCT", products[0]["id"], {"erpId": item_id, "erpUom": ERP_UOM})
    assert res.status_code == 200, res.text
    body = _list(op, "PRODUCT", q=tag, sort="number")
    assert body["total"] == 2
    mapped = next(i for i in body["items"] if i["id"] == products[0]["id"])
    assert (mapped["erpId"], mapped["erpUom"], mapped["mappingStatus"]) == (
        item_id,
        ERP_UOM,
        "MAPPED",
    )
    assert mapped["number"] == products[0]["code"] and mapped["status"] == "ACTIVE"
    assert _list(op, "PRODUCT", q=item_id)["total"] == 1
    assert _list(op, "PRODUCT", q=tag, mappingStatus="UNMAPPED")["total"] == 1
    assert _list(op, "PRODUCT", q=tag, status="INACTIVE")["total"] == 0
    # 품목의 status 선택지에는 ARCHIVED가 없다
    assert op.get(MAPPINGS, targetType="PRODUCT", status="ARCHIVED").status_code == 400


def test_company_isolation(rig: Rig) -> None:
    tag = _tag()
    [a_customer] = _customers(rig, tag, 1, "A")
    [b_customer] = _customers(rig, tag, 1, "B")
    assert [i["id"] for i in _list(rig.operator("A"), "CUSTOMER", q=tag)["items"]] == [
        a_customer["id"]
    ]
    assert [i["id"] for i in _list(rig.operator("B"), "CUSTOMER", q=tag)["items"]] == [
        b_customer["id"]
    ]
    # 다른 기업의 고객은 없는 것과 같은 404
    res = _put(rig.operator("B"), "CUSTOMER", a_customer["id"], {"erpId": erp_customer_id()})
    assert res.status_code == 404
    # 같은 ERP ID를 두 기업이 각자 쓸 수 있다(UNIQUE는 기업 안)
    shared = erp_customer_id()
    assert (
        _put(rig.operator("A"), "CUSTOMER", a_customer["id"], {"erpId": shared}).status_code == 200
    )
    assert (
        _put(rig.operator("B"), "CUSTOMER", b_customer["id"], {"erpId": shared}).status_code == 200
    )


# ---------------------------------------------------------------- 정정 규칙


def test_put_customer_returns_detail_etag_and_audit(rig: Rig) -> None:
    [customer] = _customers(rig, _tag(), 1)
    op = rig.operator()
    erp_id = erp_customer_id()
    res = _put(op, "CUSTOMER", customer["id"], {"erpId": f"  {erp_id}  "})
    assert res.status_code == 200, res.text
    body = res.json()
    assert res.headers["ETag"] == f'"{body["version"]}"'
    assert body["version"] == 1  # 등록 = external_ref.version 1 (0025)
    assert body["erpId"] == erp_id and body["mappingStatus"] == "MAPPED"  # 앞뒤 공백 제거
    assert body["availableActions"] == [
        {"action": "update-mapping", "enabled": True, "reasonCode": None}
    ]
    [audit] = _audits(rig, _ref_row_id(rig, "CUSTOMER", customer["id"]))
    assert audit.changes == {"external_id": [None, erp_id]}
    assert (audit.context["entityType"], audit.context["entityId"]) == ("CUSTOMER", customer["id"])
    assert audit.context["request_ref"] == f"integration_mapping:CUSTOMER:{customer['id']}"

    # 정정: 이전 값 → 새 값만 기록한다. 같은 값으로 다시 보내면 감사가 늘지 않는다
    new_id_value = erp_customer_id()
    res2 = _put(op, "CUSTOMER", customer["id"], {"erpId": new_id_value}, body["version"])
    assert res2.status_code == 200 and res2.json()["erpId"] == new_id_value
    assert res2.json()["version"] == 2  # 값이 바뀐 정정 +1
    again = _put(op, "CUSTOMER", customer["id"], {"erpId": new_id_value}, res2.json()["version"])
    assert again.status_code == 200
    assert again.json()["version"] == 2  # 같은 값이면 version도 그대로
    assert _list(op, "CUSTOMER", q=customer["name"])["items"][0]["version"] == 2
    audits = _audits(rig, _ref_row_id(rig, "CUSTOMER", customer["id"]))
    assert [a.changes for a in audits] == [
        {"external_id": [None, erp_id]},
        {"external_id": [erp_id, new_id_value]},
    ]


def test_put_product_uom_and_audit(rig: Rig) -> None:
    [product] = _products(rig, _tag(), 1)
    op = rig.operator()
    item_id = erp_item_id()
    res = _put(op, "PRODUCT", product["id"], {"erpId": item_id, "erpUom": "BOX"})
    assert res.status_code == 200, res.text
    assert (res.json()["erpId"], res.json()["erpUom"]) == (item_id, "BOX")
    res = _put(op, "PRODUCT", product["id"], {"erpId": item_id}, res.json()["version"])
    assert res.status_code == 200 and res.json()["erpUom"] is None
    assert res.json()["version"] == 2  # 단위만 바뀌어도 +1
    audits = _audits(rig, _ref_row_id(rig, "PRODUCT", product["id"]))
    assert [a.changes for a in audits] == [
        {"external_id": [None, item_id], "external_uom": [None, "BOX"]},
        {"external_uom": ["BOX", None]},
    ]


def test_if_match_428_412_and_format(rig: Rig) -> None:
    [customer] = _customers(rig, _tag(), 1)
    op = rig.operator()
    body = {"erpId": erp_customer_id()}
    assert _put(op, "CUSTOMER", customer["id"], body, None).status_code == 428
    assert _put(op, "CUSTOMER", customer["id"], body, '"abc"').status_code == 400
    assert _put(op, "CUSTOMER", customer["id"], body, "*").status_code == 400
    ok = _put(op, "CUSTOMER", customer["id"], body, 0)
    assert ok.status_code == 200
    # 같은 화면에서 본 version 0으로 다시 보내면(다른 운영자가 먼저 등록) 412 + 현재 버전
    stale = _put(op, "CUSTOMER", customer["id"], {"erpId": erp_customer_id()}, 0)
    assert stale.status_code == 412, stale.text
    assert stale.json()["code"] == "VERSION_CONFLICT"
    assert stale.json()["currentVersion"] == ok.json()["version"]
    assert stale.headers["ETag"] == f'"{ok.json()["version"]}"'
    # 값이 그대로(412는 아무것도 바꾸지 않았다)
    row = _list(op, "CUSTOMER", q=customer["name"])["items"][0]
    assert row["erpId"] == ok.json()["erpId"]


def test_version_changes_when_the_row_changes_elsewhere(rig: Rig) -> None:
    """요청 단위 정정(`PUT /requests/{id}/mappings`)이 같은 매핑을 고쳐도 마스터 목록의 version이 바뀐다."""
    request_id = rig.accepted()
    snapshot = rig.row(request_id).commercial_snapshot
    customer_id = snapshot["customer"]["crmId"]
    op = rig.operator()
    first = _put(op, "CUSTOMER", customer_id, {"erpId": erp_customer_id()}, 0)
    assert first.status_code == 200
    other = rig.put_mappings(request_id, {"customer": {"erpCustomerId": erp_customer_id()}})
    assert other.status_code == 200, other.text
    assert first.json()["version"] == 1
    stale = _put(op, "CUSTOMER", customer_id, {"erpId": erp_customer_id()}, first.json()["version"])
    assert stale.status_code == 412
    assert stale.json()["currentVersion"] == 2  # 요청 단위 정정도 같은 행의 version을 올렸다


def test_duplicate_erp_id_is_422_per_target_type(rig: Rig) -> None:
    a, b = _customers(rig, _tag(), 2)
    p1, p2 = _products(rig, _tag(), 2)
    op = rig.operator()
    erp_id = erp_customer_id()
    assert _put(op, "CUSTOMER", a["id"], {"erpId": erp_id}).status_code == 200
    res = _put(op, "CUSTOMER", b["id"], {"erpId": erp_id})
    assert res.status_code == 422, res.text
    assert res.json()["errors"] == [
        {
            "field": "erpId",
            "code": "EXTERNAL_ID_ALREADY_LINKED",
            "message": "이 ERP ID는 다른 고객에 이미 연결되어 있습니다.",
        }
    ]
    assert _list(op, "CUSTOMER", q=b["name"])["items"][0]["mappingStatus"] == "UNMAPPED"
    # 자기 자신에게 같은 값은 허용(멱등), 품목은 같은 문자열이어도 다른 종류라 충돌하지 않는다
    again = _put(
        op,
        "CUSTOMER",
        a["id"],
        {"erpId": erp_id},
        _list(op, "CUSTOMER", q=a["name"])["items"][0]["version"],
    )
    assert again.status_code == 200
    assert _put(op, "PRODUCT", p1["id"], {"erpId": erp_id}).status_code == 200
    item_id = erp_item_id()
    assert _put(op, "PRODUCT", p2["id"], {"erpId": item_id}).status_code == 200
    dup = _put(
        op,
        "PRODUCT",
        p1["id"],
        {"erpId": item_id},
        _list(op, "PRODUCT", q=p1["code"])["items"][0]["version"],
    )
    assert dup.status_code == 422
    assert dup.json()["errors"][0]["message"] == "이 ERP ID는 다른 품목에 이미 연결되어 있습니다."


def test_validation_and_not_found(rig: Rig) -> None:
    [customer] = _customers(rig, _tag(), 1)
    op = rig.operator()
    blank = _put(op, "CUSTOMER", customer["id"], {"erpId": "   "})
    assert blank.status_code == 422 and blank.json()["errors"][0]["field"] == "erpId"
    assert _put(op, "CUSTOMER", customer["id"], {}).status_code == 422
    assert _put(op, "CUSTOMER", customer["id"], {"erpId": "x" * 101}).status_code == 422
    unit = _put(op, "CUSTOMER", customer["id"], {"erpId": erp_customer_id(), "erpUom": "EA"})
    assert unit.status_code == 422 and unit.json()["errors"][0]["field"] == "erpUom"
    assert _put(op, "CUSTOMER", customer["id"], {"erpId": "a", "extra": 1}).status_code == 422
    assert _put(op, "CUSTOMER", str(new_id()), {"erpId": erp_customer_id()}).status_code == 404
    # 고객 id를 품목 경로로 보내면 없는 품목
    assert _put(op, "PRODUCT", customer["id"], {"erpId": erp_item_id()}).status_code == 404
    assert _put(op, "SUPPLIER", customer["id"], {"erpId": "a"}).status_code == 422
    # 실패한 요청은 매핑을 만들지 않았다
    assert _list(op, "CUSTOMER", q=customer["name"])["items"][0]["mappingStatus"] == "UNMAPPED"


# ---------------------------------------------------------------- 요청 반영


def test_master_mapping_edit_is_read_by_the_next_delivery_and_leaves_snapshot_alone(
    rig: Rig,
) -> None:
    request_id = rig.accepted()
    rig.step(rig.delivery(), request_id)
    row = rig.row(request_id)
    assert row.status == "ACTION_REQUIRED" and row.action_code == "UNMAPPED_CUSTOMER"
    snapshot_hash = row.commercial_snapshot_hash
    snapshot = row.commercial_snapshot
    op = rig.operator()

    customer_erp = erp_customer_id()
    assert (
        _put(op, "CUSTOMER", snapshot["customer"]["crmId"], {"erpId": customer_erp}).status_code
        == 200
    )
    item_erp: dict[str, str] = {}
    for line in snapshot["lines"]:
        product_id = line["productCrmId"]
        if product_id in item_erp:
            continue
        item_erp[product_id] = erp_item_id()
        res = _put(op, "PRODUCT", product_id, {"erpId": item_erp[product_id], "erpUom": ERP_UOM})
        assert res.status_code == 200, res.text

    # 상업 스냅샷·해시는 그대로, 요청 상세는 새 매핑을 현재 값으로 보여 준다
    detail = rig.detail(request_id)
    assert detail["customerMapping"] == {"erpCustomerId": customer_erp}
    assert rig.row(request_id).commercial_snapshot_hash == snapshot_hash
    assert rig.row(request_id).commercial_snapshot == snapshot

    assert rig.retry(request_id).status_code == 200
    rig.step(rig.delivery(), request_id)
    after = rig.row(request_id)
    assert after.status == "SUCCEEDED" and after.commercial_snapshot_hash == snapshot_hash
    last = rig.attempts(request_id)[-1]
    assert last.resolved_mapping["customer"] == {"erpCustomerId": customer_erp}
    assert {m["erpItemId"] for m in last.resolved_mapping["lines"]} == set(item_erp.values())
