"""홈 요약 API (P6). 라우터는 `chz_crm.main`이 `/api/v1` 아래에 단다. 읽기 전용 GET.

`GET /home/summary?limit=` — 오늘 할 일·지난 할 일·승인 대기·조치 필요 4영역의 건수와 상위 N건(기본 5, 최대 20).
**인증만** 필요하다(`chz_crm.main.AUTHENTICATED_ROUTES`) — 영역마다 그 영역의 기존 읽기 권한으로 판정하고,
권한이 없는 영역은
`{available: false, count: null, items: null}`로 건수 0과 구분한다. 권한이 하나도 없어도 200(빈 요약).
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Query, Request
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from chz_crm.modules.iam import public as iam
from chz_crm.modules.reporting.application import home
from chz_crm.modules.reporting.application.home_dto import HomeSummary
from chz_crm.shared.command import AuthenticatedTenant
from chz_crm.shared.openapi import problem_responses
from chz_crm.shared.uow import UnitOfWorkDep

HOME_SUMMARY = "/home/summary"

Limit = Annotated[
    int,
    Query(ge=1, le=home.MAX_LIMIT, description="영역마다 돌려줄 최대 항목 수(기본 5, 최대 20)"),
]


def build_router() -> APIRouter:
    router = APIRouter(tags=["reporting"])

    @router.get(HOME_SUMMARY, response_model=HomeSummary, responses=problem_responses(401, 422))
    def home_summary(
        tenant: AuthenticatedTenant,
        request: Request,
        uow: UnitOfWorkDep,
        limit: Limit = home.DEFAULT_LIMIT,
    ) -> JSONResponse:
        """홈 요약: 오늘 할 일·지난 할 일(내가 담당인 열린 Task)·승인 대기 견적·조치 필요 연동 요청."""

        def fn(s: Session) -> dict[str, object]:
            auth = iam.load_authorization(s, company_id=tenant.company_id, user_id=tenant.user_id)
            return home.home_summary(s, auth, request.app.state.hooks, limit=limit).to_json()

        return JSONResponse(uow.run(fn))

    return router
