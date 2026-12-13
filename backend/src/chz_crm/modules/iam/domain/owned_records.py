"""구성원 비활성화 가드의 열린 소유 레코드 종류·이관 단계 (P4, rules §4 `OwnedRecordCounter`·`OwnedRecordTransfer`).

- `OwnedRecordKind` 값은 409 `OPEN_RECORDS_OWNED`의 `openRecords` 키(camelCase 복수)다. 6개 키를 항상 낸다(0 포함).
- `TransferPhase`는 일괄 이관을 부르는 순서다 — rules §3.1 전역 잠금 순서(membership → lead → account → opportunity
  → quotation …)를 따르고, 순서표 밖 말단 행(contact·task)은 마지막 `LEAF` 단계에서 잠근다.
"""

from __future__ import annotations

import enum


class OwnedRecordKind(enum.StrEnum):
    LEADS = "leads"
    ACCOUNTS = "accounts"
    CONTACTS = "contacts"
    OPPORTUNITIES = "opportunities"
    #: 표시만 — 견적 소유자는 영업기회 소유자를 따르므로 영업기회 이관이 함께 옮긴다
    QUOTATIONS = "quotations"
    TASKS = "tasks"


class TransferPhase(enum.IntEnum):
    #: `lead FOR UPDATE`
    LEAD = 1
    #: 소유 `account FOR UPDATE` + 소유 담당자의 소속 `account FOR SHARE`(합쳐 id 오름차순)
    ACCOUNT = 2
    #: `opportunity FOR UPDATE` 전체 → 견적 `quotation FOR UPDATE`(묶음 동기화)
    OPPORTUNITY = 3
    #: 순서표 밖 말단 행: `contact`·`task` FOR UPDATE
    LEAF = 4


#: 한 번의 비활성화가 한 트랜잭션에서 이관하는 열린 레코드 수 상한(종류 합계, 견적 제외 — 영업기회를 따름).
#: 넘으면 409 `OPEN_RECORDS_OWNED` + `transferLimit`.
#: 근거: PM 결정(2026-12-13) — 1,000건 일괄 이관 4.25s 측정 뒤 2,000 → 500.
TRANSFER_LIMIT = 500
