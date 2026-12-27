"""홈 요약 응답 스키마 (P6, `GET /home/summary`).

영역마다 `{available, count, items}`:
- 볼 권한이 있는 영역: `available: true`, `count`(전체 건수), `items`(상위 N건, 비어 있을 수 있다).
- 볼 권한이 없는 영역: `available: false`, `count: null`, `items: null`. 건수 0(`available: true`)과 구분된다.
항목에는 `availableActions`가 없다(목록 항목 규칙). 링크는 화면이 `id`로 만든다.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from chz_crm.shared.api_model import ApiModel

HomeTargetType = Literal["OPPORTUNITY", "LEAD", "ACCOUNT"]


class HomeTargetRef(ApiModel):
    """Task의 대상 요약(영업기회 > Lead > 고객 중 하나). 대상이 영업기회·Lead인데 요청자가 읽을 수 없으면(범위 밖·
    없어짐) `label`은 null, `restricted: true`(v1.0.36, P7 §5). 고객(ACCOUNT)은 기존 조회 규칙 그대로라 늘 false."""

    type: HomeTargetType
    id: UUID
    label: str | None
    #: 요청자가 이 영업기회·Lead를 읽을 수 없어 이름을 가렸다
    restricted: bool


class HomeTaskItem(ApiModel):
    """링크: `/tasks/{id}`(서랍). 정렬: 기한 오름차순, 동률 id."""

    id: UUID
    title: str
    due_at: datetime
    due_date_only: bool
    #: `dueDateOnly`일 때 입력한 날짜(기업 시간대), 아니면 null
    due_date: date | None
    target: HomeTargetRef | None


class HomeApprovalItem(ApiModel):
    """링크: `/quotations/{id}`. 정렬: 최신 개정의 제출 시각 오름차순(오래 기다린 순), 동률 id."""

    id: UUID
    quote_number: str
    account_id: UUID
    account_name: str | None
    submitted_at: datetime | None
    expires_at: datetime


class HomeActionItem(ApiModel):
    """링크: `/integration/requests/{id}`. 정렬: 요청 행의 마지막 변경 시각 오름차순, 동률 id."""

    id: UUID
    quote_number: str
    customer_name: str
    action_code: str | None
    updated_at: datetime


class HomeTaskArea(ApiModel):
    available: bool
    count: int | None
    items: list[HomeTaskItem] | None


class HomeApprovalArea(ApiModel):
    available: bool
    count: int | None
    items: list[HomeApprovalItem] | None


class HomeActionArea(ApiModel):
    available: bool
    count: int | None
    items: list[HomeActionItem] | None


class HomeSummary(ApiModel):
    #: 계산 시각(서버 Clock)
    as_of: datetime
    #: 기준 날짜 — `asOf`의 기업 시간대 날짜. "오늘"의 기준
    as_of_date: date
    #: 기업 시간대(IANA)
    timezone: str
    #: 영역마다 돌려주는 최대 항목 수
    limit: int
    #: 오늘 할 일: 내가 담당인 열린 Task 중 기한이 아직 안 지난 오늘 구간(`dueBucket=TODAY`). 권한 `task.read`
    today: HomeTaskArea
    #: 지난 할 일: 내가 담당인 열린 Task 중 기한이 지난 것(`dueBucket=OVERDUE`, `isOverdue`와 같다). 권한 `task.read`
    overdue: HomeTaskArea
    #: 승인 대기: 내가 승인할 수 있는 견적의 `effectiveStatus=PENDING_APPROVAL`(만료 반영). 권한 `quotation.approve`
    pending_approval: HomeApprovalArea
    #: 조치 필요: `ACTION_REQUIRED` 연동 요청. 권한 `integration.read`
    action_required: HomeActionArea
