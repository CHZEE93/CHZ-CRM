"""P7 BE-2 세션 남은 시간(설계 P7-security-usability §2, C-1, api-conventions v1.0.36 §9).

`POST /auth/login`·`GET /auth/me` 응답의 `session { idleRemainingSeconds, absoluteRemainingSeconds,
idleTimeoutSeconds }`는 이 요청에서 인증할 때 읽은(유휴는 갱신한 뒤의) 세션 행 기준 남은 초다. FrozenClock으로 본다.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

from chz_crm.shared.background_request import BACKGROUND_REQUEST_HEADER, BACKGROUND_REQUEST_VALUE
from tests.f04.conftest import ME, Account, AuthApp, AuthAppFactory, login

BACKGROUND = {BACKGROUND_REQUEST_HEADER: BACKGROUND_REQUEST_VALUE}


def _session(res: Any) -> dict[str, int]:
    assert res.status_code == 200, res.text
    body: dict[str, int] = res.json()["session"]
    return body


def test_login_reports_the_full_session(auth: AuthApp, account: Account) -> None:
    assert _session(login(auth.client, account)) == {
        "idleRemainingSeconds": 30 * 60,
        "absoluteRemainingSeconds": 12 * 3600,
        "idleTimeoutSeconds": 30 * 60,
    }


def test_me_refreshes_idle_and_counts_absolute_down(auth: AuthApp, account: Account) -> None:
    assert login(auth.client, account).status_code == 200
    auth.clock.advance(timedelta(minutes=10))
    assert _session(auth.client.get(ME)) == {
        "idleRemainingSeconds": 30 * 60,  # 이 요청이 유휴 만료를 늘렸다
        "absoluteRemainingSeconds": 12 * 3600 - 600,
        "idleTimeoutSeconds": 30 * 60,
    }


def test_background_me_does_not_refresh_idle(auth: AuthApp, account: Account) -> None:
    assert login(auth.client, account).status_code == 200
    auth.clock.advance(timedelta(minutes=10, seconds=30))
    assert _session(auth.client.get(ME, headers=BACKGROUND)) == {
        "idleRemainingSeconds": 30 * 60 - 630,  # 자동 조회는 늘리지 않는다
        "absoluteRemainingSeconds": 12 * 3600 - 630,
        "idleTimeoutSeconds": 30 * 60,
    }
    # 마지막 활동 + 30분 - 1초: 아직 유효하고 1초 남음
    auth.clock.advance(timedelta(minutes=19, seconds=29))
    assert _session(auth.client.get(ME, headers=BACKGROUND))["idleRemainingSeconds"] == 1
    # 일반 요청은 다시 30분
    assert _session(auth.client.get(ME))["idleRemainingSeconds"] == 30 * 60


def test_values_follow_settings_and_absolute_can_be_shorter_than_idle(
    make_auth_app: AuthAppFactory, account: Account
) -> None:
    app = make_auth_app(session_idle_timeout_minutes=5, session_absolute_timeout_hours=1)
    assert _session(login(app.client, account)) == {
        "idleRemainingSeconds": 300,
        "absoluteRemainingSeconds": 3600,
        "idleTimeoutSeconds": 300,
    }
    for _ in range(14):  # 4분마다 활동: 56분
        app.clock.advance(timedelta(minutes=4))
        assert app.client.get(ME).status_code == 200
    app.clock.advance(timedelta(minutes=3))  # 59분: 유휴는 5분 남지만 절대 만료는 1분 남음
    assert _session(app.client.get(ME)) == {
        "idleRemainingSeconds": 300,
        "absoluteRemainingSeconds": 60,
        "idleTimeoutSeconds": 300,
    }
