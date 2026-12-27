"""자동 조회 표시 헤더 `X-Background-Request` (P6, api-conventions §9).

화면이 사용자 조작 없이 주기적으로 부르는 조회(알림 배지·홈 요약 새로고침 등)가 유휴 세션을 계속 늘리지 않게 한다.

- **값이 정확히 `1`**인 **GET** 요청만 인정한다. 세션은 그대로 검증하지만(만료면 401 `SESSION_EXPIRED`, 유휴·절대
  만료·비밀번호 변경 강제·권한 검사는 같다) `user_session.last_seen_at`·`idle_expires_at`을 갱신하지 않고
  UPDATE도 내지 않는다.
- GET이 아닌 요청, 값이 `1`이 아니거나 빈 헤더는 헤더가 없는 것과 같다(항상 갱신). 연장을 막기만 하는 헤더라 위조해도
  이득이 없다.
- 처리는 세션 검증 한 곳(`chz_crm.modules.iam.api.guards.authenticate_request`)에서만 한다 — 엔드포인트별 분기 없음.
"""

from __future__ import annotations

from collections.abc import Mapping

BACKGROUND_REQUEST_HEADER = "X-Background-Request"
BACKGROUND_REQUEST_VALUE = "1"
BACKGROUND_REQUEST_DESCRIPTION = (
    "자동 조회 표시. 값이 정확히 `1`인 GET은 세션을 검증하되 유휴 만료를 연장하지 않는다"
    "(GET이 아니거나 다른 값이면 무시 — 항상 연장). 사용자 조작 없는 주기적 조회에 붙인다."
)


def is_background_request(method: str, headers: Mapping[str, str]) -> bool:
    """유휴 세션 갱신을 건너뛸 요청인가."""
    return method == "GET" and headers.get(BACKGROUND_REQUEST_HEADER) == BACKGROUND_REQUEST_VALUE
