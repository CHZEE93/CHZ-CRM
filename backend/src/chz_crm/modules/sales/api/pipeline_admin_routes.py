"""파이프라인 단계 관리 API (P6 BE-B1, docs/project/tasks/P6-roles-stages.md B-8, api-conventions §3.3).

- 권한: 모두 `admin.pipeline.manage`(기본 역할표에서는 운영 관리자만).
- 모든 변경은 `If-Match` = **`pipeline.version`**(필수, 428/412)이고 응답은 파이프라인 전체 + 새 `ETag`.
  `Idempotency-Key`는 선택(api §8).
- 명령 검사 순서(실행기): 인증 → CSRF → 전송 멱등 재생 → 권한(403)
  → 범위(`pipeline FOR UPDATE` → 단계 없음·다른 기업 404) → If-Match → 규칙(409) → 입력(422) → 변경·감사.
"""

from __future__ import annotations

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends
from fastapi.responses import Response

from chz_crm.modules.iam import public as iam
from chz_crm.modules.sales.application import pipeline_admin as service
from chz_crm.modules.sales.application.pipeline_admin_dto import (
    AdminPipelineOut,
    StageCreateIn,
    StageOrderIn,
    StagePatchIn,
)
from chz_crm.shared.command import (
    Command,
    CommandContext,
    CommandResult,
    VersionedCommandRunnerDep,
)
from chz_crm.shared.concurrency import versioned_response
from chz_crm.shared.errors import ApiError, FieldError
from chz_crm.shared.openapi import problem_responses
from chz_crm.shared.uow import UnitOfWorkDep

ADMIN_PIPELINE = "/admin/pipeline"
STAGES = f"{ADMIN_PIPELINE}/stages"
PIPELINE_MANAGE = iam.Permission("admin.pipeline.manage")
_CAMEL = {"label": "label", "allows_quote_send": "allowsQuoteSend"}


def _result(
    ctx: CommandContext, *, status: int = 200, stage_id: UUID | None = None
) -> CommandResult:
    view: service.PipelineView = ctx.target[0] if isinstance(ctx.target, tuple) else ctx.target
    return CommandResult(
        service.present(view),
        status=status,
        version=view.pipeline.version,
        location=f"/api/v1{ADMIN_PIPELINE}" if status == 201 else None,
        resource_ref=f"pipeline_stage:{stage_id}" if stage_id is not None else None,
    )


def _invalid(fields: list[str]) -> ApiError:
    return ApiError(
        422,
        "VALIDATION_ERROR",
        "Validation failed",
        detail=f"{len(fields) or 1}개 항목을 확인해 주세요.",
        errors=[
            FieldError(field=f, code="REQUIRED", message="비울 수 없는 필드입니다.") for f in fields
        ]
        or [FieldError(field="", code="REQUIRED", message="바꿀 필드를 하나 이상 보내 주세요.")],
        next_action="FIX_FIELDS",
    )


