"""고객·품목 마스터 단위 ERP 매핑 목록·정정 (P6, integration-contract §5.3 보충, data-model §3.4).

- 목록: 고객 또는 품목 마스터(`customer.public.mapping_targets`·`catalog.public.mapping_targets`)를 `external_ref`(ERP,
  `target_id = default`)와 LEFT JOIN한다. 매핑이 없는 마스터도 나온다(`UNMAPPED`). 행 범위는 기업 전체(연동 운영자는
  COMPANY, 소유자 없음) — 마스터 이름·번호는 연동 요청 화면에서 이미 보는 값이다.
- 정정: 요청 단위 `PUT /integration/requests/{id}/mappings`와 **같은 규칙·감사**(`mappings.duplicate_errors`·
  `mappings.apply_changes`: 중복 ERP ID 422 `EXTERNAL_ID_ALREADY_LINKED`, 감사 `integration.mapping.update`)를 쓴다.
  요청 행·상업 스냅샷은 건드리지 않는다. 대기·조치 필요 요청의 다음 전달은 매핑을 새로 읽는다(`mappings.resolve`).
- 낙관적 동시성: `external_ref`에 `version` 컬럼이 없다(마이그레이션 없이). `If-Match`에는 마지막 변경 시각에서
  (`updated_at`) 만든 정수를 쓴다(`mapping_version`, 매핑 없음 = 0). 변경은 대상 행 `FOR UPDATE`
  (없으면 (기업, 대상) 어드바이저리 잠금) 아래에서 비교·쓰므로 동시 정정은 412다.
"""

from __future__ import annotations

import zlib
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID

from fastapi import Request
from sqlalchemy import ColumnElement, Select, and_, or_, select
from sqlalchemy.orm import Session

from chz_crm.modules.catalog import public as catalog
from chz_crm.modules.customer import public as customer
from chz_crm.modules.iam import public as iam
from chz_crm.modules.integration.application import mappings
from chz_crm.modules.integration.application.access import allowed
from chz_crm.modules.integration.application.dto import (
    MappingDetail,
    MappingItem,
    MappingUpdateIn,
)
from chz_crm.modules.integration.application.requests import validation_errors
from chz_crm.modules.integration.infrastructure.models import ExternalRef
from chz_crm.shared.api_model import AvailableAction, UserRef
from chz_crm.shared.errors import ApiError, FieldError
from chz_crm.shared.listing import FieldType, FilterField, ListQuery, ListSpec, SortField
from chz_crm.shared.sql import tenant_sql

CUSTOMER = mappings.CUSTOMER
PRODUCT = mappings.PRODUCT
TARGET_TYPES = (CUSTOMER, PRODUCT)
UPDATE_MAPPING = "update-mapping"
MAPPING_STATES = ("MAPPED", "UNMAPPED")

_EPOCH = datetime(2000, 1, 1, tzinfo=UTC)
_MILLISECOND = timedelta(milliseconds=1)
_VERSION_SPAN = 2**31 - 2


def mapping_version(updated_at: datetime | None, erp_id: str | None, erp_uom: str | None) -> int:
    """`If-Match`용 정수 버전. 매핑 없음 = 0. 있으면 마지막 변경 시각(밀리초)과 값(ERP ID·단위)에서 만든
    1 이상 `2^31-1` 이하의 값 — 같은 밀리초에 값이 바뀌어도 버전이 달라진다."""
    if updated_at is None:
        return 0
    millis = (updated_at - _EPOCH) // _MILLISECOND
    content = zlib.crc32(f"{erp_id}\x00{erp_uom or ''}".encode())
    return 1 + (millis + content) % _VERSION_SPAN


# ---------------------------------------------------------------- 목록


@dataclass(frozen=True)
class _Target:
    entity_type: str
    targets: Any  # 마스터 행 서브쿼리(열: id·number·name·status)
    spec: ListSpec
    statuses: tuple[str, ...]


def _join(targets: Any, entity_type: str) -> Select[Any]:
    ref = ExternalRef
    return (
        select(
            targets.c.id,
            targets.c.number,
            targets.c.name,
            targets.c.status,
            ref.external_id.label("erp_id"),
            ref.external_uom.label("erp_uom"),
            ref.updated_at.label("mapping_updated_at"),
            ref.updated_by.label("mapping_updated_by"),
        )
        .select_from(targets)
        .outerjoin(
            ref,
            and_(
                ref.system == mappings.ERP,
                ref.target_id == mappings.DEFAULT_TARGET_ID,
                ref.entity_type == entity_type,
                ref.entity_id == targets.c.id,
            ),
        )
    )


