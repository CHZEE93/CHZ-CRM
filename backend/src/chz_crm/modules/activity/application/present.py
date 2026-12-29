"""응답 만들기: 참조 요약(작성자·담당자·고객·담당자·Lead·기회), 지연·구간 계산, availableActions (api §3.1·§5).

`availableActions`는 상태(종결 여부)와 권한 함수(`access.row_level`)에서 만든다 — 규칙이 한 곳. 목록 항목에는 넣지
않는다.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from chz_crm.modules.activity.application import tasks as task_service
from chz_crm.modules.activity.application.access import row_level
from chz_crm.modules.activity.application.dto import (
    ActivityDetail,
    ActivityItem,
    LinkedLeadRef,
    LinkedOpportunityRef,
    TaskDetail,
    TaskItem,
)
from chz_crm.modules.activity.domain.task_rules import (
    DueBounds,
    due_date_of,
    is_closed,
    is_overdue,
)
from chz_crm.modules.activity.infrastructure.models import TASK_OPEN, Activity, Task
from chz_crm.modules.customer import public as customer
from chz_crm.modules.iam import public as iam
from chz_crm.modules.sales import public as sales
from chz_crm.shared.api_model import AvailableAction, UserRef

# ---------------------------------------------------------------- 참조 요약


class _Refs:
    """한 응답의 참조 요약을 종류마다 한 번에 읽는다. Lead·영업기회는 **읽는 사람의 조회 범위 안**만 이름을 채운다
    (P7 §5, 오너 C-7) — 범위 밖·없어진 대상은 같은 `{id, 이름: null, 번호: null, restricted: true}`. 고객·연락처는
    기존 조회 규칙 그대로(가림·`restricted` 없음). 쿼리 수는 종류마다 1개로 건수와 무관하다."""

    def __init__(
        self,
        session: Session,
        company_id: UUID,
        authorization: iam.Authorization,
        *,
        users: Sequence[UUID],
        accounts: Sequence[UUID | None],
        contacts: Sequence[UUID | None] = (),
        leads: Sequence[UUID | None] = (),
        opportunities: Sequence[UUID | None] = (),
    ) -> None:
        self.users = iam.member_display_names(session, company_id=company_id, user_ids=list(users))
        self.accounts = customer.account_refs(session, [i for i in accounts if i is not None])
        self.contacts = customer.contact_refs(session, [i for i in contacts if i is not None])
        self.leads = sales.lead_links(session, [i for i in leads if i is not None], authorization)
        self.opportunities = sales.opportunity_links(
            session, [i for i in opportunities if i is not None], authorization
        )

    def user(self, user_id: UUID) -> UserRef:
        return UserRef(id=user_id, name=self.users.get(user_id))

    def lead(self, lead_id: UUID | None) -> LinkedLeadRef | None:
        if lead_id is None:
            return None
        link = self.leads.get(lead_id)
        if link is None:
            return LinkedLeadRef(id=lead_id, company_name=None, restricted=True)
        return LinkedLeadRef(id=link.id, company_name=link.company_name, restricted=False)

    def opportunity(self, opportunity_id: UUID | None) -> LinkedOpportunityRef | None:
        if opportunity_id is None:
            return None
        link = self.opportunities.get(opportunity_id)
        if link is None:
            return LinkedOpportunityRef(
                id=opportunity_id, name=None, opportunity_number=None, restricted=True
            )
        return LinkedOpportunityRef(
            id=link.id,
            name=link.name,
            opportunity_number=link.opportunity_number,
            restricted=False,
        )


def mask_replayed_links(
    session: Session, authorization: iam.Authorization, body: dict[str, Any]
) -> dict[str, Any]:
    """멱등 재응답 본문(활동·Task 상세)의 `lead`·`opportunity`를 **지금 요청자의 권한**으로 다시 가린다(P7 §5-6).

    필드 이름이 종류다(`lead` → Lead, `opportunity` → 영업기회). 읽을 수 없으면 이름·번호 null + `restricted: true`.
    읽을 수 있으면 `restricted: false`와 저장된 이름, 저장 때 이미 가려져 null이면 이번 조회의 이름으로 채운다.
    `restricted`가 없는 옛 본문도 같다. 고객·연락처와 나머지 필드는 저장된 그대로다."""
    lead = body.get("lead")
    opportunity = body.get("opportunity")
    lead_ids = [UUID(lead["id"])] if isinstance(lead, dict) else []
    opportunity_ids = [UUID(opportunity["id"])] if isinstance(opportunity, dict) else []
    if isinstance(lead, dict):
        link = sales.lead_links(session, lead_ids, authorization).get(lead_ids[0])
        if link is None:
            body["lead"] = {**lead, "companyName": None, "restricted": True}
        else:
            name = lead.get("companyName")
            body["lead"] = {
                **lead,
                "companyName": name if name is not None else link.company_name,
                "restricted": False,
            }
    if isinstance(opportunity, dict):
        found = sales.opportunity_links(session, opportunity_ids, authorization).get(
            opportunity_ids[0]
        )
        if found is None:
            body["opportunity"] = {
                **opportunity,
                "name": None,
                "opportunityNumber": None,
                "restricted": True,
            }
        else:
            name = opportunity.get("name")
            number = opportunity.get("opportunityNumber")
            body["opportunity"] = {
                **opportunity,
                "name": name if name is not None else found.name,
                "opportunityNumber": number if number is not None else found.opportunity_number,
                "restricted": False,
            }
    return body


# ---------------------------------------------------------------- 활동


def _activity_fields(a: Activity, refs: _Refs, *, from_lead_of: UUID | None) -> dict[str, object]:
    return {
        "id": a.id,
        "activity_type": a.activity_type,
        "subject": a.subject,
        "body": a.body,
        "occurred_at": a.occurred_at,
        "duration_min": a.duration_min,
        "author": refs.user(a.owner_user_id),
        "account": refs.accounts.get(a.account_id) if a.account_id else None,
        "contact": refs.contacts.get(a.contact_id) if a.contact_id else None,
        "lead": refs.lead(a.lead_id),
        "opportunity": refs.opportunity(a.opportunity_id),
        # 기회 타임라인에서 그 기회에 직접 연결되지 않은 활동 = 원본 Lead의 활동
        "from_lead": from_lead_of is not None and a.opportunity_id != from_lead_of,
        "created_at": a.created_at,
        "updated_at": a.updated_at,
        "version": a.version,
    }


def _activity_refs(
    session: Session, authorization: iam.Authorization, rows: Sequence[Activity]
) -> _Refs:
    company_id = rows[0].company_id if rows else iam_company(session)
    return _Refs(
        session,
        company_id,
        authorization,
        users=[a.owner_user_id for a in rows],
        accounts=[a.account_id for a in rows],
        contacts=[a.contact_id for a in rows],
        leads=[a.lead_id for a in rows],
        opportunities=[a.opportunity_id for a in rows],
    )


def iam_company(session: Session) -> UUID:
    from chz_crm.shared.tenancy import require_tenant

    return require_tenant(session).company_id


def activity_items(
    session: Session,
    authorization: iam.Authorization,
    rows: Sequence[Activity],
    *,
    opportunity_id: str | None = None,
) -> list[ActivityItem]:
    """타임라인 항목. `opportunity_id`(요청의 `?opportunityId=`)가 있으면 원본 Lead의 활동에 `fromLead`가 붙는다."""
    if not rows:
        return []
    refs = _activity_refs(session, authorization, rows)
    focus = UUID(opportunity_id) if opportunity_id is not None else None
    return [ActivityItem(**_activity_fields(a, refs, from_lead_of=focus)) for a in rows]


def activity_actions(authorization: iam.Authorization, activity: Activity) -> list[AvailableAction]:
    actions: list[AvailableAction] = []
    if row_level(authorization, "activity.update", activity.owner_user_id):
        actions.append(AvailableAction(action="update", enabled=True, reason_code=None))
    return actions


def activity_detail(
    session: Session, authorization: iam.Authorization, activity: Activity
) -> ActivityDetail:
    refs = _activity_refs(session, authorization, [activity])
    return ActivityDetail(
        **_activity_fields(activity, refs, from_lead_of=None),
        available_actions=activity_actions(authorization, activity),
    )


# ---------------------------------------------------------------- Task


def _task_fields(t: Task, refs: _Refs, bounds: DueBounds) -> dict[str, object]:
    overdue = is_overdue(t.status, t.due_at, bounds.now)
    return {
        "id": t.id,
        "title": t.title,
        "description": t.description,
        "due_at": t.due_at,
        "due_date_only": t.due_date_only,
        "due_date": due_date_of(t.due_at, bounds.tz) if t.due_date_only else None,
        "status": t.status,
        "is_overdue": overdue,
        "due_bucket": bounds.bucket(t.due_at).value if t.status == TASK_OPEN else None,
        "completed_at": t.completed_at,
        "cancel_reason": t.cancel_reason,
        "owner": refs.user(t.owner_user_id),
        "account": refs.accounts.get(t.account_id) if t.account_id else None,
        "lead": refs.lead(t.lead_id),
        "opportunity": refs.opportunity(t.opportunity_id),
        "reopened_from_task_id": t.reopened_from_task_id,
        "created_at": t.created_at,
        "updated_at": t.updated_at,
        "version": t.version,
    }


def _task_refs(session: Session, authorization: iam.Authorization, rows: Sequence[Task]) -> _Refs:
    company_id = rows[0].company_id if rows else iam_company(session)
    return _Refs(
        session,
        company_id,
        authorization,
        users=[t.owner_user_id for t in rows],
        accounts=[t.account_id for t in rows],
        leads=[t.lead_id for t in rows],
        opportunities=[t.opportunity_id for t in rows],
    )


def task_items(
    session: Session, authorization: iam.Authorization, rows: Sequence[Task], bounds: DueBounds
) -> list[TaskItem]:
    if not rows:
        return []
    refs = _task_refs(session, authorization, rows)
    return [TaskItem(**_task_fields(t, refs, bounds)) for t in rows]


def task_actions(authorization: iam.Authorization, task: Task) -> list[AvailableAction]:
    owner = task.owner_user_id
    blocked = "TASK_CLOSED" if is_closed(task.status) else None
    actions: list[AvailableAction] = []
    for action, permission in (
        ("update", "task.update"),
        ("complete", "task.complete"),
        ("cancel", "task.cancel"),
        ("change-due", "task.change_due"),
        ("reassign", "task.reassign"),
    ):
        if row_level(authorization, permission, owner):
            actions.append(
                AvailableAction(action=action, enabled=blocked is None, reason_code=blocked)
            )
    return actions


def task_detail(
    session: Session,
    authorization: iam.Authorization,
    task: Task,
    bounds: DueBounds | None = None,
) -> TaskDetail:
    bounds = bounds or task_service.bounds_of(session)
    refs = _task_refs(session, authorization, [task])
    return TaskDetail(
        **_task_fields(task, refs, bounds),
        available_actions=task_actions(authorization, task),
    )


#: 홈 요약(`home.py`)이 Task 참조 요약을 쓰는 공개 이름
TaskRefs = _Refs


def task_refs(session: Session, authorization: iam.Authorization, rows: Sequence[Task]) -> TaskRefs:
    return _task_refs(session, authorization, rows)
