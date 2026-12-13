"""구성원 비활성화 가드의 activity 구현 (P4, rules §4 v1.0.22): `iam.OwnedRecordCounter`·`iam.OwnedRecordTransfer`.

- 열린 Task = `OPEN`(담당 = `owner_user_id`, FR C2 "기존 작업은 관리자가 이관"). 활동은 사후 기록이라 대상이 아니다.
- 이관 단계 `LEAF`: Task는 전역 잠금 순서표 밖 말단 행 — 키를 고른 뒤 id 오름차순 `FOR UPDATE`, 재배정 함수(감사
  `task.reassign`) 그대로. 권한·행 범위는 보지 않는다(운영 관리자의 `admin.user.manage` 행위).
"""

from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from chz_crm.modules.activity.application import tasks
from chz_crm.modules.activity.infrastructure.models import TASK_OPEN, Task
from chz_crm.modules.iam import public as iam
from chz_crm.shared.hooks import HookRegistry


class ActivityOwnedRecords:
    """`iam.OwnedRecordCounter` + `iam.OwnedRecordTransfer`(단계 LEAF)."""

    def count_open(
        self, session: Session, *, company_id: UUID, user_id: UUID
    ) -> Mapping[iam.OwnedRecordKind, int]:
        total = session.scalar(
            select(func.count())
            .select_from(Task)
            .where(
                Task.company_id == company_id,
                Task.owner_user_id == user_id,
                Task.status == TASK_OPEN,
            )
        )
        return {iam.OwnedRecordKind.TASKS: int(total or 0)}

    def transfer_phases(self) -> tuple[iam.TransferPhase, ...]:
        return (iam.TransferPhase.LEAF,)

    def transfer_open(
        self,
        session: Session,
        *,
        phase: iam.TransferPhase,
        hooks: HookRegistry,
        company_id: UUID,
        from_user_id: UUID,
        to_user_id: UUID,
    ) -> Mapping[iam.OwnedRecordKind, int]:
        if phase is not iam.TransferPhase.LEAF:
            return {}
        ids = list(
            session.scalars(
                select(Task.id).where(Task.owner_user_id == from_user_id, Task.status == TASK_OPEN)
            )
        )
        if not ids:
            return {iam.OwnedRecordKind.TASKS: 0}
        locked = session.scalars(
            select(Task)
            .where(Task.id.in_(sorted(ids)))
            .order_by(Task.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        ).all()
        moved = 0
        for task in locked:
            if task.owner_user_id != from_user_id or task.status != TASK_OPEN:
                continue  # 키를 고른 뒤 잠그기 전에 바뀐 행
            tasks.reassign(session, task, to_user_id)
            moved += 1
        return {iam.OwnedRecordKind.TASKS: moved}
