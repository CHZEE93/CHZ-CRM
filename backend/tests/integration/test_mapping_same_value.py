"""P7-BE-1 M3: 값이 같은 ERP 매핑 저장은 행을 쓰지 않는다(마스터 단위·요청 단위 정정 모두).

같은 값이면 `updated_at`·`updated_by`·`linked_at`·`linked_by`·`version`이 그대로이고 감사도 없다. 응답은 성공,
마스터 단위 응답의 `ETag`도 그대로다. 값이 하나라도 다르면 `version` +1과 수정 시각·수정자가 바뀐다. `If-Match`
검사는 같은 값이어도 그대로다(틀리면 412). 앱 시계는 T0 고정이라, 쓰기가 일어났는지는 **다른 시각·다른 수정자**로
부른 실제 서비스로 가린다.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import select

from chz_crm.modules.integration.application import master_mappings, requests
from chz_crm.modules.integration.application.dto import IntegrationMappingsIn, MappingUpdateIn
from chz_crm.modules.integration.infrastructure.models import ExternalRef, IntegrationRequest
from chz_crm.shared.audit import AuditLog
from tests.admin.conftest import create_user
from tests.conftest import T0
from tests.customer.conftest import if_match
from tests.integration.conftest import ERP_UOM, Rig, erp_customer_id, erp_item_id
from tests.quotation.conftest import put

MAPPINGS = "/api/v1/integration/mappings"
LATER = T0 + timedelta(hours=1)


@pytest.fixture(scope="module")
def other_id(rig: Rig) -> UUID:
    """다른 수정자: 같은 기업의 두 번째 연동 운영자(가상)."""
    created = create_user(
        rig.env.user("A", "admin"), ("INTEGRATION_OPERATOR",), "가상 연동 운영자 3"
    )
    return UUID(created["id"])


def _row(rig: Rig, entity_type: str, entity_id: str) -> tuple[Any, ...]:
    def fn(s: Any) -> tuple[Any, ...]:
        ref = s.scalars(
            select(ExternalRef).where(
                ExternalRef.entity_type == entity_type, ExternalRef.entity_id == UUID(entity_id)
            )
        ).one()
        return (
            ref.external_id,
            ref.external_uom,
            ref.version,
            ref.updated_at,
            ref.updated_by,
            ref.linked_at,
            ref.linked_by,
        )

    row: tuple[Any, ...] = rig.env.run_as(rig.tenant(), fn)
    return row


def _audit_count(rig: Rig) -> int:
    n: int = rig.env.run_as(
        rig.tenant(),
        lambda s: len(
            list(
                s.scalars(
                    select(AuditLog.id).where(AuditLog.action == "integration.mapping.update")
                )
            )
        ),
    )
    return n


def _master_save(
    rig: Rig, entity_type: str, entity_id: str, body: dict[str, Any], actor: UUID
) -> Any:
    """마스터 단위 정정 서비스(잠금 → 저장)를 다른 시각(`LATER`)·수정자로."""

    def fn(s: Any) -> Any:
        master_mappings.load_for_update(s, entity_type, UUID(entity_id))
        return master_mappings.update_mapping(
            s,
            entity_type,
            UUID(entity_id),
            MappingUpdateIn.model_validate(body),
            now=LATER,
            actor=actor,
        )

    return rig.env.run_as(rig.tenant(), fn)


def _request_save(rig: Rig, request_id: UUID, body: dict[str, Any], actor: UUID) -> int:
    """요청 단위 정정 서비스를 다른 시각·수정자로 → 요청 행 version."""

    def fn(s: Any) -> int:
        request = s.get(IntegrationRequest, request_id, with_for_update=True)
        requests.update_mappings(
            s, request, IntegrationMappingsIn.model_validate(body), now=LATER, actor=actor
        )
        s.flush()
        version: int = request.version
        return version

    result: int = rig.env.run_as(rig.tenant(), fn)
    return result


def test_master_same_value_does_not_write_the_row(rig: Rig, other_id: UUID) -> None:
    request_id = rig.accepted()
    snapshot = rig.row(request_id).commercial_snapshot
    product_id = snapshot["lines"][0]["productCrmId"]
    op = rig.operator()
    item = erp_item_id()
    body = {"erpId": item, "erpUom": ERP_UOM}
    first = put(op, f"{MAPPINGS}/PRODUCT/{product_id}", json=body, headers=if_match(0))
    assert first.status_code == 200, first.text
    before = _row(rig, "PRODUCT", product_id)
    assert before[:3] == (item, ERP_UOM, 1) and before[4] == op.user_id
    audits = _audit_count(rig)

    # 같은 값: 다른 시각·수정자로 저장해도 행이 그대로, 감사 없음
    _master_save(rig, "PRODUCT", product_id, body, other_id)
    assert _row(rig, "PRODUCT", product_id) == before
    assert _audit_count(rig) == audits
    # API도 성공·같은 version·같은 ETag
    again = put(op, f"{MAPPINGS}/PRODUCT/{product_id}", json=body, headers=if_match(1))
    assert again.status_code == 200, again.text
    assert again.json()["version"] == 1 and again.headers["ETag"] == '"1"'
    assert _row(rig, "PRODUCT", product_id) == before
    # 같은 값이어도 If-Match가 틀리면 412
    stale = put(op, f"{MAPPINGS}/PRODUCT/{product_id}", json=body, headers=if_match(0))
    assert stale.status_code == 412 and stale.json()["currentVersion"] == 1
    assert _row(rig, "PRODUCT", product_id) == before

    # 값이 하나(단위)라도 다르면 version +1, 수정 시각·수정자가 바뀐다
    _master_save(rig, "PRODUCT", product_id, {"erpId": item, "erpUom": "BOX"}, other_id)
    after = _row(rig, "PRODUCT", product_id)
    assert after[:5] == (item, "BOX", 2, LATER, other_id)
    assert after[5:] == (LATER, other_id)
    assert _audit_count(rig) == audits + 1


def test_request_correction_same_value_does_not_write_the_row(rig: Rig, other_id: UUID) -> None:
    request_id = rig.accepted()
    snapshot = rig.row(request_id).commercial_snapshot
    customer_id = snapshot["customer"]["crmId"]
    erp_id = erp_customer_id()
    body = {"customer": {"erpCustomerId": erp_id}}
    ok = rig.put_mappings(request_id, body)
    assert ok.status_code == 200, ok.text
    before = _row(rig, "CUSTOMER", customer_id)
    assert before[:3] == (erp_id, None, 1)
    audits = _audit_count(rig)

    # 같은 값: 매핑 행은 그대로(요청 행 version은 지금 계약대로 오른다 — 매핑 상태 표현의 If-Match 대상)
    request_version = rig.detail(request_id)["version"]
    assert _request_save(rig, request_id, body, other_id) == request_version + 1
    assert _row(rig, "CUSTOMER", customer_id) == before
    assert _audit_count(rig) == audits
    # API도 성공, 매핑 행 그대로
    again = rig.put_mappings(request_id, body)
    assert again.status_code == 200, again.text
    assert _row(rig, "CUSTOMER", customer_id) == before
    # 같은 값이어도 If-Match(요청 version)가 틀리면 412
    stale = rig.put_mappings(request_id, body, version=request_version)
    assert stale.status_code == 412, stale.text
    assert _row(rig, "CUSTOMER", customer_id) == before

    # 값이 다르면 version +1, 수정 시각·수정자가 바뀐다
    changed = erp_customer_id()
    _request_save(rig, request_id, {"customer": {"erpCustomerId": changed}}, other_id)
    after = _row(rig, "CUSTOMER", customer_id)
    assert after == (changed, None, 2, LATER, other_id, LATER, other_id)
    assert _audit_count(rig) == audits + 1
