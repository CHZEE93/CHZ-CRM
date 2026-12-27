"""sales 모델 (F-08: 파이프라인·단계, data-model §3.2). 영업기회는 `opportunity_models`(V3).

P6 단계 관리(docs/project/tasks/P6-roles-stages.md B-1·B-7·B-9):
- 단계 설정 전체의 동시성은 `pipeline.version` 하나로 묶는다(`If-Match`). `pipeline_stage`에는 버전이 없다.
- `stage_key`는 기본 키 5개 또는 시스템이 만드는 `CUSTOM_<n>`(n은 양의 정수, 다시 쓰지 않는다).
- 성공·실패 단계는 항상 활성이고 견적 발송은 꺼져 있다(CHECK).
"""

from __future__ import annotations

from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Index,
    Integer,
    String,
    UniqueConstraint,
    Uuid,
)
from sqlalchemy.orm import Mapped, mapped_column

from chz_crm.shared.db import Base
from chz_crm.shared.model import CompanyScoped, Versioned, company_fk

#: 시드가 만드는 기본 단계 키(ADR-007). 로직은 `category`·`allows_quote_send`에 건다 — 키·표시명에 걸지 않는다.
STAGE_KEYS = ("QUALIFICATION", "PROPOSAL", "NEGOTIATION", "WON", "LOST")
#: 관리자가 추가한 진행 단계의 키 접두사(`CUSTOM_<n>`, P6 B-1)
CUSTOM_STAGE_PREFIX = "CUSTOM_"
STAGE_CATEGORIES = ("OPEN", "WON", "LOST")


class Pipeline(CompanyScoped, Versioned, Base):
    """`version`은 단계 설정 전체의 버전이다 — 단계 추가·수정·순서·비활성화·재활성화마다 1 오른다(P6 B-7)."""

    __tablename__ = "pipeline"
    __company_table_args__ = (UniqueConstraint("company_id", "name"),)

    name: Mapped[str] = mapped_column(String(100), nullable=False)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


class PipelineStage(CompanyScoped, Base):
    __tablename__ = "pipeline_stage"
    __company_table_args__ = (
        company_fk("pipeline_id", "pipeline"),
        UniqueConstraint("company_id", "pipeline_id", "stage_key"),
        # opportunity (company_id, stage_id, status) 복합 FK 대상 (V-20, rules §10. V3 0014)
        UniqueConstraint("company_id", "id", "category"),
        CheckConstraint(
            "stage_key IN ('QUALIFICATION', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST') "
            "OR stage_key ~ '^CUSTOM_[1-9][0-9]*$'",
            name="stage_key",
        ),
        CheckConstraint("category IN ('OPEN', 'WON', 'LOST')", name="category"),
        # 단계 키와 범주의 일치 (V-20): WON·LOST 키는 같은 이름의 범주, 나머지는 OPEN
        CheckConstraint(
            "category = CASE WHEN stage_key IN ('WON', 'LOST') THEN stage_key ELSE 'OPEN' END",
            name="category_matches_key",
        ),
        # 성공·실패 단계는 항상 활성, 견적 발송 꺼짐 (P6 B-2·B-9)
        CheckConstraint(
            "category = 'OPEN' OR (is_active AND NOT allows_quote_send)",
            name="closed_stage_fixed",
        ),
    )

    pipeline_id: Mapped[UUID] = mapped_column(Uuid, nullable=False)
    stage_key: Mapped[str] = mapped_column(String(20), nullable=False)
    label: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False)
    category: Mapped[str] = mapped_column(String(10), nullable=False)
    #: 견적 발송은 이 플래그가 true인 단계에서만 (DE 화면 규칙 4)
    allows_quote_send: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)


# 기업당 기본 파이프라인은 하나 (부분 유일 인덱스. `company_id` 선두)
Index(
    "uq_pipeline_company_id_default",
    Pipeline.company_id,
    unique=True,
    postgresql_where=Pipeline.is_default,
)
