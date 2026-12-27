"""재개 담당자(P7 §7, owner-decisions §8 C-9) — Lead 재개·영업기회 재개 공용.

재개는 종료된 건을 다시 연다. 담당자가 비활성이면 "비활성 구성원에게 열린 건이 없다"(rules §3.2)가 깨지므로
재개 요청의 `ownerUserId`로 새 담당자를 고르게 한다.

- **잠금(범위 단계)**: 최종 담당자(입력 또는 지금 담당자)의 `company_membership FOR SHARE`를 레코드보다 먼저 잡는다
  (rules §3.1 전역 순서). 잠금이 실패해도(비활성·다른 기업·없음) 오류는 미뤄 둔다 — `If-Match`·상태 오류가 먼저다.
- **확인(실행 단계, 상태 확인 뒤)**: 잠근 뒤 담당자가 달라졌으면 412 → 담당자를 바꾸면 그 행의 이관 권한(403) →
  미뤄 둔 409 `INACTIVE_ASSIGNEE` → 새 담당자의 조회 권한(422 `ownerUserId`·`INVALID_CHOICE`, 다른 필드 오류와 함께).
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from chz_crm.modules.iam import public as iam
from chz_crm.shared.errors import ApiError
from chz_crm.shared.uow import VersionConflict

INACTIVE_ASSIGNEE = "INACTIVE_ASSIGNEE"
OWNER_FIELD = "ownerUserId"


@dataclass(frozen=True)
class OwnerChoice:
    #: 재개 뒤 담당자(입력 또는 잠그기 전에 읽은 지금 담당자)
    owner: UUID
    #: 잠그기 전에 읽은 담당자
    owner_read: UUID
    #: 담당자 잠금 실패(409 `INACTIVE_ASSIGNEE`) — 상태 확인 뒤에 낸다
    deferred: ApiError | None


def lock_owner(
    session: Session, authorization: iam.Authorization, *, requested: UUID | None, owner_read: UUID
) -> OwnerChoice:
    """최종 담당자 `company_membership FOR SHARE`(레코드 잠금 전에 부른다)."""
    owner = requested or owner_read
    try:
        iam.lock_assignable_member(session, company_id=authorization.company_id, user_id=owner)
    except ApiError as exc:
        if exc.code != INACTIVE_ASSIGNEE:
            raise
        return OwnerChoice(owner, owner_read, exc)
    return OwnerChoice(owner, owner_read, None)


@dataclass(frozen=True)
class OwnerRule:
    transfer_permission: str
    read_permission: str
    #: 422 문구의 종류 이름("Lead"·"영업기회")
    noun: str
    row_level: Callable[[iam.Authorization, str, Any], bool]


def check_owner(
    session: Session,
    authorization: iam.Authorization,
    choice: OwnerChoice,
    rule: OwnerRule,
    *,
    current_owner: UUID,
    current_version: int,
) -> list[tuple[str, str, str]]:
    """상태 확인 뒤, 변경 전에 부른다. 403·409·412는 바로 내고 422 필드 오류는 돌려준다(다른 필드 오류와 함께 낸다)."""
    if current_owner != choice.owner_read:
        # 담당자를 읽은 뒤 이관이 끼어들었다(보통은 If-Match가 먼저 잡는다)
        raise VersionConflict(
            "재개 담당자를 읽은 뒤 레코드의 담당자가 바뀌었다", current_version=current_version
        )
    changes = choice.owner != current_owner
    if changes and not rule.row_level(authorization, rule.transfer_permission, current_owner):
        raise iam.forbidden()
    if choice.deferred is not None:
        raise choice.deferred
    if changes:
        return owner_kind_errors(session, authorization, choice.owner, rule)
    return []


def owner_kind_errors(
    session: Session, authorization: iam.Authorization, owner: UUID, rule: OwnerRule
) -> list[tuple[str, str, str]]:
    """새 담당자의 종류별 자격(P7 §6-2) — Lead·영업기회 **단건 이관과 재개가 같이 쓰는 한 함수**. 활성 구성원이고
    활성 역할로 그 종류의 조회 권한(`rule.read_permission`)을 FULL로 가져야 한다(`iam.can_own_kind`, 판정 원천은
    `owner_read_permissions` — 비활성화 일괄 이관과 `/lookups/assignable-members`의 종류별 값도 같은 원천). 아니면
    422 `ownerUserId`·`INVALID_CHOICE` 한 건. 담당자 `company_membership`을 잠근 뒤에 부른다."""
    if iam.can_own_kind(
        session,
        company_id=authorization.company_id,
        user_id=owner,
        read_permission=rule.read_permission,
    ):
        return []
    return [
        (
            OWNER_FIELD,
            "INVALID_CHOICE",
            f"이 사용자는 {rule.noun}를 조회할 수 없어 담당자로 지정할 수 없습니다.",
        )
    ]
