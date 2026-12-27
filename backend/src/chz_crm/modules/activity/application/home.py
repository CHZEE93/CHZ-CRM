"""홈 요약용 Task 조회 (P6, `GET /home/summary`의 "오늘 할 일"·"지난 할 일").

- 대상: **내가 담당(`owner_user_id`)인 열린 Task**. 영업 관리자(COMPANY)도 자기 담당만 본다(홈 = 내 업무). 읽기 권한
  `task.read`가 없으면 None(영역 없음). 행 범위는 Task 목록과 같은 스코프 함수(`TASK_SCOPE`)를 겹쳐 쓴다.
- 구간 경계는 Task 목록 `dueBucket`과 같은 식(`bucket_condition`·`bounds_of`, 기업 시간대·요청 Clock):
  오늘 = `TODAY`(`now < due_at ≤ 오늘 24:00`), 지난 = `OVERDUE`(`due_at ≤ now`, 목록의 `isOverdue`와 같다).
- 정렬: 기한 오름차순, 동률 id 오름차순(화면 §2). 건수는 같은 쿼리의 윈도 집계(`count(*) OVER ()`)라 영역당 쿼리 1개.
- 대상 요약은 영업기회 > Lead > 고객 순으로 하나만 고른다.
  읽을 수 없는(범위 밖·없어진) 영업기회·Lead는 순서를 바꾸지 않고 이름 없이
  `restricted`로 둔다(P7 §5, Task 목록과 같은 일괄 범위 조회).
"""

from __future__ import annotations

from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from chz_crm.modules.activity.application import present
from chz_crm.modules.activity.application.access import TASK_SCOPE
from chz_crm.modules.activity.application.tasks import bounds_of, bucket_condition
from chz_crm.modules.activity.domain.task_rules import DueBucket, due_date_of
from chz_crm.modules.activity.infrastructure.models import Task
from chz_crm.modules.activity.public import HomeTask, HomeTaskArea, HomeTasks
from chz_crm.modules.iam import public as iam


def home_tasks(
    session: Session, authorization: iam.Authorization, *, limit: int
) -> HomeTasks | None:
    if not authorization.has("task.read"):
        return None
    bounds = bounds_of(session)
    scope = TASK_SCOPE.resolve(authorization)
    rows: dict[DueBucket, tuple[int, list[Task]]] = {}
    for bucket in (DueBucket.TODAY, DueBucket.OVERDUE):
        stmt = (
            select(Task, func.count().over())
            .where(
                scope.condition,
                Task.owner_user_id == authorization.user_id,
                bucket_condition(bucket, bounds),
            )
            .order_by(Task.due_at.asc(), Task.id.asc())
            .limit(limit)
        )
        found = session.execute(stmt).all()
        rows[bucket] = (int(found[0][1]) if found else 0, [t for t, _ in found])
    refs = present.task_refs(
        session, authorization, [t for _, tasks in rows.values() for t in tasks]
    )

    def area(bucket: DueBucket) -> HomeTaskArea:
        count, tasks = rows[bucket]
        return HomeTaskArea(count, tuple(_item(t, refs, bounds.tz) for t in tasks))

    return HomeTasks(today=area(DueBucket.TODAY), overdue=area(DueBucket.OVERDUE))


def _item(task: Task, refs: present.TaskRefs, tz: ZoneInfo) -> HomeTask:
    target_type: str | None = None
    target_id: UUID | None = None
    label: str | None = None
    restricted = False
    opportunity = refs.opportunity(task.opportunity_id)
    lead = refs.lead(task.lead_id)
    account = refs.accounts.get(task.account_id) if task.account_id else None
    if opportunity is not None:
        target_type, target_id, label = "OPPORTUNITY", opportunity.id, opportunity.name
        restricted = opportunity.restricted
    elif lead is not None:
        target_type, target_id, label = "LEAD", lead.id, lead.company_name
        restricted = lead.restricted
    elif account is not None:
        target_type, target_id, label = "ACCOUNT", account.id, account.name
    return HomeTask(
        id=task.id,
        title=task.title,
        due_at=task.due_at,
        due_date_only=task.due_date_only,
        due_date=due_date_of(task.due_at, tz) if task.due_date_only else None,
        target_type=target_type,
        target_id=target_id,
        target_label=label,
        target_restricted=restricted,
    )
