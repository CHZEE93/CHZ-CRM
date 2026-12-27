"""본인 비밀번호 변경의 현재 비밀번호 오입력 제한 — 세션을 탈취해도 현재 비밀번호를 무제한 추측하지 못한다.

로그인 실패 제한과 같은 단계(P7: 5회 1분, 10회 5분, 15회부터 5회마다 15분)를 쓰되
`login_throttle`의 **사용자 기준 별도 키**(`tokens.password_change_key`)로 센다 — 로그인 잠금과
서로 영향이 없다. 초과하면 429 `ACCOUNT_LOCKED` + `Retry-After`.
mustChangePassword 세션·두 사용자 독립은 `tests/admin/test_password_change_throttle.py`.
"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import Engine, text

from chz_crm.modules.iam.application.tokens import password_change_key
from chz_crm.modules.iam.public import SecurityEventReason, SecurityEventType
from chz_crm.shared.model import new_id
from tests.conftest import T0
from tests.f04.conftest import (
    TEST_THROTTLE_KEY,
    Account,
    AuthApp,
    AuthAppFactory,
    create_account,
    login,
    throttle_key,
    throttle_row,
    user_row,
)

PASSWORD_URL = "/api/v1/auth/password"
NEW_PASSWORD = "a-brand-new-password-1"
WIDE_POOLS = {"db_pool_size": 5, "db_aux_pool_size": 5, "db_aux_pool_timeout_seconds": 30.0}
LONG_WAIT = 30


def pw_row(admin_engine: Engine, user_id: UUID) -> dict[str, Any]:
    """그 사용자의 비밀번호 변경 오입력 상태. 행이 없으면 횟수 0·잠금 없음."""
    with admin_engine.connect() as conn:
        row = (
            conn.execute(
                text("SELECT * FROM login_throttle WHERE key_hash = :k"),
                {"k": password_change_key(TEST_THROTTLE_KEY, user_id)},
            )
            .mappings()
            .one_or_none()
        )
    return dict(row) if row is not None else {"failed_count": 0, "locked_until": None}


def session_of(auth: AuthApp, account: Account) -> tuple[Any, str]:
    client = auth.new_client()
    res = login(client, account)
    assert res.status_code == 200
    return client, res.json()["csrfToken"]


def change(client: Any, csrf: str, current: str, new: str = NEW_PASSWORD) -> Any:
    return client.post(
        PASSWORD_URL,
        json={"currentPassword": current, "newPassword": new},
        headers={"X-CSRF-Token": csrf},
    )


def fail_n(client: Any, csrf: str, n: int, *, start: int = 0) -> list[int]:
    return [change(client, csrf, f"bad-{i}").status_code for i in range(start, start + n)]


# ---------------------------------------------------------------- 재현·경계


def test_boundary_5th_wrong_is_422_and_6th_is_429_with_retry_after(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    """수정 전에는 한도 없이 계속 422였다. 단계 전체는 test_login_lock_steps.py."""
    client, csrf = session_of(auth, account)
    assert fail_n(client, csrf, 4) == [422] * 4
    assert pw_row(admin_engine, account.user_id)["failed_count"] == 4
    assert change(client, csrf, "bad-4").status_code == 422  # 5번째 → 1분 잠금
    assert pw_row(admin_engine, account.user_id)["locked_until"] is not None
    locked = change(client, csrf, "bad-5")
    assert locked.status_code == 429
    body = locked.json()
    assert body["code"] == "ACCOUNT_LOCKED" and body["nextAction"] == "RETRY_LATER"
    assert locked.headers["retry-after"] == "60"
    assert locked.headers["content-type"].startswith("application/problem+json")
    auth.clock.advance(timedelta(seconds=59))
    assert change(client, csrf, "bad-6").headers["retry-after"] == "1"


def test_correct_current_password_is_also_429_while_locked_then_works_after_expiry(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    fail_n(client, csrf, 5)
    locked = change(client, csrf, account.password)  # 맞는 비밀번호도 잠금
    assert locked.status_code == 429 and locked.json()["code"] == "ACCOUNT_LOCKED"
    assert user_row(admin_engine, account.user_id)["password_hash"] is not None
    assert login(auth.new_client(), account).status_code == 200  # 비밀번호는 그대로

    auth.clock.advance(timedelta(minutes=1))  # 잠금 만료
    done = change(client, csrf, account.password)
    assert done.status_code == 204
    assert pw_row(admin_engine, account.user_id)["failed_count"] == 0


def test_after_expiry_the_count_continues(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    fail_n(client, csrf, 5)
    auth.clock.advance(timedelta(minutes=1))
    assert change(client, csrf, "bad-x").status_code == 422
    row = pw_row(admin_engine, account.user_id)
    assert row["failed_count"] == 6 and row["locked_until"] is None  # 횟수 보존(P7 §3-3)


def test_success_resets_the_counter(auth: AuthApp, account: Account, admin_engine: Engine) -> None:
    client, csrf = session_of(auth, account)
    assert fail_n(client, csrf, 4) == [422] * 4
    assert change(client, csrf, account.password).status_code == 204
    with admin_engine.connect() as conn:  # 행 삭제 = 초기화
        assert (
            conn.execute(
                text("SELECT count(*) FROM login_throttle WHERE key_hash = :k"),
                {"k": password_change_key(TEST_THROTTLE_KEY, account.user_id)},
            ).scalar_one()
            == 0
        )
    # 새 비밀번호로 다시 4회 틀려도 잠기지 않는다
    assert [change(client, csrf, f"bad-{i}").status_code for i in range(4)] == [422] * 4
    assert pw_row(admin_engine, account.user_id)["locked_until"] is None


# ---------------------------------------------------------------- 세지 않는 것·검사 순서


def test_schema_errors_and_same_password_are_not_counted(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    for _ in range(25):
        short = change(client, csrf, "bad", "short")  # 새 비밀번호 12자 미만 = 스키마 오류
        assert short.status_code == 422
        same = change(client, csrf, account.password, account.password)  # 현재와 같음(현재는 맞음)
        assert same.status_code == 422
    assert pw_row(admin_engine, account.user_id)["failed_count"] == 0


def test_wrong_current_with_same_new_password_counts_once(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    res = change(client, csrf, "wrong-password-123", "wrong-password-123")
    assert res.status_code == 422
    assert {e["field"] for e in res.json()["errors"]} == {"currentPassword", "newPassword"}
    assert pw_row(admin_engine, account.user_id)["failed_count"] == 1


def test_check_order_auth_then_csrf_then_throttle_then_schema(
    auth: AuthApp, account: Account
) -> None:
    anonymous = auth.new_client()
    assert anonymous.post(PASSWORD_URL, json={}).status_code == 401  # 인증이 먼저(잠금과 무관)
    client, csrf = session_of(auth, account)
    fail_n(client, csrf, 5)
    no_csrf = client.post(PASSWORD_URL, json={"currentPassword": "x", "newPassword": NEW_PASSWORD})
    assert no_csrf.status_code == 403  # CSRF가 제한 확인보다 먼저
    broken = client.post(
        PASSWORD_URL,
        json={"currentPassword": "", "newPassword": "short"},
        headers={"X-CSRF-Token": csrf},
    )
    assert broken.status_code == 429  # 제한 확인이 스키마 검증보다 먼저


# ---------------------------------------------------------------- 로그인 제한과 비간섭


def test_password_change_lock_does_not_lock_login(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    fail_n(client, csrf, 5)
    assert change(client, csrf, account.password).status_code == 429
    assert throttle_row(admin_engine, account.email)["failed_count"] == 0  # 로그인 키는 그대로
    assert login(auth.new_client(), account).status_code == 200


def test_login_lock_does_not_block_password_change_and_counters_are_separate(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    other = auth.new_client()
    for i in range(5):
        assert login(other, account, f"bad-{i}").status_code == 401
    assert login(other, account).status_code == 429  # 로그인은 잠김
    assert throttle_row(admin_engine, account.email)["locked_until"] is not None
    assert pw_row(admin_engine, account.user_id)["failed_count"] == 0
    assert change(client, csrf, "bad").status_code == 422  # 기존 세션의 비밀번호 변경은 계속 된다
    assert change(client, csrf, account.password).status_code == 204
    assert (
        throttle_row(admin_engine, account.email)["locked_until"] is not None
    )  # 로그인 잠금 그대로


def test_keys_are_in_separate_namespaces() -> None:
    uid = new_id()
    assert password_change_key(TEST_THROTTLE_KEY, uid) != throttle_key(str(uid))
    assert len(password_change_key(TEST_THROTTLE_KEY, uid)) == 64
    assert password_change_key(TEST_THROTTLE_KEY, uid) != password_change_key(
        TEST_THROTTLE_KEY, new_id()
    )


# ---------------------------------------------------------------- 보안 이벤트


def test_security_events_for_wrong_limit_and_locked(auth: AuthApp, account: Account) -> None:
    client, csrf = session_of(auth, account)
    auth.recorder.events.clear()
    fail_n(client, csrf, 5)
    change(client, csrf, account.password)  # 잠금 중 거부
    mine = [e for e in auth.recorder.events if e.user_id == account.user_id]
    types = [(e.event_type, e.reason) for e in mine]
    assert (
        types[:4]
        == [(SecurityEventType.PASSWORD_CHANGE_FAILED, SecurityEventReason.WRONG_PASSWORD)] * 4
    )
    assert types[4:] == [
        (SecurityEventType.PASSWORD_CHANGE_FAILED, SecurityEventReason.WRONG_PASSWORD),
        (SecurityEventType.ACCOUNT_LOCKED, SecurityEventReason.TOO_MANY_FAILURES),  # 한도 도달
        (SecurityEventType.PASSWORD_CHANGE_FAILED, SecurityEventReason.ACCOUNT_LOCKED),  # 잠금 중
    ]
    locked_event = mine[5]
    assert locked_event.detail == {"scope": "PASSWORD_CHANGE"}
    assert all(e.session_id is not None for e in mine if e.session_id)
    # 한도 도달에도 다른 세션은 폐기하지 않는다(범위 밖)
    assert login(auth.new_client(), account).status_code == 200
    assert client.get("/api/v1/auth/me").status_code == 200


def test_pre_check_rejection_while_locked_is_not_a_new_failure_count(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client, csrf = session_of(auth, account)
    fail_n(client, csrf, 5)
    before = pw_row(admin_engine, account.user_id)
    for _ in range(5):
        assert change(client, csrf, "bad").status_code == 429
    assert pw_row(admin_engine, account.user_id) == before  # 잠금 중에는 횟수·잠금 시각 불변


# ---------------------------------------------------------------- 만료 정리


def test_expired_password_change_locks_are_purged(
    auth: AuthApp, account: Account, admin_engine: Engine, owner_engine: Engine
) -> None:
    """정리 작업은 키 종류를 가리지 않는다: 잠금이 끝나고 마지막 실패 뒤 24시간이 지난 비밀번호 변경 행도 다른 시도가
    지운다(P7 §3-4 — 끝난 지 얼마 안 된 잠금 행은 횟수를 이어 가므로 남는다, test_login_lock_steps.py)."""
    victim = create_account(owner_engine)
    key = password_change_key(TEST_THROTTLE_KEY, victim.user_id)
    with admin_engine.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO login_throttle (key_hash, failed_count, locked_until, updated_at) "
                "VALUES (:k, 20, :l, :t)"
            ),
            {"k": key, "l": T0 - timedelta(hours=24), "t": T0 - timedelta(hours=24, minutes=15)},
        )
    client, csrf = session_of(auth, account)
    change(client, csrf, "bad")  # 다른 사용자의 시도가 정리를 부른다
    with admin_engine.connect() as conn:
        left = conn.execute(
            text("SELECT count(*) FROM login_throttle WHERE key_hash = :k"), {"k": key}
        ).scalar_one()
    assert left == 0


# ---------------------------------------------------------------- 동시성(독립 커넥션)


def _sessions(auth: AuthApp, account: Account, n: int) -> list[tuple[Any, str]]:
    return [session_of(auth, account) for _ in range(n)]


def _concurrent_changes(sessions: list[tuple[Any, str]], currents: list[str]) -> list[int]:
    barrier = threading.Barrier(len(currents))

    def go(i: int) -> int:
        client, csrf = sessions[i]
        barrier.wait(LONG_WAIT)
        return int(change(client, csrf, currents[i]).status_code)

    with ThreadPoolExecutor(max_workers=len(currents)) as pool:
        return list(pool.map(go, range(len(currents))))


def test_concurrent_wrong_attempts_are_all_counted(
    make_auth_app: AuthAppFactory, owner_engine: Engine, admin_engine: Engine
) -> None:
    n = 6
    auth = make_auth_app(login_lock_steps=((50, 60),), **WIDE_POOLS)  # 한도 밖에서 유실만 본다
    for _ in range(4):
        acct = create_account(owner_engine)
        sessions = _sessions(auth, acct, n)
        codes = _concurrent_changes(sessions, [f"bad-{i}" for i in range(n)])
        assert codes == [422] * n
        assert pw_row(admin_engine, acct.user_id)["failed_count"] == n  # 유실 없음


def test_concurrent_wrong_attempts_never_pass_the_limit(
    make_auth_app: AuthAppFactory, owner_engine: Engine, admin_engine: Engine
) -> None:
    """한도 5: 동시에 틀린 12건 → 정확히 5건만 현재 비밀번호를 확인(422), 나머지 7건은 전부 429.
    (확인 전에 잠금을 보지 않고 동시에 통과시키면 12건이 모두 확인돼 422가 12건이 된다.)"""
    auth = make_auth_app(**WIDE_POOLS)  # 기본 첫 단계 5회
    for _ in range(4):
        acct = create_account(owner_engine)
        sessions = _sessions(auth, acct, 12)
        codes = _concurrent_changes(sessions, [f"bad-{i}" for i in range(12)])
        assert codes.count(422) == 5 and codes.count(429) == 7, codes
        assert pw_row(admin_engine, acct.user_id)["locked_until"] is not None


def test_correct_password_racing_with_the_limit_is_never_checked_past_it(
    make_auth_app: AuthAppFactory, owner_engine: Engine, admin_engine: Engine
) -> None:
    """한도 직전(4회)에서 틀린 시도와 맞는 시도가 동시에 오면 둘 중 하나만 확인된다 — 맞는 쪽이 뒤면 429."""
    auth = make_auth_app(**WIDE_POOLS)  # 기본 첫 단계 5회
    for _ in range(4):
        acct = create_account(owner_engine)
        sessions = _sessions(auth, acct, 2)
        with admin_engine.begin() as conn:
            conn.execute(
                text(
                    "INSERT INTO login_throttle (key_hash, failed_count, locked_until, updated_at) "
                    "VALUES (:k, 4, NULL, :t)"
                ),
                {"k": password_change_key(TEST_THROTTLE_KEY, acct.user_id), "t": T0},
            )
        codes = _concurrent_changes(sessions, ["bad-1", acct.password])
        assert codes in ([422, 429], [422, 204]), codes  # 틀린 쪽이 먼저면 맞는 쪽은 429(잠금)


def test_concurrent_requests_with_lock_wait_never_500(
    make_auth_app: AuthAppFactory, owner_engine: Engine
) -> None:
    auth = make_auth_app(**WIDE_POOLS)
    acct = create_account(owner_engine)
    sessions = _sessions(auth, acct, 3)
    codes = _concurrent_changes(sessions, [acct.password, "bad-1", "bad-2"])
    assert all(c in (204, 422, 401) for c in codes), codes  # 성공이 다른 세션을 폐기하면 401 가능
    assert 500 not in codes