def build_router() -> APIRouter:
    router = APIRouter(tags=["admin"])

    @router.get(
        ADMIN_PIPELINE, response_model=AdminPipelineOut, responses=problem_responses(401, 403)
    )
    def get_pipeline(
        _auth: Annotated[iam.Authorization, Depends(PIPELINE_MANAGE)], uow: UnitOfWorkDep
    ) -> Response:
        """기본 파이프라인과 단계 전체(비활성 포함, 정렬 순) + `ETag`(= `pipeline.version`).

        단계마다 열린 기회 수(기업 전체, 건수만)와 `availableActions`."""

        def fn(s: Any) -> AdminPipelineOut:
            return service.present(service.get_view(s))

        body = uow.run(fn)
        return versioned_response(body, body.version)

    def _pipeline_scope(ctx: CommandContext) -> None:
        ctx.target = service.lock_view(ctx.session)

    def _stage_scope(stage_id: UUID) -> Any:
        def scope(ctx: CommandContext) -> None:
            view = service.lock_view(ctx.session)
            ctx.target = (view, view.stage(stage_id))  # 없음·다른 기업 = 404

        return scope

    def _version(ctx: CommandContext) -> int:
        view: service.PipelineView = ctx.target[0] if isinstance(ctx.target, tuple) else ctx.target
        return view.pipeline.version

    @router.post(
        STAGES,
        status_code=201,
        response_model=AdminPipelineOut,
        dependencies=[Depends(PIPELINE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 412, 422, 428),
    )
    def create_stage(body: StageCreateIn, runner: VersionedCommandRunnerDep) -> Response:
        """진행 단계 추가(201): `category = OPEN`, 진행 단계의 맨 뒤, 키는 `CUSTOM_<n>`.

        사용 중인 단계와 같은 이름이면 422 `label`·`INVALID_VALUE`."""

        def execute(ctx: CommandContext) -> CommandResult:
            stage = service.create_stage(
                ctx.session,
                ctx.target,
                label=body.label,
                allows_quote_send=body.allows_quote_send,
            )
            return _result(ctx, status=201, stage_id=stage.id)

        return runner.run(
            Command(
                authorize=PIPELINE_MANAGE.authorize,
                scope=_pipeline_scope,
                current_version=_version,
                execute=execute,
            )
        )

    @router.patch(
        f"{STAGES}/{{stage_id}}",
        response_model=AdminPipelineOut,
        dependencies=[Depends(PIPELINE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 422, 428),
    )
    def update_stage(
        stage_id: UUID, body: StagePatchIn, runner: VersionedCommandRunnerDep
    ) -> Response:
        """표시명·견적 발송 수정(보낸 필드만). 성공·실패는 표시명만(발송 변경 409 `STAGE_PROTECTED`).

        마지막 발송 가능 단계의 발송 끄기 409 `QUOTE_SEND_STAGE_REQUIRED`. 사용 중인 단계와 같은 이름 422."""
        changes = {name: getattr(body, name) for name in body.model_fields_set}
        nulls = sorted(_CAMEL[n] for n, v in changes.items() if v is None)

        def execute(ctx: CommandContext) -> CommandResult:
            if not changes or nulls:  # 빈 본문·null — 권한·범위·If-Match 뒤에 422
                raise _invalid(nulls)
            view, stage = ctx.target
            service.update_stage(ctx.session, view, stage, changes)
            return _result(ctx)

        return runner.run(
            Command(
                authorize=PIPELINE_MANAGE.authorize,
                scope=_stage_scope(stage_id),
                current_version=_version,
                execute=execute,
            )
        )

    @router.put(
        f"{STAGES}/order",
        response_model=AdminPipelineOut,
        dependencies=[Depends(PIPELINE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 412, 422, 428),
    )
    def reorder_stages(body: StageOrderIn, runner: VersionedCommandRunnerDep) -> Response:
        """진행 단계 순서 저장: 진행 단계 전체(비활성 포함)를 새 순서로. 서버가 10, 20, 30…으로 다시 매기고
        성공·실패를 그 뒤에 둔다. 빠짐·중복·성공·실패·모르는 id는 422 `stageIds`·`INVALID_VALUE`."""

        def execute(ctx: CommandContext) -> CommandResult:
            service.reorder(ctx.session, ctx.target, body.stage_ids)
            return _result(ctx)

        return runner.run(
            Command(
                authorize=PIPELINE_MANAGE.authorize,
                scope=_pipeline_scope,
                current_version=_version,
                execute=execute,
            )
        )

    @router.post(
        f"{STAGES}/{{stage_id}}/actions/deactivate",
        response_model=AdminPipelineOut,
        dependencies=[Depends(PIPELINE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 428),
    )
    def deactivate_stage(stage_id: UUID, runner: VersionedCommandRunnerDep) -> Response:
        """진행 단계 비활성화. 열린 기회가 있으면 409 `STAGE_IN_USE`(+ `openOpportunityCount`, 먼저 옮긴다).

        마지막 활성 진행 단계 409 `OPEN_STAGE_REQUIRED`, 마지막 발송 가능 단계 409 `QUOTE_SEND_STAGE_REQUIRED`,
        성공·실패 409 `STAGE_PROTECTED`, 이미 꺼짐 409 `INVALID_STATE_TRANSITION`."""

        def execute(ctx: CommandContext) -> CommandResult:
            view, stage = ctx.target
            service.deactivate(ctx.session, view, stage)
            return _result(ctx)

        return runner.run(
            Command(
                authorize=PIPELINE_MANAGE.authorize,
                scope=_stage_scope(stage_id),
                current_version=_version,
                execute=execute,
            )
        )

    @router.post(
        f"{STAGES}/{{stage_id}}/actions/reactivate",
        response_model=AdminPipelineOut,
        dependencies=[Depends(PIPELINE_MANAGE.declared)],
        responses=problem_responses(400, 401, 403, 404, 409, 412, 422, 428),
    )
    def reactivate_stage(stage_id: UUID, runner: VersionedCommandRunnerDep) -> Response:
        """진행 단계 재활성화. 성공·실패 409 `STAGE_PROTECTED`, 이미 사용 중 409 `INVALID_STATE_TRANSITION`.

        사용 중인 다른 단계와 이름이 같으면 422 `label`·`INVALID_VALUE`(이 단계의 이름을 먼저 바꾼다)."""

        def execute(ctx: CommandContext) -> CommandResult:
            view, stage = ctx.target
            service.reactivate(ctx.session, view, stage)
            return _result(ctx)

        return runner.run(
            Command(
                authorize=PIPELINE_MANAGE.authorize,
                scope=_stage_scope(stage_id),
                current_version=_version,
                execute=execute,
            )
        )

    return router
