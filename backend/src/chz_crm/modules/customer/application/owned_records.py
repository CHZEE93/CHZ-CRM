"""구성원 비활성화 가드의 customer 구현 (P4, rules §4 v1.0.22): `iam.OwnedRecordCounter`·`iam.OwnedRecordTransfer`.

- 열린 고객 = `ACTIVE`. 열린 담당자 = `ACTIVE`이고 소속 고객이 `ACTIVE`(보관 고객 아래 담당자는 이관 경로도 409).
- 이관 단계
  - `ACCOUNT`: 소유 고객(`FOR UPDATE`)과 소유 담당자의 소속 고객(`FOR SHARE`)을 **합쳐 id 오름차순**으로 한 행씩 잠근다
    (같은 테이블은 id 오름차순 — rules §3.1, 소유이면서 소속이면 `FOR UPDATE` 하나). 소유 고객만 이관한다.
    담당자 행은 이 단계에서 잠그지 않는다.
  - `LEAF`: 담당자(전역 순서표 밖 말단 행)를 id 오름차순 `FOR UPDATE`로 잠그고 이관한다 — 기회·견적 뒤
    (Architect 수정 2026-12-13). 소속 고객은 `ACCOUNT` 단계에서 이미 잠겼다(T-1: 그 행을 갱신하지 않는다).
- 권한·행 범위는 보지 않는다(운영 관리자의 `admin.user.manage` 행위). 감사는 단건 이관 함수 그대로.
"""

from __future__ import annotations

from collections.abc import Mapping
from uuid import UUID

from sqlalchemy import Select, func, select
from sqlalchemy.orm import Session

from chz_crm.modules.customer.application import accounts, contacts
from chz_crm.modules.customer.infrastructure.models import ACTIVE, Account, Contact
from chz_crm.modules.iam import public as iam
from chz_crm.shared.hooks import HookRegistry
from chz_crm.shared.locking import LockMode, lock_row


def _open_contacts(from_user_id: UUID) -> Select[UUID, UUID]:
    return (
        select(Contact.id, Contact.account_id)
        .join(Account, Account.id == Contact.account_id)
        .where(
            Contact.owner_user_id == from_user_id,
            Contact.status == ACTIVE,
            Account.status == ACTIVE,
        )
    )


class CustomerOwnedRecords:
    """`iam.OwnedRecordCounter` + `iam.OwnedRecordTransfer`(단계 ACCOUNT·LEAF)."""

    def count_open(
        self, session: Session, *, company_id: UUID, user_id: UUID
    ) -> Mapping[iam.OwnedRecordKind, int]:
        accounts_n = session.scalar(
            select(func.count())
            .select_from(Account)
            .where(
                Account.company_id == company_id,
                Account.owner_user_id == user_id,
                Account.status == ACTIVE,
            )
        )
        contacts_n = session.scalar(
            select(func.count()).select_from(_open_contacts(user_id).subquery())
        )
        return {
            iam.OwnedRecordKind.ACCOUNTS: int(accounts_n or 0),
            iam.OwnedRecordKind.CONTACTS: int(contacts_n or 0),
        }

    def transfer_phases(self) -> tuple[iam.TransferPhase, ...]:
        return (iam.TransferPhase.ACCOUNT, iam.TransferPhase.LEAF)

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
        if phase is iam.TransferPhase.ACCOUNT:
            return {
                iam.OwnedRecordKind.ACCOUNTS: _transfer_accounts(session, from_user_id, to_user_id)
            }
        if phase is iam.TransferPhase.LEAF:
            return {
                iam.OwnedRecordKind.CONTACTS: _transfer_contacts(session, from_user_id, to_user_id)
            }
        return {}


def _transfer_accounts(session: Session, from_user_id: UUID, to_user_id: UUID) -> int:
    owned = set(
        session.scalars(
            select(Account.id).where(
                Account.owner_user_id == from_user_id, Account.status == ACTIVE
            )
        )
    )
    parents = {account_id for _, account_id in session.execute(_open_contacts(from_user_id))}
    moved = 0
    for account_id in sorted(owned | parents):
        mode = LockMode.UPDATE if account_id in owned else LockMode.SHARE
        account = lock_row(session, Account, account_id, mode)
        if account is None or account_id not in owned:
            continue
        if account.owner_user_id != from_user_id or account.status != ACTIVE:
            continue  # 키를 고른 뒤 잠그기 전에 바뀐 행
        accounts.transfer_account(session, account, to_user_id)
        moved += 1
    return moved


def _transfer_contacts(session: Session, from_user_id: UUID, to_user_id: UUID) -> int:
    ids = [contact_id for contact_id, _ in session.execute(_open_contacts(from_user_id))]
    if not ids:
        return 0
    # 담당자는 전역 잠금 순서표 밖 말단 행 — 자기 행만 id 오름차순 `FOR UPDATE`(기업 자동 필터 적용)
    locked = session.scalars(
        select(Contact)
        .where(Contact.id.in_(sorted(ids)))
        .order_by(Contact.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    ).all()
    moved = 0
    for contact in locked:
        if contact.owner_user_id != from_user_id or contact.status != ACTIVE:
            continue
        account = session.get(
            Account, contact.account_id
        )  # ACCOUNT 단계에서 FOR SHARE/UPDATE로 잠근 행
        if account is None or account.status != ACTIVE:
            continue
        contacts.transfer_contact(session, contact, to_user_id)
        moved += 1
    return moved
