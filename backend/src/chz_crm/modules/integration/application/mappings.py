"""ERP 매핑(`external_ref`) 조회·등록·정정 (integration-contract §3.2 `mapping`·§5.3, data-model §3.4).

- 상업 스냅샷에는 매핑이 없다(V-17). 전달할 때마다 `resolve`로 현재 값을 읽어 `integration_attempt.resolved_mapping`에
  남긴다. 형식은 §3.2 `mapping`과 같다: `{resolvedAt, customer: {erpCustomerId}, lines: [{lineNo, erpItemId, erpUom}]}`.
- 대상 ERP는 MVP 1개(`target_id = default`, 오너 결정). 품목 매핑은 Item + UOM 조합(`external_uom`).
- 등록·정정은 "없으면 만들고 있으면 고친다"를 `INSERT … ON CONFLICT DO UPDATE … RETURNING` 한 문장으로 한다.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import and_, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from chz_crm.modules.integration.infrastructure.models import ExternalRef
from chz_crm.shared.audit import AuditContext, record_audit
from chz_crm.shared.model import new_id
from chz_crm.shared.sql import tenant_sql

ERP = "ERP"
#: 연동 대상 ERP 식별자. MVP는 기업당 ERP 1개(Mock) — 다중 대상은 P2
DEFAULT_TARGET_ID = "default"
#: 422 필드 코드: ERP ID가 같은 대상 ERP의 다른 고객·품목에 이미 연결됨(api §6.2, PM 승인 2026-12-12)
EXTERNAL_ID_ALREADY_LINKED = "EXTERNAL_ID_ALREADY_LINKED"
CUSTOMER = "CUSTOMER"
PRODUCT = "PRODUCT"


@dataclass(frozen=True)
class ItemMapping:
    erp_item_id: str
    erp_uom: str | None


@dataclass(frozen=True)
class CurrentMappings:
    customer: str | None
    #: CRM 품목 id → 매핑
    products: Mapping[UUID, ItemMapping]


def snapshot_customer_id(snapshot: Mapping[str, Any]) -> UUID:
    return UUID(str(snapshot["customer"]["crmId"]))


def snapshot_lines(snapshot: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    lines: list[Mapping[str, Any]] = snapshot.get("lines") or []
    return lines


def current(session: Session, snapshot: Mapping[str, Any]) -> CurrentMappings:
    """스냅샷의 고객·품목에 대한 현재 매핑(같은 기업·같은 대상 ERP)."""
    customer_id = snapshot_customer_id(snapshot)
    product_ids = {UUID(str(line["productCrmId"])) for line in snapshot_lines(snapshot)}
    conditions = [and_(ExternalRef.entity_type == CUSTOMER, ExternalRef.entity_id == customer_id)]
    if product_ids:
        conditions.append(
            and_(ExternalRef.entity_type == PRODUCT, ExternalRef.entity_id.in_(product_ids))
        )
    rows = session.execute(
        select(
            ExternalRef.entity_type,
            ExternalRef.entity_id,
            ExternalRef.external_id,
            ExternalRef.external_uom,
        ).where(
            ExternalRef.system == ERP,
            ExternalRef.target_id == DEFAULT_TARGET_ID,
            or_(*conditions),
        )
    ).all()
    customer: str | None = None
    products: dict[UUID, ItemMapping] = {}
    for entity_type, entity_id, external_id, external_uom in rows:
        if entity_type == CUSTOMER:
            customer = external_id
        else:
            products[entity_id] = ItemMapping(external_id, external_uom)
    return CurrentMappings(customer=customer, products=products)


def resolve(session: Session, snapshot: Mapping[str, Any], *, now: datetime) -> dict[str, Any]:
    """§3.2 `mapping` 부분(해시 대상 아님). 매핑이 없는 항목은 null로 둔다 — 판정은 ERP(Mock)가 한다."""
    found = current(session, snapshot)
    lines = []
    for line in snapshot_lines(snapshot):
        item = found.products.get(UUID(str(line["productCrmId"])))
        lines.append(
            {
                "lineNo": line["lineNo"],
                "erpItemId": item.erp_item_id if item else None,
                "erpUom": item.erp_uom if item else None,
            }
        )
    return {
        "resolvedAt": now.isoformat(),
        "customer": {"erpCustomerId": found.customer},
        "lines": lines,
    }


# ---------------------------------------------------------------- 등록·정정


@dataclass(frozen=True)
class MappingChange:
    entity_type: str
    entity_id: UUID
    external_id: str
    external_uom: str | None
    #: 오류 위치(요청 본문 경로) — 다른 엔터티와 ERP ID가 겹칠 때 쓴다
    field: str


def owners_of_external_ids(
    session: Session, entity_type: str, external_ids: Sequence[str]
) -> dict[str, UUID]:
    """이미 다른 엔터티에 연결된 ERP ID(`UNIQUE(…, external_id)` 사전 확인)."""
    if not external_ids:
        return {}
    rows = session.execute(
        select(ExternalRef.external_id, ExternalRef.entity_id).where(
            ExternalRef.system == ERP,
            ExternalRef.target_id == DEFAULT_TARGET_ID,
            ExternalRef.entity_type == entity_type,
            ExternalRef.external_id.in_(external_ids),
        )
    ).all()
    return {external_id: entity_id for external_id, entity_id in rows}


def existing(session: Session, changes: Sequence[MappingChange]) -> dict[tuple[str, UUID], Any]:
    """변경 전 값(감사 `changes`용): (유형, 엔터티) → (external_id, external_uom)."""
    if not changes:
        return {}
    conditions = [
        and_(ExternalRef.entity_type == c.entity_type, ExternalRef.entity_id == c.entity_id)
        for c in changes
    ]
    rows = session.execute(
        select(
            ExternalRef.entity_type,
            ExternalRef.entity_id,
            ExternalRef.external_id,
            ExternalRef.external_uom,
        ).where(
            ExternalRef.system == ERP,
            ExternalRef.target_id == DEFAULT_TARGET_ID,
            or_(*conditions),
        )
    ).all()
    return {(t, e): (x, u) for t, e, x, u in rows}


def _lock_key(entity_type: str, entity_id: UUID) -> str:
    return f"erp-mapping:{entity_type}:{entity_id}"


def _select_for_update(session: Session, entity_type: str, entity_id: UUID) -> bool:
    found = session.execute(
        select(ExternalRef.id)
        .where(
            ExternalRef.system == ERP,
            ExternalRef.target_id == DEFAULT_TARGET_ID,
            ExternalRef.entity_type == entity_type,
            ExternalRef.entity_id == entity_id,
        )
        .with_for_update()
    ).first()
    return found is not None


def lock_mapping(session: Session, entity_type: str, entity_id: UUID) -> None:
    """한 대상(기업, 종류, id)의 매핑 쓰기 잠금. 매핑을 쓰는 두 경로(마스터 단위 `master_mappings.load_for_update`,
    요청 단위 `requests.update_mappings`)가 **이 함수 하나**를 쓴다(P7-BE-1 M2 — 첫 등록이 두 경로에서 겹쳐도 직렬화).

    매핑 행이 있으면 `external_ref FOR UPDATE`. 없으면(첫 등록) 기업 + `erp-mapping:<종류>:<id>` 트랜잭션 어드바이저리
    잠금을 잡고 행을 **다시** `FOR UPDATE`로 찾는다 — 기다리는 동안 다른 쪽이 첫 등록을 커밋했으면 그 행을 잠근다
    (그 뒤 행을 고치는 쪽은 행 잠금으로 기다린다). 판정은 잠근 **뒤에** 다시 읽은 값으로 한다.
    `external_ref` 행 잠금과 어드바이저리 잠금은 전역 잠금 순서(rules §3.1)·추적기 밖이다(rules §3.2 v1.0.33). 요청 단위
    경로는 `integration_request FOR UPDATE` 뒤에 잡고, 마스터 단위 경로는 다른 행을 잠그지 않는다 — 순서가 거꾸로인
    경로는 없다. 여러 대상은 `lock_changes`가 (종류, id) 순서로 잡는다."""
    if _select_for_update(session, entity_type, entity_id):
        return
    tenant_sql(
        session,
        "SELECT pg_advisory_xact_lock(hashtextextended(CAST(:company_id AS text) || :key, 0))",
        {"key": _lock_key(entity_type, entity_id)},
    )
    _select_for_update(session, entity_type, entity_id)


def lock_changes(session: Session, changes: Sequence[MappingChange]) -> bool:
    """`changes`의 대상 매핑을 (종류, id) 순서로 잠그고(`lock_mapping`) 잠그기 전·뒤 값을 비교한다. 기다리는 동안 다른
    쪽이 같은 대상을 등록·정정해 커밋했으면 False(요청 단위 정정은 412 — 본 적 없는 값을 덮어쓰지 않는다)."""
    before = existing(session, changes)
    for entity_type, entity_id in sorted({(c.entity_type, c.entity_id) for c in changes}):
        lock_mapping(session, entity_type, entity_id)
    return existing(session, changes) == before


_UPSERT = (
    "INSERT INTO external_ref (id, company_id, created_at, updated_at, created_by, updated_by, "
    "system, target_id, entity_type, entity_id, external_id, external_uom, linked_at, linked_by) "
    "VALUES (:id, :company_id, :now, :now, :actor, :actor, :system, :target_id, :entity_type, "
    ":entity_id, :external_id, :external_uom, :now, :actor) "
    "ON CONFLICT (company_id, system, target_id, entity_type, entity_id) DO UPDATE SET "
    "external_id = EXCLUDED.external_id, external_uom = EXCLUDED.external_uom, "
    "linked_at = EXCLUDED.linked_at, linked_by = EXCLUDED.linked_by, "
    "updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by, "
    "version = external_ref.version + 1 "
    "WHERE (external_ref.external_id, external_ref.external_uom) "
    "IS DISTINCT FROM (EXCLUDED.external_id, EXCLUDED.external_uom) "
    "RETURNING id"
)


#: `UNIQUE(company_id, system, target_id, entity_type, external_id)` — 같은 ERP ID는 한 대상에만
EXTERNAL_ID_CONSTRAINT = "uq_external_ref_external_id"


class ExternalIdTaken(Exception):
    """사전 확인(`duplicate_errors`)을 지난 뒤 `EXTERNAL_ID_CONSTRAINT` 위반 — 서로 다른 대상이 같은 ERP ID로 동시에
    첫 등록·정정해 먼저 커밋된 쪽이 이겼다. 부르는 쪽이 기존 중복 응답과 같은 422(`error`)로 바꾼다."""

    def __init__(self, error: tuple[str, str, str]) -> None:
        super().__init__(error[2])
        self.error = error


def upsert(session: Session, change: MappingChange, *, now: datetime, actor: UUID) -> UUID | None:
    """한 문장으로 등록·정정하고 행 id를 돌려준다. `external_ref`를 쓰는 **유일한** 곳이다(요청 단위·마스터 단위 정정
    공용, Worker는 읽기만). 등록은 `version` 1(열 기본값), 정정은 값(ERP ID·단위)이 바뀔 때만 행을 고치고 `version` +1
    (`If-Match` 대상, 0025). 값이 같으면 행을 쓰지 않고 None — 수정 시각·수정자·연결 시각·`version` 그대로
    (P7-BE-1 M3).

    대상 잠금(`lock_mapping`)은 대상마다라 **다른 대상**이 같은 ERP ID를 동시에 쓰면 둘 다 사전 확인을 지난다.
    뒤쪽 삽입은 `EXTERNAL_ID_CONSTRAINT`에서 앞쪽 커밋을 기다렸다가 위반한다 — 저장점 안에서 실행해
    `ExternalIdTaken`(기존 중복과 같은 422)으로 바꾼다. 다른 무결성 위반은 그대로 올린다."""
    try:
        with session.begin_nested():
            row_id: UUID | None = tenant_sql(
                session,
                _UPSERT,
                {
                    "id": new_id(),
                    "now": now,
                    "actor": actor,
                    "system": ERP,
                    "target_id": DEFAULT_TARGET_ID,
                    "entity_type": change.entity_type,
                    "entity_id": change.entity_id,
                    "external_id": change.external_id,
                    "external_uom": change.external_uom,
                },
            ).scalar_one_or_none()
    except IntegrityError as exc:
        orig = exc.orig
        constraint = getattr(getattr(orig, "diag", None), "constraint_name", None)
        if getattr(orig, "sqlstate", None) == "23505" and constraint == EXTERNAL_ID_CONSTRAINT:
            raise ExternalIdTaken(_duplicate_error(change)) from exc
        raise
    return row_id


# ---------------------------------------------------------------- 정정 규칙 (요청 단위·마스터 단위 공용)


def duplicate_errors(
    session: Session, changes: Sequence[MappingChange]
) -> list[tuple[str, str, str]]:
    """같은 ERP ID가 다른 CRM 엔터티에 이미 연결됐거나 이번 변경 묶음 안에서 겹치면 422 필드 오류 목록
    (`EXTERNAL_ID_ALREADY_LINKED`, `UNIQUE(…, external_id)` 사전 확인)."""
    errors: list[tuple[str, str, str]] = []
    for entity_type in (CUSTOMER, PRODUCT):
        typed = [c for c in changes if c.entity_type == entity_type]
        owners = owners_of_external_ids(session, entity_type, [c.external_id for c in typed])
        claimed: dict[str, UUID] = {}
        for change in typed:
            owner = owners.get(change.external_id)
            other = claimed.setdefault(change.external_id, change.entity_id)
            if (owner is not None and owner != change.entity_id) or other != change.entity_id:
                errors.append(_duplicate_error(change))
    return errors


def _duplicate_error(change: MappingChange) -> tuple[str, str, str]:
    noun = "고객" if change.entity_type == CUSTOMER else "품목"
    return (
        change.field,
        EXTERNAL_ID_ALREADY_LINKED,
        f"이 ERP ID는 다른 {noun}에 이미 연결되어 있습니다.",
    )


def apply_changes(
    session: Session,
    changes: Sequence[MappingChange],
    *,
    now: datetime,
    actor: UUID,
    request_ref: str,
) -> None:
    """등록·정정 + 감사 `integration.mapping.update`(바뀐 값만). 값이 같은 대상은 행도 감사도 쓰지 않는다(P7-BE-1 M3).
    부르기 전에 대상을 잠가야 한다(`lock_mapping`·`lock_changes`) — 여기서 읽는 변경 전 값이 잠근 뒤의 값이다.

    쓰는 순서는 본문 순서가 아니라 (종류, ERP ID)다. 다른 대상들이 같은 ERP ID 여럿을 엇갈린 순서로 쓰면 각자 첫 행을
    쓴 뒤 `UNIQUE(…, external_id)` 삽입 대기로 서로를 기다려 교착(40P01)이 되기 때문이다. 정렬하면 같은 ID부터 써서
    뒤쪽이 기다렸다가 `ExternalIdTaken`(기존 중복 422)이 된다. 대상 잠금((종류, id) 순, `lock_changes`)은 모두 이보다
    먼저 잡으므로 대상 잠금을 기다리는 쪽이 삽입을 쥐고 있는 경우는 없다. 지금 다른 대상에 연결된 ID는 사전 확인
    (`duplicate_errors`)이 막으므로 삽입이 기다리는 상대는 같은 단계(새 값 쓰기)의 다른 요청뿐이다."""
    before = existing(session, changes)
    for change in sorted(changes, key=lambda c: (c.entity_type, c.external_id)):
        row_id = upsert(session, change, now=now, actor=actor)
        if row_id is None:
            continue
        old = before.get((change.entity_type, change.entity_id))
        diff: dict[str, tuple[Any, Any]] = {}
        if old is None or old[0] != change.external_id:
            diff["external_id"] = (old[0] if old else None, change.external_id)
        if change.entity_type == PRODUCT and (old is None or old[1] != change.external_uom):
            diff["external_uom"] = (old[1] if old else None, change.external_uom)
        if diff:
            record_audit(
                session,
                "integration.mapping.update",
                entity_id=row_id,
                changes=diff,
                context=AuditContext(
                    request_ref=request_ref,
                    extra={
                        "entityType": change.entity_type,
                        "entityId": str(change.entity_id),
                    },
                ),
            )
