"""파이프라인 단계 관리 서비스 (P6 BE-B1·B2, docs/project/tasks/P6-roles-stages.md B-1~B-9).

권한은 `admin.pipeline.manage`(호출자 = 명령 실행기의 권한 단계). 대상은 기업의 기본 파이프라인 하나.

**잠금·검사 순서 (B-7, rules §3.1 `… → opportunity → pipeline → …`)**
1. 데이터 범위: `pipeline FOR UPDATE`(`lock_view`) → 잠근 뒤 단계 전체를 새로 읽는다 → 대상 단계(없음·다른 기업 404).
2. If-Match = `pipeline.version`(실행기, 428/412).
3. 규칙(409) → 입력 검증(422) → 변경 → `pipeline.version` + 1 → 감사.
- 열린 기회 건수는 `pipeline` 잠금 **뒤의 새 문장**으로 센다(READ COMMITTED). 기회 쪽 명령이 `pipeline FOR SHARE`를
  잡으므로, 먼저 커밋된 이동은 건수에 보이고 늦은 이동은 이 트랜잭션이 끝난 뒤 꺼진 단계를 읽고 거부된다.
- 단계 설정 변경은 `opportunity`를 잠그지 않고 세기만 한다(교착 없음, B-7 "교착 없음").
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from chz_crm.modules.iam import public as iam
from chz_crm.modules.sales.application import stages as stage_repo
from chz_crm.modules.sales.application.pipeline_admin_dto import (
    AdminPipelineOut,
    AdminPipelineStageOut,
)
from chz_crm.modules.sales.domain import stage_rules as rules
from chz_crm.modules.sales.infrastructure.models import Pipeline, PipelineStage
from chz_crm.modules.sales.infrastructure.opportunity_models import Opportunity
from chz_crm.shared.api_model import AvailableAction
from chz_crm.shared.audit import record_audit
from chz_crm.shared.errors import ApiError, FieldError
from chz_crm.shared.model import new_id

OPEN = "OPEN"


@dataclass
class PipelineView:
    pipeline: Pipeline
    stages: list[PipelineStage]
    counts: dict[UUID, int] = field(default_factory=dict)

    def stage(self, stage_id: UUID) -> PipelineStage:
        for s in self.stages:
            if s.id == stage_id:
                return s
        raise iam.not_found()


# ---------------------------------------------------------------- 오류


def _to_api_error(exc: rules.StageRuleViolation) -> ApiError:
    if exc.field is not None:
        return ApiError(
            422,
            "VALIDATION_ERROR",
            "Validation failed",
            detail="1개 항목을 확인해 주세요.",
            errors=[FieldError(field=exc.field, code=exc.code, message=exc.message)],
            next_action="FIX_FIELDS",
        )
    if exc.code == rules.INVALID_STATE_TRANSITION:
        return ApiError(409, exc.code, "Conflict", detail=exc.message, next_action="RELOAD")
    extensions = (
        {"openOpportunityCount": exc.open_opportunity_count}
        if exc.open_opportunity_count is not None
        else None
    )
    return ApiError(409, exc.code, "Conflict", detail=exc.message, extensions=extensions)


def _apply(check: Any) -> Any:
    try:
        return check()
    except rules.StageRuleViolation as exc:
        raise _to_api_error(exc) from None


# ---------------------------------------------------------------- 조회


def _open_counts(session: Session, pipeline_id: UUID) -> dict[UUID, int]:
    """단계별 열린 기회 수 — 기업 전체(자동 기업 필터만, 조회 권한 범위 없음, B-3)."""
    rows = session.execute(
        select(Opportunity.stage_id, func.count())
        .where(Opportunity.pipeline_id == pipeline_id, Opportunity.status == OPEN)
        .group_by(Opportunity.stage_id)
    ).all()
    return {stage_id: int(n) for stage_id, n in rows}


def get_view(session: Session) -> PipelineView:
    pipeline = stage_repo.default_pipeline(session)
    stages = stage_repo.pipeline_stages(session, pipeline.id)
    return PipelineView(pipeline, stages, _open_counts(session, pipeline.id))


def lock_view(session: Session) -> PipelineView:
    """`pipeline FOR UPDATE` → 단계 전체와 열린 기회 건수를 잠근 뒤 새로 읽는다."""
    pipeline = stage_repo.lock_pipeline_for_change(session)
    stages = stage_repo.pipeline_stages(session, pipeline.id, fresh=True)
    return PipelineView(pipeline, stages, _open_counts(session, pipeline.id))


def _state(stage: PipelineStage) -> rules.StageState:
    return rules.StageState(
        id=stage.id,
        stage_key=stage.stage_key,
        category=stage.category,
        sort_order=stage.sort_order,
        allows_quote_send=stage.allows_quote_send,
        is_active=stage.is_active,
        label=stage.label,
    )


def _states(view: PipelineView) -> list[rules.StageState]:
    return [_state(s) for s in view.stages]


def _actions(view: PipelineView, stage: PipelineStage) -> list[AvailableAction]:
    states = _states(view)
    state = _state(stage)
    count = view.counts.get(stage.id, 0)
    out = [AvailableAction(action="update", enabled=True, reason_code=None)]
    for action, block in (
        ("deactivate", rules.deactivate_block(states, state, count)),
        ("reactivate", rules.reactivate_block(state)),
    ):
        out.append(
            AvailableAction(
                action=action,
                enabled=block is None,
                reason_code=block[0] if block is not None else None,
            )
        )
    return out


def present(view: PipelineView) -> AdminPipelineOut:
    stages = sorted(view.stages, key=lambda s: (s.sort_order, s.stage_key))
    return AdminPipelineOut(
        id=view.pipeline.id,
        name=view.pipeline.name,
        version=view.pipeline.version,
        stages=[
            AdminPipelineStageOut(
                id=s.id,
                stage_key=s.stage_key,
                label=s.label,
                category=s.category,
                sort_order=s.sort_order,
                allows_quote_send=s.allows_quote_send,
                is_active=s.is_active,
                open_opportunity_count=view.counts.get(s.id, 0),
                available_actions=_actions(view, s),
            )
            for s in stages
        ],
    )


# ---------------------------------------------------------------- 변경 공통


def _touch(session: Session, view: PipelineView) -> None:
    """단계만 바뀌어도 `pipeline.version`이 오르게 파이프라인 행을 갱신 대상으로 표시한다(B-7)."""
    view.pipeline.updated_at = view.pipeline.updated_at
    flag_modified(view.pipeline, "updated_at")
    session.flush()


def _open_in_order(view: PipelineView) -> list[PipelineStage]:
    return [
        s
        for s in sorted(view.stages, key=lambda s: (s.sort_order, s.stage_key))
        if s.category == OPEN
    ]


def _apply_order(view: PipelineView, open_ids: Sequence[UUID]) -> bool:
    """진행 단계를 `open_ids` 순서로 10, 20…, 성공·실패를 그 뒤에. 바뀐 값이 있으면 True."""
    closed = [_state(s) for s in view.stages if s.category != OPEN]
    numbers = rules.renumber(open_ids, closed)
    changed = False
    for s in view.stages:
        new = numbers[s.id]
        if s.sort_order != new:
            s.sort_order = new
            changed = True
    return changed


# ---------------------------------------------------------------- 행위


def create_stage(
    session: Session, view: PipelineView, *, label: str, allows_quote_send: bool
) -> PipelineStage:
    """진행 단계 추가(B-1): `CUSTOM_<n>`, 진행 단계 맨 뒤, 성공·실패는 그 뒤로 다시 매긴다."""
    value = _apply(lambda: rules.check_label(_states(view), label, stage_id=None))
    order = [s.id for s in _open_in_order(view)]
    stage = PipelineStage(
        id=new_id(),
        pipeline_id=view.pipeline.id,
        stage_key=rules.next_custom_key(s.stage_key for s in view.stages),
        label=value,
        sort_order=0,  # 아래 _apply_order가 매긴다(삽입 전)
        category=OPEN,
        allows_quote_send=allows_quote_send,
        is_active=True,
    )
    view.stages.append(stage)
    _apply_order(view, [*order, stage.id])
    session.add(stage)
    session.flush()
    _touch(session, view)
    record_audit(session, "pipeline_stage.create", stage)
    return stage


def update_stage(
    session: Session, view: PipelineView, stage: PipelineStage, changes: dict[str, Any]
) -> bool:
    """표시명·견적 발송 수정(B-1·B-2·B-5). 409 규칙 → 422 표시명 순서. 바뀐 것이 없으면 False(버전·감사 그대로)."""
    states = _states(view)
    wanted_send = changes.get("allows_quote_send")
    _apply(lambda: rules.check_update(states, _state(stage), allows_quote_send=wanted_send))
    new_label = None
    if "label" in changes:
        new_label = _apply(lambda: rules.check_label(states, changes["label"], stage_id=stage.id))
    changed = False
    if new_label is not None and new_label != stage.label:
        stage.label = new_label
        changed = True
    if wanted_send is not None and wanted_send != stage.allows_quote_send:
        stage.allows_quote_send = wanted_send
        changed = True
    if changed:
        session.flush()
        _touch(session, view)
        record_audit(session, "pipeline_stage.update", stage)
    return changed


def reorder(session: Session, view: PipelineView, stage_ids: Sequence[UUID]) -> bool:
    """진행 단계 전체의 순서 저장(B-8). 같은 순서·같은 값이면 False(버전·감사 그대로)."""
    _apply(lambda: rules.check_order(_states(view), stage_ids))
    before = [s.stage_key for s in _open_in_order(view)]
    if not _apply_order(view, stage_ids):
        return False
    session.flush()
    after = [s.stage_key for s in _open_in_order(view)]
    _touch(session, view)
    record_audit(
        session,
        "pipeline.reorder_stages",
        entity_id=view.pipeline.id,
        changes={"stageOrder": (before, after)},
    )
    return True


def deactivate(session: Session, view: PipelineView, stage: PipelineStage) -> None:
    """비활성화(B-1·B-3·B-4). 열린 기회 건수는 `lock_view`가 잠근 뒤 센 값이다."""
    count = view.counts.get(stage.id, 0)
    _apply(lambda: rules.check_deactivate(_states(view), _state(stage), count))
    stage.is_active = False
    session.flush()
    _touch(session, view)
    record_audit(session, "pipeline_stage.deactivate", stage)


def reactivate(session: Session, view: PipelineView, stage: PipelineStage) -> None:
    _apply(lambda: rules.check_reactivate(_states(view), _state(stage)))
    stage.is_active = True
    session.flush()
    _touch(session, view)
    record_audit(session, "pipeline_stage.reactivate", stage)
