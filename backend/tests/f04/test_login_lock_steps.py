"""P7 BE-3 로그인 실패 단계별 잠금(설계 P7-security-usability §3, owner-decisions §8 C-2·C-4).

5회 → 1분, 10회 → 5분, 15회와 그 뒤 5회마다 → 15분. 잠금이 끝나도 횟수는 남고(해제 이벤트 1건), 잠긴 동안의 시도는
세지 않는다. 성공·마지막 실패 뒤 24시간이면 0. 정리는 잠겨 있지 않고 24시간 지난 행만. 비밀번호 변경도 같은 단계
(변경만 잠금, 세션 유지). 있는·없는·비활성 계정의 응답은 모든 단계에서 같다. 시각은 FrozenClock으로 옮긴다.
"""

from __future__ import annotations

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from chz_crm.modules.iam.application.tokens import password_change_key
from chz_crm.modules.iam.domain.auth import LockoutPolicy
from chz_crm.modules.iam.public import SecurityEventReason, SecurityEventType, unlock_account
from chz_crm.shared.config import Settings
from chz_crm.shared.model import new_id
from tests.conftest import T0
from tests.f04.conftest import (
    LOGIN,
    PASSWORD,
    SAME_ORIGIN,
    TEST_THROTTLE_KEY,
    Account,
    AuthApp,
    AuthAppFactory,
    create_account,
    login,
    throttle_key,
    throttle_row,
)

E = SecurityEventType
WIDE_POOLS = {"db_pool_size": 5, "db_aux_pool_size": 5, "db_aux_pool_timeout_seconds": 30.0}
LONG_WAIT = 30
DEFAULT = LockoutPolicy(
    steps=((5, timedelta(minutes=1)), (10, timedelta(minutes=5)), (15, timedelta(minutes=15)))
)
#: 실패 횟수 → 그 실패가 거는 잠금(초). 설계 §3 "시험할 것"의 경계
BOUNDARIES = {4: None, 5: 60, 6: None, 9: None, 10: 300, 14: None, 15: 900, 19: None, 20: 900}
#: Settings 필수 접속 값(가상, 접속하지 않는다)
FAKE_DB: dict[str, Any] = {
    "db_host": "db.invalid",
    "db_name": "x",
    "db_user": "x",
    "db_password": "test-only",
}


# ---------------------------------------------------------------- 순수 규칙·설정


@pytest.mark.parametrize(("count", "seconds"), [*BOUNDARIES.items(), (24, None), (25, 900)])
def test_lock_for_each_boundary(count: int, seconds: int | None) -> None:
    expected = timedelta(seconds=seconds) if seconds is not None else None
    assert DEFAULT.lock_for(count) == expected


def test_repeat_interval_and_cap() -> None:
    assert DEFAULT.repeat_every == 5
    locks = [DEFAULT.lock_for(n) for n in range(1, 101)]
    assert max(d for d in locks if d is not None) == timedelta(minutes=15)  # 상한, 영구 잠금 없음
    assert [n for n in range(1, 101) if locks[n - 1] is not None] == list(range(5, 101, 5))
    single = LockoutPolicy(steps=((3, timedelta(seconds=10)),))
    assert [n for n in range(1, 10) if single.lock_for(n)] == [3, 6, 9]


@pytest.mark.parametrize(
    "steps",
    [(), ((0, timedelta(seconds=1)),), ((5, timedelta(1)), (5, timedelta(2)))],
)
def test_policy_rejects_bad_steps(steps: Any) -> None:
    with pytest.raises(ValueError):
        LockoutPolicy(steps=steps)


def test_settings_default_and_removed_names_fail_loudly(monkeypatch: pytest.MonkeyPatch) -> None:
    assert Settings(**FAKE_DB).login_lock_steps == ((5, 60), (10, 300), (15, 900))
    monkeypatch.setenv("CRM_LOGIN_LOCK_STEPS", "[[3,30],[6,120]]")
    assert Settings(**FAKE_DB).login_lock_steps == ((3, 30), (6, 120))
    monkeypatch.delenv("CRM_LOGIN_LOCK_STEPS")
    for name in ("CRM_LOGIN_MAX_FAILURES", "CRM_LOGIN_LOCK_SECONDS"):
        monkeypatch.setenv(name, "20")
        with pytest.raises(ValueError, match=name):
            Settings(**FAKE_DB)
        monkeypatch.delenv(name)
    for bad in (((10, 60), (5, 300)), ((5, 60), (5, 300)), ((0, 60),), ((5, 0),), ()):
        with pytest.raises(ValueError, match="CRM_LOGIN_LOCK_STEPS"):
            Settings(**FAKE_DB, login_lock_steps=bad)