def _like(q: str) -> str:
    escaped = q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _build(entity_type: str, targets: Any, statuses: tuple[str, ...]) -> _Target:
    ref = ExternalRef

    def search(q: str) -> ColumnElement[bool]:
        like = _like(q)
        return or_(
            targets.c.number.ilike(like, escape="\\"),
            targets.c.name.ilike(like, escape="\\"),
            ref.external_id.ilike(like, escape="\\"),
        )

    spec = ListSpec(
        id_column=targets.c.id,
        filters={
            "status": FilterField(targets.c.status, FieldType.ENUM, choices=statuses),
        },
        sorts={
            "number": SortField(targets.c.number, FieldType.STRING),
            "name": SortField(targets.c.name, FieldType.STRING),
            "erpId": SortField(ref.external_id, FieldType.STRING, nullable=True),
            "mappingUpdatedAt": SortField(ref.updated_at, FieldType.DATETIME, nullable=True),
        },
        default_sort=("number",),
        search=search,
        extra_params={
            "mappingStatus": "매핑 상태 `MAPPED|UNMAPPED`. 없으면 전체.",
        },
    )
    return _Target(entity_type, targets, spec, statuses)


_CUSTOMER_TARGET = _build(
    CUSTOMER, customer.mapping_targets().subquery("t"), ("ACTIVE", "ARCHIVED")
)
_PRODUCT_TARGET = _build(PRODUCT, catalog.mapping_targets().subquery("t"), ("ACTIVE", "INACTIVE"))
_TARGETS = {CUSTOMER: _CUSTOMER_TARGET, PRODUCT: _PRODUCT_TARGET}

#: OpenAPI 광고용(고객 선언 + `targetType`). 품목의 `status` 선택지는 `ACTIVE|INACTIVE`다.
LIST_PARAM_DESCRIPTION = (
    "대상 종류 `targetType`(필수 `CUSTOMER|PRODUCT`), 검색 `q`(번호·이름·ERP ID), "
    "필터 `status`(고객 `ACTIVE|ARCHIVED`, "
    "품목 `ACTIVE|INACTIVE`)·`mappingStatus`(`MAPPED|UNMAPPED`), 정렬 `number|name|erpId|mappingUpdatedAt`."
)


def _bad_filter(name: str, message: str) -> ApiError:
    return ApiError(
        400,
        "INVALID_FILTER",
        "Bad Request",
        errors=[FieldError(field=name, code="INVALID_FILTER_VALUE", message=message)],
    )


def openapi_extra() -> dict[str, Any]:
    extra = _CUSTOMER_TARGET.spec.openapi_extra()
    params: list[dict[str, Any]] = [
        {
            "name": "targetType",
            "in": "query",
            "required": True,
            "description": "대상 종류",
            "schema": {"type": "string", "enum": list(TARGET_TYPES)},
        }
    ]
    for p in extra["parameters"]:
        if p["name"] == "mappingStatus":
            p = {**p, "schema": {"type": "string", "enum": list(MAPPING_STATES)}}
        if p["name"] == "status":
            p = {**p, "schema": {"type": "array", "items": {"type": "string"}}}
        params.append(p)
    extra["parameters"] = params
    return extra


def parse_request(request: Request) -> tuple[str, ListQuery]:
    """FastAPI 의존성: `targetType`(필수)을 떼어 그 대상의 `ListSpec`으로 해석한다."""
    items = list(request.query_params.multi_items())
    types = [v for k, v in items if k == "targetType"]
    if len(types) != 1 or types[0] not in TARGET_TYPES:
        raise _bad_filter("targetType", "CUSTOMER 또는 PRODUCT 중 하나를 한 번만 보내야 합니다.")
    rest = [(k, v) for k, v in items if k != "targetType"]
    return types[0], _TARGETS[types[0]].spec.parse(rest)


def _mapping_state_clause(query: ListQuery) -> ColumnElement[bool] | None:
    raw = query.extras.get("mappingStatus")
    if raw is None:
        return None
    if raw not in MAPPING_STATES:
        raise _bad_filter("mappingStatus", "MAPPED 또는 UNMAPPED 중 하나여야 합니다.")
    return ExternalRef.id.is_not(None) if raw == "MAPPED" else ExternalRef.id.is_(None)


def list_mappings(
    session: Session, entity_type: str, query: ListQuery
) -> tuple[list[MappingItem], int]:
    target = _TARGETS[entity_type]
    stmt = _join(target.targets, entity_type)
    clause = _mapping_state_clause(query)
    if clause is not None:
        stmt = stmt.where(clause)
    filtered = query.where(stmt)
    from sqlalchemy import func

    total = session.scalar(select(func.count()).select_from(filtered.order_by(None).subquery()))
    page = query.order(filtered).limit(query.page_size).offset((query.page - 1) * query.page_size)
    rows = session.execute(page).all()
    return _items(session, entity_type, rows), int(total or 0)


