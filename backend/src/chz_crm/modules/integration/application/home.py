"""홈 요약 "조치 필요" 영역 (P6, `reporting.public.HomeActionRequiredProvider` 구현).

- 연동 요청 중 `ACTION_REQUIRED`(운영자가 매핑 등을 고쳐야 하는 것). 연동 조회 권한 `integration.read`가 있는 사람만
  (연동 운영자). 없으면 None(영역 없음). 행 범위는 연동 요청 목록과 같은 스코프 함수(`REQUEST_SCOPE`).
- 영업 담당자에게 "내 견적의 ERP 조치 필요"는 보여 주지 않는다(명세에 없음 — 질문 목록).
- 정렬: `updated_at` 오름차순(오래된 조치부터), 동률 id. 건수는 윈도 집계라 쿼리 1개.
"""

from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from chz_crm.modules.iam import public as iam
from chz_crm.modules.integration.application.access import REQUEST_SCOPE
from chz_crm.modules.integration.domain.requests import RequestStatus
from chz_crm.modules.integration.infrastructure.models import IntegrationRequest
from chz_crm.shared.home_summary import ActionRequiredItem, ActionRequiredSummary


class HomeActionRequired:
    def home_action_required(
        self, session: Session, authorization: iam.Authorization, *, limit: int
    ) -> ActionRequiredSummary | None:
        if not authorization.has("integration.read"):
            return None
        snapshot = IntegrationRequest.commercial_snapshot
        stmt = (
            select(
                IntegrationRequest.id,
                snapshot["quotation"]["quoteNumber"].astext,
                snapshot["customer"]["name"].astext,
                IntegrationRequest.action_code,
                IntegrationRequest.updated_at,
                func.count().over(),
            )
            .where(IntegrationRequest.status == RequestStatus.ACTION_REQUIRED.value)
            .order_by(IntegrationRequest.updated_at.asc(), IntegrationRequest.id.asc())
            .limit(limit)
        )
        stmt = REQUEST_SCOPE.resolve(authorization).apply(stmt)
        rows = session.execute(stmt).all()
        return ActionRequiredSummary(
            count=int(rows[0][5]) if rows else 0,
            items=tuple(
                ActionRequiredItem(
                    id=r[0],
                    quote_number=r[1] or "",
                    customer_name=r[2] or "",
                    action_code=r[3],
                    updated_at=r[4],
                )
                for r in rows
            ),
        )