# ---------------------------------------------------------------- 로그인: 단계·응답 동일성


def _attempt(client: TestClient, email: str, password: str) -> Any:
    return client.post(LOGIN, json={"email": email, "password": password})


def _shape(res: Any) -> tuple[int, dict[str, Any], str | None, str | None]:
    """응답에서 계정마다 같아야 하는 것: 상태, 본문(traceId 제외), Retry-After, 쿠키 설정 유무."""
    body = dict(res.json())
    body.pop("traceId", None)
    cookie = "set" if res.headers.get("set-cookie") else None
    return res.status_code, body, res.headers.get("retry-after"), cookie


def test_steps_for_known_unknown_and_inactive_accounts_are_identical(
    auth: AuthApp, owner_engine: Engine, admin_engine: Engine
) -> None:
    """1~20번째 실패를 셋이 함께 겪는다: 매 실패의 응답, 잠금이 걸리는 횟수·Retry-After, 잠긴 동안의 429가 같다."""
    known = create_account(owner_engine)
    inactive = create_account(owner_engine, user_status="INACTIVE", membership_status="INACTIVE")
    unknown = f"nobody-{new_id()}@f04.test"
    emails = [known.email, inactive.email, unknown]
    waits: dict[int, int] = {}
    for n in range(1, 21):
        shapes = [_shape(_attempt(auth.client, e, f"bad-{n}")) for e in emails]
        assert shapes[0] == shapes[1] == shapes[2], n
        assert shapes[0][0] == 401, n
        rows = [throttle_row(admin_engine, e) for e in emails]
        assert {r["failed_count"] for r in rows} == {n}
        locked = rows[0]["locked_until"]
        assert all(r["locked_until"] == locked for r in rows), n
        if locked is None:
            continue
        # 잠긴 동안: 맞는 비밀번호도 같은 429, 횟수는 늘지 않는다
        held = [_shape(_attempt(auth.client, e, PASSWORD)) for e in emails]
        assert held[0] == held[1] == held[2], n
        assert held[0][0] == 429 and held[0][1]["code"] == "ACCOUNT_LOCKED"
        assert held[0][2] is not None
        waits[n] = int(held[0][2])
        assert {throttle_row(admin_engine, e)["failed_count"] for e in emails} == {n}
        auth.clock.set(locked)  # 잠금 끝
    assert waits == {n: s for n, s in BOUNDARIES.items() if s is not None}


def test_retry_after_per_step_and_lock_expiry_keeps_the_count(
    auth: AuthApp, admin_engine: Engine
) -> None:
    email = f"steps-{new_id()}@f04.test"
    waits: dict[int, int] = {}
    for n in range(1, 21):
        assert _attempt(auth.client, email, f"bad-{n}").status_code == 401
        row = throttle_row(admin_engine, email)
        assert row["failed_count"] == n  # 잠금이 끝나도 이어진다
        if row["locked_until"] is not None:
            res = _attempt(auth.client, email, "while-locked")
            assert res.status_code == 429
            waits[n] = int(res.headers["retry-after"])
            auth.clock.set(row["locked_until"])
    assert waits == {n: s for n, s in BOUNDARIES.items() if s is not None}


def test_one_unlock_event_per_expired_lock(auth: AuthApp, account: Account) -> None:
    for i in range(5):
        login(auth.client, account, f"bad-{i}")
    auth.clock.advance(timedelta(minutes=1))
    auth.recorder.events.clear()
    for i in range(3):  # 해제 뒤 여러 번 실패해도 해제 이벤트는 한 번
        assert login(auth.client, account, f"again-{i}").status_code == 401
    unlocks = [e for e in auth.recorder.events if e.event_type is E.ACCOUNT_UNLOCKED]
    assert len(unlocks) == 1 and unlocks[0].reason is SecurityEventReason.LOCK_EXPIRED


