"""reporting 모듈의 공개 진입점(facade·DTO·이벤트 타입·훅 Protocol).

다른 모듈은 이 파일만 import한다 (architecture §4.3 규칙 1).

P6 홈 요약(`GET /home/summary`): "조치 필요" 영역은 연동 요청이라, reporting은 integration을 import하지 못한다
(.importlinter graph-reporting). 대신 훅 `HOME_ACTION_REQUIRED_PROVIDER`를 선언하고 integration이 구현한다
(`integration.public.home_action_required_provider()`, composition root가 `provider="integration"`으로 등록).
값 타입은 양쪽이 import할 수 있는 `chz_crm.shared.home_summary`에 있다.
"""

from __future__ import annotations

from typing import Protocol, runtime_checkable

from sqlalchemy.orm import Session

from chz_crm.modules.iam import public as iam
from chz_crm.shared.home_summary import ActionRequiredSummary
from chz_crm.shared.hooks import HookPoint


@runtime_checkable
class HomeActionRequiredProvider(Protocol):
    """홈 요약의 조치 필요 영역. 조회자에게 이 영역의 권한이 없으면 None(영역 없음), 있으면 건수 + 상위 `limit`건."""

    def home_action_required(
        self, session: Session, authorization: iam.Authorization, *, limit: int
    ) -> ActionRequiredSummary | None: ...


HOME_ACTION_REQUIRED_PROVIDER: HookPoint[HomeActionRequiredProvider] = HookPoint(
    "reporting.HomeActionRequiredProvider",
    HomeActionRequiredProvider,
    required=True,
    required_providers=("integration",),
)

__all__ = ["HOME_ACTION_REQUIRED_PROVIDER", "HomeActionRequiredProvider"]
