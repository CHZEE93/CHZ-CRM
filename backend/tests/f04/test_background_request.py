"""P6 `X-Background-Request: 1` — 자동 조회(GET)는 세션을 검증하되 유휴 세션을 갱신하지 않는다 (api-conventions §9).

값은 정확히 `1`인 GET만 인정하고, 절대 만료·비밀번호 변경 강제·권한 검사는 그대로이며, 갱신을 건너뛸 때는 세션 행에
UPDATE도 내지 않는다. 시간은 Clock(FrozenClock)으로 옮긴다.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any

import pytest
from fastapi import APIRouter
from sqlalchemy import Engine, event, text

from chz_crm.shared.command import Command, CommandResult, CommandRunnerDep
from tests.f04.conftest import (
    ME,
    Account,
    AuthApp,
    AuthAppFactory,
    login,
    sessions_of,
)

BACKGROUND = {"X-Background-Request": "1"}


def _session(admin_engine: Engine, account: Account) -> dict[str, Any]:
    [row] = sessions_of(admin_engine, account.user_id)
    return row


def test_background_gets_do_not_extend_idle_expiry(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    assert login(auth.client, account).status_code == 200
    first = _session(admin_engine, account)
    auth.clock.advance(timedelta(minutes=20))
    assert auth.client.get(ME, headers=BACKGROUND).status_code == 200
    auth.clock.advance(timedelta(minutes=9, seconds=59))  # 마지막 실제 조작(로그인) + 29:59
    assert auth.client.get(ME, headers=BACKGROUND).status_code == 200
    assert _session(admin_engine, account) == first  # last_seen_at·idle_expires_at 불변
    auth.clock.advance(timedelta(seconds=1))  # 로그인 + 30:00 = 유휴 만료(경계 포함)
    res = auth.client.get(ME, headers=BACKGROUND)
    assert res.status_code == 401 and res.json()["code"] == "SESSION_EXPIRED"
    assert res.json()["nextAction"] == "LOGIN"


def test_get_without_header_still_extends(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    assert login(auth.client, account).status_code == 200
    first = _session(admin_engine, account)
    auth.clock.advance(timedelta(minutes=20))
    assert auth.client.get(ME).status_code == 200
    second = _session(admin_engine, account)
    assert second["last_seen_at"] == first["last_seen_at"] + timedelta(minutes=20)
    assert second["idle_expires_at"] == first["idle_expires_at"] + timedelta(minutes=20)
    # 실제 조작 뒤의 배경 조회는 그 시각 기준으로 만료를 계산한다
    auth.clock.advance(timedelta(minutes=29))
    assert auth.client.get(ME, headers=BACKGROUND).status_code == 200
    auth.clock.advance(timedelta(minutes=1))
    assert auth.client.get(ME, headers=BACKGROUND).status_code == 401


def _probe_router() -> APIRouter:
    router = APIRouter()

    @router.api_route("/api/v1/bg-probe", methods=["POST", "PUT", "PATCH", "DELETE"])
    def probe(runner: CommandRunnerDep) -> Any:
        return runner.run(
            Command(
                authorize=lambda ctx: None,
                execute=lambda ctx: CommandResult({"ok": True}, status=200),
            )
        )

    return router


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_header_is_ignored_on_non_get_requests(
    make_auth_app: AuthAppFactory, account: Account, admin_engine: Engine, method: str
) -> None:
    auth = make_auth_app()
    auth.app.include_router(_probe_router())
    csrf = login(auth.client, account).json()["csrfToken"]
    first = _session(admin_engine, account)
    auth.clock.advance(timedelta(minutes=25))
    res = auth.client.request(
        method, "/api/v1/bg-probe", headers={**BACKGROUND, "X-CSRF-Token": csrf}
    )
    assert res.status_code == 200, res.text
    after = _session(admin_engine, account)
    assert after["last_seen_at"] == first["last_seen_at"] + timedelta(minutes=25)
    assert after["idle_expires_at"] == first["idle_expires_at"] + timedelta(minutes=25)
    auth.clock.advance(timedelta(minutes=29))  # 갱신 덕분에 배경 GET도 아직 유효
    assert auth.client.get(ME, headers=BACKGROUND).status_code == 200


@pytest.mark.parametrize("value", ["0", "2", "true", "yes", "11", ""])
def test_only_the_exact_value_one_counts(
    auth: AuthApp, account: Account, admin_engine: Engine, value: str
) -> None:
    assert login(auth.client, account).status_code == 200
    first = _session(admin_engine, account)
    auth.clock.advance(timedelta(minutes=20))
    assert auth.client.get(ME, headers={"X-Background-Request": value}).status_code == 200
    second = _session(admin_engine, account)
    assert second["last_seen_at"] == first["last_seen_at"] + timedelta(minutes=20), value
    assert second["idle_expires_at"] == first["idle_expires_at"] + timedelta(minutes=20), value


def test_absolute_expiry_still_applies_to_background_gets(
    make_auth_app: AuthAppFactory, account: Account
) -> None:
    app = make_auth_app(session_absolute_timeout_hours=1)
    assert login(app.client, account).status_code == 200
    for _ in range(2):  # 실제 조작으로 유휴는 계속 연장
        app.clock.advance(timedelta(minutes=20))
        assert app.client.get(ME).status_code == 200
    app.clock.advance(timedelta(minutes=19))  # 발급 + 59분
    assert app.client.get(ME, headers=BACKGROUND).status_code == 200
    app.clock.advance(timedelta(minutes=1))  # 발급 + 60분 = 절대 만료
    res = app.client.get(ME, headers=BACKGROUND)
    assert res.status_code == 401 and res.json()["code"] == "SESSION_EXPIRED"


def test_password_change_enforcement_and_permissions_still_apply(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    assert login(auth.client, account).status_code == 200
    with admin_engine.begin() as conn:
        conn.execute(
            text("UPDATE app_user SET must_change_password = true WHERE id = :id"),
            {"id": account.user_id},
        )
    blocked = auth.client.get("/api/v1/accounts", headers=BACKGROUND)
    assert blocked.status_code == 403 and blocked.json()["code"] == "PASSWORD_CHANGE_REQUIRED"
    assert auth.client.get(ME, headers=BACKGROUND).status_code == 200  # 허용 경로
    with admin_engine.begin() as conn:
        conn.execute(
            text("UPDATE app_user SET must_change_password = false WHERE id = :id"),
            {"id": account.user_id},
        )
    denied = auth.client.get("/api/v1/accounts", headers=BACKGROUND)  # 권한 검사는 그대로
    assert denied.status_code == 403 and denied.json()["code"] == "FORBIDDEN"
    assert auth.new_client().get(ME, headers=BACKGROUND).status_code == 401  # 세션 없음은 그대로


def test_background_gets_write_nothing_to_the_session_row(auth: AuthApp, account: Account) -> None:
    assert login(auth.client, account).status_code == 200
    statements: list[str] = []

    def before(*args: Any) -> None:
        statements.append(str(args[2]))

    event.listen(Engine, "before_cursor_execute", before)
    try:
        for _ in range(3):
            auth.clock.advance(timedelta(minutes=5))
            assert auth.client.get(ME, headers=BACKGROUND).status_code == 200
        background = [s for s in statements if "user_session" in s and "UPDATE" in s.upper()]
        assert background == [], background
        statements.clear()
        assert auth.client.get(ME).status_code == 200
        normal = [s for s in statements if "user_session" in s and "UPDATE" in s.upper()]
        assert len(normal) == 1  # 비교용: 헤더 없는 GET은 갱신 UPDATE가 있다
    finally:
        event.remove(Engine, "before_cursor_execute", before)