def test_success_resets_and_24h_without_failure_restarts(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    for i in range(5):
        login(auth.client, account, f"bad-{i}")
    auth.clock.advance(timedelta(minutes=1))
    assert login(auth.client, account).status_code == 200
    assert throttle_row(admin_engine, account.email)["failed_count"] == 0  # 성공 = 0
    for i in range(9):  # 성공 뒤 다시 9회: 5회째 1분 잠금, 그 뒤 4회
        if i == 5:
            auth.clock.advance(timedelta(minutes=1))
        login(auth.client, account, f"b-{i}")
    assert throttle_row(admin_engine, account.email)["failed_count"] == 9
    auth.clock.advance(timedelta(hours=23, minutes=59))
    login(auth.client, account, "b-10")  # 24시간 이내: 10번째 → 5분 잠금
    row = throttle_row(admin_engine, account.email)
    assert row["failed_count"] == 10 and row["locked_until"] is not None

    other = f"stale-{new_id()}@f04.test"
    for i in range(4):
        _attempt(auth.client, other, f"x-{i}")
    auth.clock.advance(timedelta(hours=24))  # 마지막 실패 뒤 24시간
    _attempt(auth.client, other, "x-5")
    row = throttle_row(admin_engine, other)
    assert row["failed_count"] == 1 and row["locked_until"] is None  # 0에서 다시


def test_other_key_attempts_do_not_purge_a_just_ended_lock(
    auth: AuthApp, admin_engine: Engine
) -> None:
    locked = f"ended-{new_id()}@f04.test"
    for i in range(10):
        _attempt(auth.client, locked, f"bad-{i}")
        if i == 4:
            auth.clock.advance(timedelta(minutes=1))
    auth.clock.advance(timedelta(minutes=5))  # 10회째 5분 잠금이 끝남
    _attempt(auth.client, f"other-{new_id()}@f04.test", "x")  # 다른 키의 시도 = 정리
    assert (
        throttle_row(admin_engine, locked)["failed_count"] == 10
    )  # 남아서 다음 단계의 근거가 된다
    for i in range(5):
        _attempt(auth.client, locked, f"more-{i}")
    row = throttle_row(admin_engine, locked)
    assert row["failed_count"] == 15
    assert row["locked_until"] == auth.clock.now() + timedelta(minutes=15)


# ---------------------------------------------------------------- 전환(옛 행)


def _seed(admin_engine: Engine, key: str, failed: int, locked_until: Any = None) -> None:
    with admin_engine.begin() as conn:
        conn.execute(text("DELETE FROM login_throttle WHERE key_hash = :k"), {"k": key})
        conn.execute(
            text(
                "INSERT INTO login_throttle (key_hash, failed_count, locked_until, updated_at) "
                "VALUES (:k, :f, :l, :t)"
            ),
            {"k": key, "f": failed, "l": locked_until, "t": T0},
        )


@pytest.mark.parametrize(
    ("old_count", "next_lock_at", "seconds"),
    [(1, 5, 60), (4, 5, 60), (7, 10, 300), (12, 15, 900), (19, 20, 900)],
)
def test_old_rows_continue_to_the_next_step(
    auth: AuthApp, admin_engine: Engine, old_count: int, next_lock_at: int, seconds: int
) -> None:
    """옛 규칙(20회·1분)의 행(횟수 1~19)은 그대로 이어져 다음 단계 횟수에서 그 단계로 잠긴다."""
    email = f"old-{new_id()}@f04.test"
    _seed(admin_engine, throttle_key(email), old_count)
    for n in range(old_count + 1, next_lock_at + 1):
        assert _attempt(auth.client, email, f"bad-{n}").status_code == 401
    row = throttle_row(admin_engine, email)
    assert row["failed_count"] == next_lock_at
    assert row["locked_until"] == auth.clock.now() + timedelta(seconds=seconds)


def test_old_running_one_minute_lock_ends_at_its_time(auth: AuthApp, admin_engine: Engine) -> None:
    email = f"old-locked-{new_id()}@f04.test"
    _seed(admin_engine, throttle_key(email), 20, T0 + timedelta(seconds=30))
    assert _attempt(auth.client, email, "x").headers["retry-after"] == "30"
    auth.clock.advance(timedelta(seconds=30))
    assert _attempt(auth.client, email, "x").status_code == 401  # 21번째, 잠금 없음
    assert throttle_row(admin_engine, email)["failed_count"] == 21


# ---------------------------------------------------------------- 비밀번호 변경: 같은 단계, 변경만 잠금


def test_password_change_uses_the_same_steps_and_keeps_the_session(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    client = auth.new_client()
    res = login(client, account)
    csrf = res.json()["csrfToken"]

    def change(current: str) -> Any:
        return client.post(
            "/api/v1/auth/password",
            json={"currentPassword": current, "newPassword": "a-brand-new-password-1"},
            headers={"X-CSRF-Token": csrf},
        )

    def pw_row() -> dict[str, Any]:
        with admin_engine.connect() as conn:
            row = (
                conn.execute(
                    text("SELECT * FROM login_throttle WHERE key_hash = :k"),
                    {"k": password_change_key(TEST_THROTTLE_KEY, account.user_id)},
                )
                .mappings()
                .one()
            )
        return dict(row)

    waits: dict[int, int] = {}
    for n in range(1, 16):
        assert change(f"bad-{n}").status_code == 422
        row = pw_row()
        assert row["failed_count"] == n
        if row["locked_until"] is not None:
            locked = change(account.password)
            assert locked.status_code == 429 and locked.json()["code"] == "ACCOUNT_LOCKED"
            waits[n] = int(locked.headers["retry-after"])
            assert client.get("/api/v1/auth/me").status_code == 200  # 세션은 그대로
            assert login(auth.new_client(), account).status_code == 200  # 로그인은 잠기지 않음
            auth.clock.set(row["locked_until"])
    assert waits == {5: 60, 10: 300, 15: 900}
    assert throttle_row(admin_engine, account.email)["failed_count"] == 0  # 로그인 키와 별개


# ---------------------------------------------------------------- 동시 실패(독립 커넥션)


def _concurrent(auth: AuthApp, attempts: list[tuple[str, str]]) -> list[int]:
    barrier = threading.Barrier(len(attempts))
    clients = [
        TestClient(
            auth.app,
            base_url="https://testserver",
            headers=SAME_ORIGIN,
            raise_server_exceptions=False,
        )
        for _ in attempts
    ]

    def go(i: int) -> int:
        email, pw = attempts[i]
        barrier.wait(LONG_WAIT)
        return int(clients[i].post(LOGIN, json={"email": email, "password": pw}).status_code)

    try:
        with ThreadPoolExecutor(max_workers=len(attempts)) as pool:
            return list(pool.map(go, range(len(attempts))))
    finally:
        for c in clients:
            c.close()


@pytest.mark.parametrize(("seeded", "lock_at", "seconds"), [(3, 5, 60), (8, 10, 300)])
def test_concurrent_failures_neither_skip_a_step_nor_lock_twice(
    make_auth_app: AuthAppFactory, admin_engine: Engine, seeded: int, lock_at: int, seconds: int
) -> None:
    """단계 직전 횟수에서 동시 실패 4건: 단계 횟수까지만 세고(401) 나머지는 429, 잠금은 그 단계 시간으로 한 번."""
    auth = make_auth_app(**WIDE_POOLS)
    for _ in range(6):
        email = f"race-{new_id()}@f04.test"
        _seed(admin_engine, throttle_key(email), seeded)
        auth.recorder.events.clear()
        codes = sorted(_concurrent(auth, [(email, f"bad-{i}") for i in range(4)]))
        counted = lock_at - seeded
        assert codes == [401] * counted + [429] * (4 - counted), codes
        row = throttle_row(admin_engine, email)
        assert row["failed_count"] == lock_at
        assert row["locked_until"] == T0 + timedelta(seconds=seconds)
        locks = [e for e in auth.recorder.events if e.event_type is E.ACCOUNT_LOCKED]
        assert len(locks) == 1


def test_correct_password_racing_the_fifth_failure_only_one_wins(
    make_auth_app: AuthAppFactory, owner_engine: Engine, admin_engine: Engine
) -> None:
    auth = make_auth_app(**WIDE_POOLS)
    for _ in range(6):
        acct = create_account(owner_engine)
        _seed(admin_engine, throttle_key(acct.email), 4)
        codes = _concurrent(auth, [(acct.email, "bad-5"), (acct.email, PASSWORD)])
        # 틀린 쪽이 먼저면 5번째 실패로 잠겨 맞는 쪽은 429, 맞는 쪽이 먼저면 0으로 지운 뒤 틀린 쪽은 1회째 401
        assert codes in ([401, 429], [401, 200]), codes
        row = throttle_row(admin_engine, acct.email)
        if codes[1] == 429:
            assert row["failed_count"] == 5 and row["locked_until"] is not None
        else:
            assert row["failed_count"] == 1 and row["locked_until"] is None


def _unlock_race_round(auth: AuthApp, acct: Account) -> int:
    """같은 계정에 수동 해제(관리 행위 트랜잭션)와 틀린 로그인을 동시에 보낸다. 로그인 상태 코드를 돌려준다."""
    barrier = threading.Barrier(2)
    hooks = auth.app.state.hooks
    client = auth.new_client()

    def fail() -> int:
        barrier.wait(LONG_WAIT)
        return int(login(client, acct, "bad-race").status_code)

    def unlock() -> None:
        barrier.wait(LONG_WAIT)
        now = auth.clock.now()
        auth.database.unit_of_work(now=now, tenant=None).run(
            lambda s: unlock_account(
                s,
                hooks,
                user_id=acct.user_id,
                now=now,
                actor_user_id=acct.user_id,
                settings=auth.app.state.settings,
            )
        )

    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            code = pool.submit(fail)
            done = pool.submit(unlock)
            done.result()
            return code.result()
    finally:
        client.close()


@pytest.mark.parametrize("seeded", [5, 4])
def test_manual_unlock_racing_a_failure(
    make_auth_app: AuthAppFactory, owner_engine: Engine, admin_engine: Engine, seeded: int
) -> None:
    """수동 해제와 같은 계정의 실패가 겹친다(P7 §3 시험할 것). 키 행 잠금 순서대로 차례가 정해진다.

    잠긴 계정(5): 해제가 먼저면 실패가 1회째(401, 1), 실패가 먼저면 잠금 중 429(미집계) 뒤 해제(0). 이벤트 1건.
    잠기기 직전(4): 해제가 먼저면 1회째(401, 1, 이벤트 없음), 실패가 먼저면 5회째 잠금 뒤 해제(401, 0, MANUAL 1건).
    """
    auth = make_auth_app(**WIDE_POOLS)
    outcomes: set[tuple[int, int, int]] = set()
    for _ in range(8):
        acct = create_account(owner_engine)
        locked = T0 + timedelta(minutes=1) if seeded == 5 else None
        _seed(admin_engine, throttle_key(acct.email), seeded, locked)
        auth.recorder.events.clear()
        code = _unlock_race_round(auth, acct)
        row = throttle_row(admin_engine, acct.email)
        assert row["locked_until"] is None
        manual = [e for e in auth.recorder.events if e.reason is SecurityEventReason.MANUAL]
        outcomes.add((code, row["failed_count"], len(manual)))
    allowed = {(401, 1, 1), (429, 0, 1)} if seeded == 5 else {(401, 1, 0), (401, 0, 1)}
    assert outcomes <= allowed, outcomes


def test_expired_unlock_event_pairs_with_the_lock_and_names_the_login_company(
    auth: AuthApp, account: Account
) -> None:
    """만료 해제(LOCK_EXPIRED)는 잠금 이벤트와 같은 이메일 키로 짝지어지고, 계정이 있으면 로그인 성공 이벤트와 같은
    기본 기업(`company_id`)을 남긴다. 없는 계정은 기업이 없다(잠금·해제 모두 이메일 키로만)."""
    auth.recorder.events.clear()
    for i in range(5):
        login(auth.client, account, f"bad-{i}")
    (locked,) = [e for e in auth.recorder.events if e.event_type is E.ACCOUNT_LOCKED]
    auth.clock.advance(timedelta(minutes=1))
    auth.recorder.events.clear()
    assert login(auth.client, account, "again").status_code == 401
    (unlocked,) = [e for e in auth.recorder.events if e.event_type is E.ACCOUNT_UNLOCKED]
    assert unlocked.reason is SecurityEventReason.LOCK_EXPIRED
    assert locked.email_hmac and unlocked.email_hmac == locked.email_hmac
    assert unlocked.email_masked == locked.email_masked
    assert unlocked.user_id == account.user_id
    assert unlocked.company_id == account.company_id

    ghost = Account(
        user_id=account.user_id,
        company_id=account.company_id,
        email=f"ghost-{new_id().hex[-10:]}@f04.test",
        password="",
    )
    auth.recorder.events.clear()
    for i in range(5):
        login(auth.client, ghost, f"bad-{i}")
    auth.clock.advance(timedelta(minutes=1))
    auth.recorder.events.clear()
    login(auth.client, ghost, "again")
    (gone,) = [e for e in auth.recorder.events if e.event_type is E.ACCOUNT_UNLOCKED]
    assert gone.company_id is None and gone.user_id is None and gone.email_hmac
