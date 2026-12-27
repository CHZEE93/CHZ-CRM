"""기본 파이프라인 단계 조회와 단계 설정 잠금 (단일 파이프라인, ADR-007, P6 B-7).

**잠금 규칙 (rules §3.1 `… → opportunity → pipeline → quotation → …`, P6 B-7):**
- 단계 설정 변경(추가·수정·순서·비활성화·재활성화): `pipeline FOR UPDATE`(`lock_pipeline_for_change`) → 단계 전체를
  **새로 읽고** 열린 기회 건수·최소 조건을 잠근 뒤의 새 문장으로 확인한다(READ COMMITTED).
- 기회를 진행 단계에 놓는 명령(생성·Lead 전환·단계 이동·재개): `pipeline FOR SHARE`(`lock_pipeline_for_placement`)를
  잡고 **단계를 새로 읽은 뒤** 활성 여부를 판정한다. 기회 명령은 `pipeline`을 갱신하지 않는다(T-1).
- 성공·실패 처리(`lose`·`mark_won`)는 고정 단계로만 가므로 `pipeline`을 잠그지 않는다.
"""

from __future__ import annotations

from collections.abc import Iterable
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from chz_crm.modules.sales.domain.opportunity_rules import OPEN, StageInfo
from chz_crm.modules.sales.infrastructure.models import Pipeline, PipelineStage
from chz_crm.shared.locking import LockMode, lock_row


def default_pipeline(session: Session) -> Pipeline:
    pipeline = session.scalars(
        select(Pipeline).where(Pipeline.is_default.is_(True), Pipeline.is_active.is_(True))
    ).one_or_none()
    if pipeline is None:  # pragma: no cover - 기업 생성 시드(F-08)가 항상 만든다
        raise LookupError("기본 파이프라인이 없다 (provisioning 시드 확인)")
    return pipeline


def _lock_default_pipeline(session: Session, mode: LockMode) -> Pipeline:
    pipeline_id = default_pipeline(session).id
    locked = lock_row(session, Pipeline, pipeline_id, mode)
    if locked is None or not (locked.is_default and locked.is_active):  # pragma: no cover
        raise LookupError("기본 파이프라인을 잠그지 못했다")
    return locked


def lock_pipeline_for_placement(session: Session) -> Pipeline:
    """기회를 진행 단계에 놓기 전: 기본 파이프라인 `FOR SHARE`. 이 뒤의 단계 조회는 `fresh=True`로 한다."""
    return _lock_default_pipeline(session, LockMode.SHARE)


def lock_pipeline_for_change(session: Session) -> Pipeline:
    """단계 설정 변경 전: 기본 파이프라인 `FOR UPDATE`(잠근 뒤 다시 읽은 값 — `version` 포함)."""
    return _lock_default_pipeline(session, LockMode.UPDATE)


def pipeline_stages(
    session: Session, pipeline_id: UUID, *, fresh: bool = False
) -> list[PipelineStage]:
    """파이프라인의 모든 단계(비활성 포함), 정렬 순(`sort_order`, 동률은 키).

    `fresh=True`: 세션에 이미 있는 객체도 DB의 최신 커밋 값으로 덮어 읽는다(잠근 뒤 판정용)."""
    stmt = (
        select(PipelineStage)
        .where(PipelineStage.pipeline_id == pipeline_id)
        .order_by(PipelineStage.sort_order, PipelineStage.stage_key)
    )
    if fresh:
        stmt = stmt.execution_options(populate_existing=True)
    return list(session.scalars(stmt).all())


def stages_by_id(
    session: Session, ids: Iterable[UUID | None], *, fresh: bool = False
) -> dict[UUID, PipelineStage]:
    wanted = sorted({i for i in ids if i is not None})
    if not wanted:
        return {}
    stmt = select(PipelineStage).where(PipelineStage.id.in_(wanted))
    if fresh:
        stmt = stmt.execution_options(populate_existing=True)
    rows = session.scalars(stmt).all()
    return {s.id: s for s in rows}


def info(stage: PipelineStage) -> StageInfo:
    return StageInfo(
        id=stage.id,
        stage_key=stage.stage_key,
        category=stage.category,
        sort_order=stage.sort_order,
        is_active=stage.is_active,
    )


def first_open_stage(session: Session, pipeline_id: UUID, *, fresh: bool = False) -> PipelineStage:
    """새 기회의 시작 단계: 활성 진행 단계 중 첫 번째(화면 §4.3 "시작 단계는 첫 진행 단계")."""
    for stage in pipeline_stages(session, pipeline_id, fresh=fresh):
        if stage.category == OPEN and stage.is_active:
            return stage
    # 최소 조건(활성 진행 단계 1개 이상, P6 B-4)을 단계 설정 변경이 pipeline FOR UPDATE 아래에서 지킨다
    raise LookupError("활성 진행 단계가 없다")  # pragma: no cover


def category_stage(session: Session, pipeline_id: UUID, category: str) -> PipelineStage:
    """종결 단계(WON·LOST). 범주당 하나(고정 키, ADR-007)."""
    stage = session.scalars(
        select(PipelineStage).where(
            PipelineStage.pipeline_id == pipeline_id, PipelineStage.category == category
        )
    ).first()
    if stage is None:  # pragma: no cover
        raise LookupError(f"{category} 단계가 없다")
    return stage
