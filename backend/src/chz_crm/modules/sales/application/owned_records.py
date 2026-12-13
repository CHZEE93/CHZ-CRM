"""구성원 비활성화 가드의 sales 구현 (P4, rules §4 v1.0.22): `iam.OwnedRecordCounter`·`iam.OwnedRecordTransfer`.

- 열린 Lead = `NEW`·`CONTACTING`·`QUALIFIED`(`lead_states.OPEN_STATUSES`), 열린 영업기회 = `OPEN`.
- 이관 단계: `LEAD`(lead FOR UPDATE), `OPPORTUNITY`(기회 전체 FOR UPDATE → 견적 묶음 동기화).
- 대상 키를 먼저 고르고, 그 키를 `lock_rows`(id 오름차순)로 잠근 뒤 다시 읽은 값으로 열린 상태·소유자를 확인한다.
  권한·행 범위는 보지 않는다(운영 관리자의 `admin.user.manage` 행위). 감사·이력은 단건 이관 함수 그대로.
"""

from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from chz_crm.modules.iam import public as iam
from chz_crm.modules.sales.application import leads, opportunities
from chz_crm.modules.sales.domain.lead_states import OPEN_STATUSES
from chz_crm.modules.sales.infrastructure.lead_models import Lead
from chz_crm.modules.sales.infrastructure.opportunity_models import OPEN, Opportunity
from chz_crm.shared.hooks import HookRegistry
from chz_crm.shared.locking import LockMode, lock_rows

_OPEN_LEAD = tuple(s.value for s in OPEN_STATUSES)


class SalesOwnedRecords:
    """`iam.OwnedRecordCounter` + `iam.OwnedRecordTransfer`(단계 LEAD·OPPORTUNITY)."""

    def count_open(
        self, session: Session, *, company_id: UUID, user_id: UUID
    ) -> Mapping[iam.OwnedRecordKind, int]:
        leads_n = session.scalar(
            select(func.count())
            .select_from(Lead)
            .where(
                Lead.company_id == company_id,
                Lead.owner_user_id == user_id,
                Lead.status.in_(_OPEN_LEAD),
            )
        )
        opps_n = session.scalar(
            select(func.count())
            .select_from(Opportunity)
            .where(
                Opportunity.company_id == company_id,
                Opportunity.owner_user_id == user_id,
                Opportunity.status == OPEN,
            )
        )
        return {
            iam.OwnedRecordKind.LEADS: int(leads_n or 0),
            iam.OwnedRecordKind.OPPORTUNITIES: int(opps_n or 0),
        }

    def transfer_phases(self) -> tuple[iam.TransferPhase, ...]:
        return (iam.TransferPhase.LEAD, iam.TransferPhase.OPPORTUNITY)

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
        if phase is iam.TransferPhase.LEAD:
            return {iam.OwnedRecordKind.LEADS: _transfer_leads(session, from_user_id, to_user_id)}
        if phase is iam.TransferPhase.OPPORTUNITY:
            moved = _transfer_opportunities(session, hooks, from_user_id, to_user_id)
            return {iam.OwnedRecordKind.OPPORTUNITIES: moved}
        return {}


def _transfer_leads(session: Session, from_user_id: UUID, to_user_id: UUID) -> int:
    ids = list(
        session.scalars(
            select(Lead.id).where(Lead.owner_user_id == from_user_id, Lead.status.in_(_OPEN_LEAD))
        )
    )
    moved = 0
    for lead in lock_rows(session, Lead, ids, LockMode.UPDATE):
        if lead.owner_user_id != from_user_id or lead.status not in _OPEN_LEAD:
            continue  # 키를 고른 뒤 잠그기 전에 바뀐 행
        leads.transfer(session, lead, to_user_id)
        moved += 1
    return moved


def _transfer_opportunities(
    session: Session, hooks: HookRegistry, from_user_id: UUID, to_user_id: UUID
) -> int:
    ids = list(
        session.scalars(
            select(Opportunity.id).where(
                Opportunity.owner_user_id == from_user_id, Opportunity.status == OPEN
            )
        )
    )
    locked = [
        o
        for o in lock_rows(session, Opportunity, ids, LockMode.UPDATE)
        if o.owner_user_id == from_user_id and o.status == OPEN
    ]
    return opportunities.transfer_many(session, locked, to_user_id, hooks=hooks)