def _items(session: Session, entity_type: str, rows: Sequence[Any]) -> list[MappingItem]:
    editors = [r.mapping_updated_by for r in rows if r.mapping_updated_by is not None]
    names = (
        iam.member_display_names(
            session, company_id=_company(session), user_ids=list(dict.fromkeys(editors))
        )
        if editors
        else {}
    )
    return [
        MappingItem(
            target_type=cast("Any", entity_type),
            id=r.id,
            number=r.number,
            name=r.name,
            status=r.status,
            mapping_status="MAPPED" if r.erp_id is not None else "UNMAPPED",
            erp_id=r.erp_id,
            erp_uom=r.erp_uom if entity_type == PRODUCT else None,
            mapping_updated_at=r.mapping_updated_at,
            mapping_updated_by=(
                UserRef(id=r.mapping_updated_by, name=names.get(r.mapping_updated_by))
                if r.mapping_updated_by is not None
                else None
            ),
            version=mapping_version(r.mapping_updated_at, r.erp_id, r.erp_uom),
        )
        for r in rows
    ]


def _company(session: Session) -> UUID:
    from chz_crm.shared.tenancy import require_tenant

    return require_tenant(session).company_id


# ---------------------------------------------------------------- 정정


def _lock_key(entity_type: str, entity_id: UUID) -> str:
    return f"erp-mapping:{entity_type}:{entity_id}"


def load_for_update(session: Session, entity_type: str, entity_id: UUID) -> MappingItem:
    """대상 마스터(없음·다른 기업 = 404)와 현재 매핑을 읽고 잠근다(행이 있으면 `FOR UPDATE`, 없으면 어드바이저리)."""
    target = _TARGETS[entity_type]
    if (
        session.execute(select(target.targets.c.id).where(target.targets.c.id == entity_id)).first()
        is None
    ):
        raise ApiError(404, "NOT_FOUND", "Not Found")
    locked = session.execute(
        select(ExternalRef.id)
        .where(
            ExternalRef.system == mappings.ERP,
            ExternalRef.target_id == mappings.DEFAULT_TARGET_ID,
            ExternalRef.entity_type == entity_type,
            ExternalRef.entity_id == entity_id,
        )
        .with_for_update()
    ).first()
    if locked is None:
        tenant_sql(
            session,
            "SELECT pg_advisory_xact_lock(hashtextextended(CAST(:company_id AS text) || :key, 0))",
            {"key": _lock_key(entity_type, entity_id)},
        )
    return get_item(session, entity_type, entity_id)


def get_item(session: Session, entity_type: str, entity_id: UUID) -> MappingItem:
    target = _TARGETS[entity_type]
    rows = session.execute(
        _join(target.targets, entity_type).where(target.targets.c.id == entity_id)
    ).all()
    if not rows:
        raise ApiError(404, "NOT_FOUND", "Not Found")
    return _items(session, entity_type, rows)[0]


def update_mapping(
    session: Session,
    entity_type: str,
    entity_id: UUID,
    body: MappingUpdateIn,
    *,
    now: datetime,
    actor: UUID,
) -> MappingItem:
    if not body.erp_id.strip():
        raise validation_errors([("erpId", "REQUIRED", "ERP ID를 입력해 주세요.")])
    erp_uom = (body.erp_uom or "").strip() or None
    if entity_type == CUSTOMER and body.erp_uom is not None:
        raise validation_errors([("erpUom", "INVALID_VALUE", "고객 매핑에는 단위가 없습니다.")])
    change = mappings.MappingChange(entity_type, entity_id, body.erp_id.strip(), erp_uom, "erpId")
    errors = mappings.duplicate_errors(session, [change])
    if errors:
        raise validation_errors(errors)
    mappings.apply_changes(
        session,
        [change],
        now=now,
        actor=actor,
        request_ref=f"integration_mapping:{entity_type}:{entity_id}",
    )
    session.flush()
    return get_item(session, entity_type, entity_id)


def detail(authorization: iam.Authorization, item: MappingItem) -> MappingDetail:
    actions: list[AvailableAction] = []
    if allowed(authorization, "integration.mapping.manage"):
        actions.append(AvailableAction(action=UPDATE_MAPPING, enabled=True, reason_code=None))
    return MappingDetail(**item.model_dump(), available_actions=actions)
