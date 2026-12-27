"""대시보드용 견적 현황 집계(읽기 전용, V8 C-13, dm §5).

- 계보별 최신 개정(`quotation.latest_status`)의 **유효 상태**별 건수. 유효 상태 식은 견적 목록의
  `effectiveStatus`와 같은 `effective_status_expression`(요청 Clock 바인드)을 재사용한다. 날짜 필터 없음.
- 행 범위는 견적 목록과 같은 스코프 함수(`QUOTATION_SCOPE`, `quotation.read`).
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, cast

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from chz_crm.modules.customer import public as customer
from chz_crm.modules.iam import public as iam
from chz_crm.modules.quotation.application.access import QUOTATION_SCOPE
from chz_crm.modules.quotation.application.quotations import (
    _LATEST_SUBMITTED_AT,
    effective_status_expression,
)
from chz_crm.modules.quotation.infrastructure.models import (
    PENDING_APPROVAL,
    REVISION_STATUSES,
    Quotation,
)
from chz_crm.modules.quotation.public import HomePendingApproval, HomePendingApprovals


def effective_status_counts(
    session: Session, authorization: iam.Authorization, now: datetime
) -> dict[str, int]:
    """유효 상태 → 건수. 모든 상태를 `REVISION_STATUSES` 순서로 담는다(없으면 0)."""
    status = effective_status_expression(now).label("effective_status")
    stmt = select(status, func.count(Quotation.id)).group_by(status)
    stmt = QUOTATION_SCOPE.resolve(authorization).apply(stmt)
    found = {name: int(n) for name, n in session.execute(stmt).all()}
    return {name: found.get(name, 0) for name in REVISION_STATUSES}


def pending_approvals(
    session: Session, authorization: iam.Authorization, now: datetime, *, limit: int
) -> HomePendingApprovals | None:
    """홈 요약 "승인 대기": 승인함(`/quotations?effectiveStatus=PENDING_APPROVAL&sort=submittedAt`)과 같은 대상.

    - 내가 승인할 수 있는 사람(`quotation.approve`)이고 견적을 읽을 수 있을 때만(아니면 None). 행 범위는 견적 목록과
      같은 `QUOTATION_SCOPE`. 본인이 제출한 견적도 승인함에 보이므로 빼지 않는다(승인 시 409 `SELF_DECISION_FORBIDDEN`).
    - 유효 상태는 목록과 같은 `effective_status_expression`(요청 Clock) — 유효기간이 지난 승인 대기는 EXPIRED라 빠진다.
    - 정렬: 제출 시각(최신 개정) 오름차순(오래 기다린 순), 동률 id. 건수는 윈도 집계라 쿼리 1개 + 고객 이름 1개.
    """
    if not (authorization.has("quotation.approve") and authorization.has("quotation.read")):
        return None
    stmt = (
        select(
            Quotation.id,
            Quotation.quote_number,
            Quotation.account_id,
            _LATEST_SUBMITTED_AT.label("submitted_at"),
            Quotation.latest_expires_at,
            func.count().over(),
        )
        .where(effective_status_expression(now) == PENDING_APPROVAL)
        .order_by(_LATEST_SUBMITTED_AT.asc(), Quotation.id.asc())
        .limit(limit)
    )
    rows = session.execute(
        QUOTATION_SCOPE.resolve(authorization).apply(cast("Select[Any]", stmt))
    ).all()
    accounts = customer.account_refs(session, [r.account_id for r in rows])
    return HomePendingApprovals(
        count=int(rows[0][5]) if rows else 0,
        items=tuple(
            HomePendingApproval(
                id=r.id,
                quote_number=r.quote_number,
                account_id=r.account_id,
                account_name=accounts[r.account_id].name if r.account_id in accounts else None,
                submitted_at=r.submitted_at,
                expires_at=r.latest_expires_at,
            )
            for r in rows
        ),
    )
