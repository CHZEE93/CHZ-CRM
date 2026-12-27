"""P7 BE-3b 로그인 잠금 해제 `POST /admin/users/{id}/actions/unlock-login`(P7 §3, 오너 C-5, api-conventions v1.0.36).

검사 순서: 권한(`admin.user.manage`) → 같은 기업 구성원(아니면 404) → 해제. 잠겨 있지 않아도 204이고 횟수는 0으로
돌아간다. 잠겨 있었을 때만 보안 이벤트 `ACCOUNT_UNLOCKED`(사유 `MANUAL`, 행위자)를 남긴다. 새 감사 행위는 없다.
비밀번호 변경 오입력 잠금은 풀지 않는다. 권한·다른 기업 404의 전수 대조는 교차 스위트(`tests/rbac/endpoints.py`).
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text

from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import set_db_company_context
from tests.admin.conftest import (
    INITIAL_PASSWORD,
    PASSWORD_URL,
    USERS,
    call,
    create_user,
    login_unsettled,
)
from tests.customer.conftest import Env
from tests.rbac.conftest import new_client

LOGIN = "/api/v1/auth/login"


def _unlock(env: Env, admin: Any, user_id: UUID | str) -> Any:
    return call(admin, "POST", f"{USERS}/{user_id}/actions/unlock-login")


def _login(env: Env, email: str, password: str) -> Any:
    client = new_client(env.app)
    try:
        return client.post(LOGIN, json={"email": email, "password": password})
    finally:
        client.close()


def _fail(env: Env, email: str, n: int) -> list[int]:
    return [_login(env, email, f"wrong-{i}-pw").status_code for i in range(n)]


def _events(env: Env, user_id: UUID | str, event_type: str) -> list[Any]:
    with env.owner_engine.connect() as conn:
        return list(
            conn.execute(
                text(
                    "SELECT reason, actor_user_id, outcome FROM security_event "
                    "WHERE user_id = :u AND event_type = :t ORDER BY occurred_at"
                ),
                {"u": UUID(str(user_id)), "t": event_type},
            ).all()
        )


def _audit_count(env: Env, company_id: UUID) -> int:
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        return int(
            conn.execute(
                text("SELECT count(*) FROM audit_log WHERE company_id = :c"),
                {"c": company_id},
            ).scalar_one()
        )


def test_locked_user_is_unlocked_with_one_manual_event(env: Env) -> None:
    admin = env.user("A", "admin")
    created = create_user(admin)
    assert _fail(env, created["email"], 5) == [401] * 5
    assert (
        _login(env, created["email"], INITIAL_PASSWORD).status_code == 429
    )  # 맞는 비밀번호도 잠금
    audits = _audit_count(env, admin.company_id)

    res = _unlock(env, admin, created["id"])
    assert res.status_code == 204 and res.content == b""
    assert res.headers.get("ETag") is None

    assert _login(env, created["email"], INITIAL_PASSWORD).status_code == 200
    events = _events(env, created["id"], "ACCOUNT_UNLOCKED")
    assert [(e.reason, e.actor_user_id, e.outcome) for e in events] == [
        ("MANUAL", admin.user_id, "SUCCEEDED")
    ]
    assert _audit_count(env, admin.company_id) == audits  # 새 감사 행위 없음


def test_not_locked_is_204_resets_the_count_and_records_nothing(env: Env) -> None:
    admin = env.user("A", "admin")
    created = create_user(admin)
    assert _fail(env, created["email"], 3) == [401] * 3
    assert _unlock(env, admin, created["id"]).status_code == 204
    assert _unlock(env, admin, created["id"]).status_code == 204  # 행이 없어도 204
    # 횟수가 0으로 돌아갔다: 다시 4회 틀려도(3+4=7이면 5회째 잠겼을 것) 잠기지 않는다
    assert _fail(env, created["email"], 4) == [401] * 4
    assert _login(env, created["email"], INITIAL_PASSWORD).status_code == 200
    assert _events(env, created["id"], "ACCOUNT_UNLOCKED") == []


def test_other_company_user_is_the_same_404_as_a_missing_id_and_stays_locked(env: Env) -> None:
    admin_a = env.user("A", "admin")
    admin_b = env.user("B", "admin")
    other = create_user(admin_b)
    _fail(env, other["email"], 5)

    missing = _unlock(env, admin_a, new_id())
    hidden = _unlock(env, admin_a, other["id"])
    assert missing.status_code == hidden.status_code == 404
    strip = ("traceId",)
    assert {k: v for k, v in missing.json().items() if k not in strip} == {
        k: v for k, v in hidden.json().items() if k not in strip
    }
    assert _login(env, other["email"], INITIAL_PASSWORD).status_code == 429  # 그대로 잠김
    assert _events(env, other["id"], "ACCOUNT_UNLOCKED") == []


def test_permission_is_checked_before_the_target(env: Env) -> None:
    manager = env.user("A", "manager")
    admin = env.user("A", "admin")
    created = create_user(admin)
    for target in (created["id"], new_id(), env.user("B", "rep").user_id):
        res = _unlock(env, manager, target)
        assert res.status_code == 403 and res.json()["code"] == "FORBIDDEN", target


def test_password_change_lock_is_not_released(env: Env) -> None:
    admin = env.user("A", "admin")
    created = create_user(admin)
    client, csrf = login_unsettled(env, created)
    assert client is not None

    def change(current: str) -> Any:
        return client.post(
            PASSWORD_URL,
            json={"currentPassword": current, "newPassword": "brand-new-pw-987654"},
            headers={"X-CSRF-Token": csrf},
        )

    assert [change(f"bad-{i}").status_code for i in range(5)] == [422] * 5
    assert _unlock(env, admin, created["id"]).status_code == 204
    assert change(INITIAL_PASSWORD).status_code == 429  # 로그인 잠금만 푼다
    assert _events(env, created["id"], "ACCOUNT_UNLOCKED") == []  # 로그인 키는 잠겨 있지 않았다


def test_manual_unlock_event_is_found_by_company_and_pairs_with_the_lock_by_email_key(
    env: Env,
) -> None:
    """수동 해제 이벤트는 기업 조건 조회(감사 조회는 `company_id` 조건을 코드로 강제, rules §5)에서 보이고, 잠금
    이벤트와 같은 이메일 키(`email_hmac`·`email_masked`)로 짝지어진다. 기업은 해제한 관리 행위의 기업이다(대상은 그
    기업의 구성원 — 아니면 404)."""
    admin = env.user("A", "admin")
    created = create_user(admin)
    assert _fail(env, created["email"], 5) == [401] * 5
    assert _unlock(env, admin, created["id"]).status_code == 204
    with env.owner_engine.connect() as conn:
        rows = {
            r.event_type: r
            for r in conn.execute(
                text(
                    "SELECT event_type, reason, company_id, email_hmac, email_masked "
                    "FROM security_event WHERE user_id = :u "
                    "AND event_type IN ('ACCOUNT_LOCKED', 'ACCOUNT_UNLOCKED')"
                ),
                {"u": UUID(created["id"])},
            ).all()
        }
        by_company = conn.execute(
            text(
                "SELECT count(*) FROM security_event WHERE company_id = :c AND user_id = :u "
                "AND event_type = 'ACCOUNT_UNLOCKED' AND reason = 'MANUAL'"
            ),
            {"c": admin.company_id, "u": UUID(created["id"])},
        ).scalar_one()
    locked, unlocked = rows["ACCOUNT_LOCKED"], rows["ACCOUNT_UNLOCKED"]
    assert unlocked.reason == "MANUAL"
    assert by_company == 1
    assert unlocked.company_id == admin.company_id
    assert locked.email_hmac and unlocked.email_hmac == locked.email_hmac
    assert unlocked.email_masked == locked.email_masked
