"""홈 요약 서비스 (P6, `GET /home/summary`). 각 모듈의 `public` 조회 함수를 부른다. 읽기 전용(감사 없음).

- 영역 권한은 그 영역의 기존 읽기 권한으로 판정한다(새 권한 없음). 권한이 없는 영역은 `available: false`.
- 기준 날짜·"오늘"은 기업 시간대. 시각은 요청 Clock(`scope.now`).
- 요청당 쿼리 수는 고정이다(영역당 목록 쿼리 1개 + 참조 이름 조회, 건수는 윈도 집계).
"""

from __future__ import annotations

from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from chz_crm.modules.activity import public as activity
from chz_crm.modules.iam import public as iam
from chz_crm.modules.quotation import public as quotation
from chz_crm.modules.reporting import public as reporting
from chz_crm.modules.reporting.application.home_dto import (
    HomeActionArea,
    HomeActionItem,
    HomeApprovalArea,
    HomeApprovalItem,
    HomeSummary,
    HomeTargetRef,
    HomeTaskArea,
    HomeTaskItem,
)
from chz_crm.shared.hooks import HookRegistry
from chz_crm.shared.tenancy import require_tenant, scope_of

DEFAULT_LIMIT = 5
MAX_LIMIT = 20


def _task_area(area: activity.HomeTaskArea | None) -> HomeTaskArea:
    if area is None:
        return HomeTaskArea(available=False, count=None, items=None)
    return HomeTaskArea(
        available=True,
        count=area.count,
        items=[
            HomeTaskItem(
                id=t.id,
                title=t.title,
                due_at=t.due_at,
                due_date_only=t.due_date_only,
                due_date=t.due_date,
                target=HomeTargetRef(
                    type=t.target_type,
                    id=t.target_id,
                    label=None if t.target_restricted else (t.target_label or ""),
                    restricted=t.target_restricted,
                )
                if t.target_type is not None and t.target_id is not None
                else None,
            )
            for t in area.items
        ],
    )


def home_summary(
    session: Session, auth: iam.Authorization, hooks: HookRegistry, *, limit: int
) -> HomeSummary:
    scope = scope_of(session)
    if scope is None:  # pragma: no cover - require_tenant가 먼저 거부
        raise RuntimeError("Unit of Work 세션이 아니다")
    now = scope.now
    timezone = iam.company_timezone(session, company_id=require_tenant(session).company_id)

    tasks = activity.home_tasks(session, auth, limit=limit)
    approvals = quotation.home_pending_approvals(session, auth, now, limit=limit)
    action = None
    for provider in hooks.implementations(reporting.HOME_ACTION_REQUIRED_PROVIDER):
        action = provider.home_action_required(session, auth, limit=limit)
        if action is not None:
            break
    return HomeSummary(
        as_of=now,
        as_of_date=now.astimezone(ZoneInfo(timezone)).date(),
        timezone=timezone,
        limit=limit,
        today=_task_area(tasks.today if tasks else None),
        overdue=_task_area(tasks.overdue if tasks else None),
        pending_approval=(
            HomeApprovalArea(available=False, count=None, items=None)
            if approvals is None
            else HomeApprovalArea(
                available=True,
                count=approvals.count,
                items=[
                    HomeApprovalItem(
                        id=a.id,
                        quote_number=a.quote_number,
                        account_id=a.account_id,
                        account_name=a.account_name,
                        submitted_at=a.submitted_at,
                        expires_at=a.expires_at,
                    )
                    for a in approvals.items
                ],
            )
        ),
        action_required=(
            HomeActionArea(available=False, count=None, items=None)
            if action is None
            else HomeActionArea(
                available=True,
                count=action.count,
                items=[
                    HomeActionItem(
                        id=i.id,
                        quote_number=i.quote_number,
                        customer_name=i.customer_name,
                        action_code=i.action_code,
                        updated_at=i.updated_at,
                    )
                    for i in action.items
                ],
            )
        ),
    )
