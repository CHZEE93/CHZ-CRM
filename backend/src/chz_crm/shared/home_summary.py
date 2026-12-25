"""홈 요약 영역의 모듈 간 값 타입 (P6, `GET /home/summary`).

reporting과 integration은 서로 import하지 못한다(.importlinter graph-*). 연동의 "조치 필요" 영역은 reporting이 선언한
동기 훅(`reporting.public.HOME_ACTION_REQUIRED_PROVIDER`)을 integration이 구현해 composition root가 등록한다. 두 모듈이
주고받는 값은 양쪽이 import할 수 있는 이 파일에 둔다.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from uuid import UUID


@dataclass(frozen=True, slots=True)
class ActionRequiredItem:
    """조치 필요(ACTION_REQUIRED) 연동 요청 한 건. 화면이 `/integration/requests/{id}` 링크를 만든다."""

    id: UUID
    quote_number: str
    customer_name: str
    #: 조치 사유 코드(`integration-contract` 조치 코드)
    action_code: str | None
    #: 조치 필요가 된 시각이 아니라 요청 행의 마지막 변경 시각(`updated_at`)
    updated_at: datetime


@dataclass(frozen=True, slots=True)
class ActionRequiredSummary:
    count: int
    items: tuple[ActionRequiredItem, ...]
