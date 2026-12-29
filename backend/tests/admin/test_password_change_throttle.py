"""비밀번호 변경 현재 비밀번호 오입력 제한 — 변경 강제(mustChangePassword) 세션·사용자 독립·실제 보안 이벤트 기록.

한도·잠금·초기화·로그인 비간섭·동시성은 `tests/f04/test_password_change_throttle.py`(시각을 움직이는 대역 앱).
여기는 실제 앱(`env`) 위에서 같은 규칙이 변경 강제 세션에도 같게 적용되는지와 `security_event` 행을 본다.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text

from tests.admin.conftest import INITIAL_PASSWORD, PASSWORD_URL, create_user, login_unsettled
from tests.customer.conftest import Env

NEW_PASSWORD = "brand-new-pw-987654"
LIMIT = 5  # 설정 기본값 첫 단계(login_lock_steps, P7 §3: 5회 1분)


def _change(client: Any, csrf: str, current: str, new: str = NEW_PASSWORD) -> Any:
    return client.post(
        PASSWORD_URL,
        json={"currentPassword": current, "newPassword": new},
        headers={"X-CSRF-Token": csrf},
    )


def _event_rows(env: Env, user_id: UUID, event_type: str) -> list[Any]:
    with env.owner_engine.connect() as conn:
        return list(
            conn.execute(
                text(
                    "SELECT outcome, reason, session_id, to_jsonb(security_event)::text AS raw "
                    "FROM security_event WHERE user_id = :u AND event_type = :t ORDER BY occurred_at"
                ),
                {"u": user_id, "t": event_type},
            ).all()
        )


def test_must_change_password_session_is_throttled_the_same_way(env: Env) -> None:
    admin = env.user("A", "admin")
    created = create_user(admin)
    client, csrf = login_unsettled(env, created)  # mustChangePassword 세션
    assert client is not None
    user_id = UUID(created["id"])
    assert client.get("/api/v1/auth/me").json()["mustChangePassword"] is True

    assert [_change(client, csrf, f"bad-{i}").status_code for i in range(LIMIT)] == [422] * LIMIT
    locked = _change(client, csrf, INITIAL_PASSWORD)  # 맞는 초기 비밀번호도 잠금
    assert locked.status_code == 429
    assert locked.json()["code"] == "ACCOUNT_LOCKED" and int(locked.headers["retry-after"]) >= 1
    # 변경 강제 가드는 그대로: 허용 경로 밖은 403, /auth/me는 허용
    assert client.get("/api/v1/accounts").json()["code"] == "PASSWORD_CHANGE_REQUIRED"
    assert client.get("/api/v1/auth/me").json()["mustChangePassword"] is True

    failed = _event_rows(env, user_id, "PASSWORD_CHANGE_FAILED")
    assert [r.reason for r in failed] == ["WRONG_PASSWORD"] * LIMIT + ["ACCOUNT_LOCKED"]
    assert all(r.outcome == "FAILED" and r.session_id is not None for r in failed)
    locked_events = _event_rows(env, user_id, "ACCOUNT_LOCKED")
    assert len(locked_events) == 1 and locked_events[0].reason == "TOO_MANY_FAILURES"
    assert '"PASSWORD_CHANGE"' in locked_events[0].raw  # detail.scope
    for row in failed + locked_events:
        assert INITIAL_PASSWORD not in row.raw and "bad-0" not in row.raw


def test_two_users_are_independent(env: Env) -> None:
    admin = env.user("A", "admin")
    first, second = create_user(admin), create_user(admin)
    c1, csrf1 = login_unsettled(env, first)
    c2, csrf2 = login_unsettled(env, second)
    assert c1 is not None and c2 is not None
    for i in range(LIMIT):
        _change(c1, csrf1, f"bad-{i}")
    assert _change(c1, csrf1, INITIAL_PASSWORD).status_code == 429
    assert _change(c2, csrf2, "bad").status_code == 422  # 다른 사용자는 영향 없음
    assert _change(c2, csrf2, INITIAL_PASSWORD).status_code == 204
    assert _change(c1, csrf1, INITIAL_PASSWORD).status_code == 429  # 첫 사용자는 여전히 잠김
