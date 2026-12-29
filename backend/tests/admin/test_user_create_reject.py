"""P7 BE-4 사용자 등록의 이메일 존재 노출 완화(P7 §4, 오너 C-6, api-conventions v1.0.36 §6.1·§6.2).

- 같은 기업·다른 기업·비활성·시스템 사용자의 이메일(대소문자 변형 포함)에 대한 409 `EMAIL_ALREADY_REGISTERED`가
  추적 id만 빼고 바이트 단위로 같다. 문구 "이 이메일로는 등록할 수 없습니다. 이메일을 확인해 주세요."
- 관리자 한 명당 1시간 거절 10건 → 그동안 등록 요청은 이메일 조회 전에 429 `RATE_LIMITED` + `Retry-After`.
  정상 등록은 세지 않고, 다른 관리자에게 영향이 없다. 한도 중에는 있는·없는 이메일의 응답이 같다.
- 거절마다 보안 이벤트 `USER_CREATE_REJECTED`(사유 `EMAIL_ALREADY_REGISTERED`·`RATE_LIMITED`, 행위자·기업, 이메일
  HMAC·가린 이메일, 원문·기존 사용자 id 없음). 거절 뒤 사용자·구성원·감사 행은 남지 않는다. 기록 실패가 응답을
  바꾸지 않는다. 같은 이메일 두 기업 동시 등록은 하나만 성공하고 다른 쪽은 같은 409와 이벤트 1건.
"""

from __future__ import annotations

import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import text

from chz_crm.modules.iam import public as iam
from chz_crm.modules.iam.application import admin_users, auth_service
from chz_crm.modules.iam.application.rate_limit import LoginRateLimiter
from chz_crm.modules.iam.domain.auth import mask_email
from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import set_db_company_context
from tests.admin.conftest import INITIAL_PASSWORD, USERS, call, create_user
from tests.conftest import T0
from tests.customer.conftest import Env, User
from tests.f04.conftest import PASSWORD
from tests.rbac.conftest import add_member, login_client

NEUTRAL = "이 이메일로는 등록할 수 없습니다. 이메일을 확인해 주세요."
LIMIT = 10
LONG_WAIT = 30


def _admin(env: Env, company: str = "A") -> User:
    """이 시험만 쓰는 새 관리자(거절 한도가 관리자마다라 시험끼리 섞이지 않게)."""
    company_id = env.companies[company]
    user_id, email = add_member(
        env.owner_engine,
        env.database,
        env.system_user_id,
        company_id=company_id,
        roles=(iam.RoleCode.ADMIN,),
        prefix=f"rej-{company.lower()}",
    )
    client, csrf = login_client(env.app, email, PASSWORD)
    return User(company, "rej-admin", company_id, user_id, email, client, csrf)


def _register(admin: User, email: str) -> Any:
    return call(
        admin,
        "POST",
        USERS,
        {
            "email": email,
            "displayName": "등록 시험",
            "password": INITIAL_PASSWORD,
            "roles": ["SALES_REP"],
        },
    )


def _fresh_email() -> str:
    return f"fresh-{new_id().hex[-12:]}@admin.test"


def _raw(res: Any) -> tuple[int, bytes, dict[str, str]]:
    """추적 id만 뺀 응답(상태, 본문 바이트, 머리글)."""
    body = re.sub(rb'"traceId":"[^"]*"', b'"traceId":""', res.content)
    headers = {
        k.lower(): v
        for k, v in res.headers.items()
        if k.lower() not in ("x-trace-id", "content-length", "date")
    }
    return res.status_code, body, headers


def _events(env: Env, actor: UUID) -> list[Any]:
    with env.owner_engine.connect() as conn:
        return list(
            conn.execute(
                text(
                    "SELECT reason, outcome, company_id, user_id, actor_user_id, email_hmac, "
                    "email_masked, to_jsonb(security_event)::text AS raw FROM security_event "
                    "WHERE event_type = 'USER_CREATE_REJECTED' AND actor_user_id = :a "
                    "ORDER BY occurred_at, id"
                ),
                {"a": actor},
            ).all()
        )


def _counts(env: Env, company_id: UUID, email: str) -> tuple[int, int, int]:
    """(그 이메일의 사용자 수, 기업 구성원 수, 기업 감사 행 수)."""
    with env.owner_engine.begin() as conn:
        users = conn.execute(
            text("SELECT count(*) FROM app_user WHERE email = :e"), {"e": email.lower()}
        ).scalar_one()
        set_db_company_context(conn, company_id)
        members = conn.execute(
            text("SELECT count(*) FROM company_membership WHERE company_id = :c"),
            {"c": company_id},
        ).scalar_one()
        audits = conn.execute(
            text("SELECT count(*) FROM audit_log WHERE company_id = :c"), {"c": company_id}
        ).scalar_one()
    return int(users), int(members), int(audits)


def _system_email(env: Env) -> str:
    with env.owner_engine.connect() as conn:
        return str(
            conn.execute(
                text("SELECT email FROM app_user WHERE id = :u"), {"u": env.system_user_id}
            ).scalar_one()
        )


# ---------------------------------------------------------------- 응답 동일성·문구·기록


def test_same_other_company_inactive_and_system_emails_get_identical_409(env: Env) -> None:
    admin = _admin(env)
    same = create_user(env.user("A", "admin"))["email"]
    other = create_user(env.user("B", "admin"))["email"]
    inactive = create_user(env.user("B", "admin"))["email"]
    with env.owner_engine.begin() as conn:
        conn.execute(
            text("UPDATE app_user SET status = 'INACTIVE' WHERE email = :e"), {"e": inactive}
        )
    system = _system_email(env)
    emails = [same, other, inactive, system]
    variants = [*emails, *(e.upper() for e in emails)]
    before = _counts(env, admin.company_id, same)

    responses = [_raw(_register(admin, e)) for e in variants]
    assert responses[0][0] == 409
    assert all(r == responses[0] for r in responses), [r[0] for r in responses]
    body = _register(admin, same).json()
    assert body["code"] == "EMAIL_ALREADY_REGISTERED" and body["detail"] == NEUTRAL
    assert set(body) >= {"type", "title", "status", "code", "detail", "traceId"}
    assert not {"userId", "companyId", "company"} & set(body)
    # 거절 뒤 사용자·구성원·감사 행이 늘지 않는다
    assert _counts(env, admin.company_id, same) == before

    rows = _events(env, admin.user_id)
    assert len(rows) == len(variants) + 1
    assert {r.reason for r in rows} == {"EMAIL_ALREADY_REGISTERED"}
    assert {r.outcome for r in rows} == {"FAILED"}
    assert {r.company_id for r in rows} == {admin.company_id}
    assert {r.user_id for r in rows} == {
        None
    }  # 기존 사용자(다른 기업일 수 있음) id를 남기지 않는다
    masks = {mask_email(e.lower()) for e in emails}
    assert {r.email_masked for r in rows} == masks
    assert all(r.email_hmac and len(r.email_hmac) == 64 for r in rows)
    for row in rows:
        for e in emails:
            assert e not in row.raw and e.upper() not in row.raw  # 원문 이메일 없음


def test_record_failure_does_not_change_the_response(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = _admin(env)
    taken = create_user(env.user("A", "admin"))["email"]
    expected = _raw(_register(admin, taken))

    def broken(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("보안 이벤트 기록 실패(시험 대역)")

    monkeypatch.setattr(auth_service, "_record", broken)
    assert _raw(_register(admin, taken)) == expected
    monkeypatch.undo()
    assert len(_events(env, admin.user_id)) == 1  # 실패한 기록은 남지 않았다


def test_role_without_permission_is_403_and_not_recorded(env: Env) -> None:
    manager = env.user("A", "manager")
    taken = create_user(env.user("A", "admin"))["email"]
    res = _register(manager, taken)
    assert res.status_code == 403 and res.json()["code"] == "FORBIDDEN"
    assert _events(env, manager.user_id) == []


# ---------------------------------------------------------------- 한도


def test_tenth_rejection_then_429_before_lookup(env: Env) -> None:
    admin = _admin(env)
    taken = create_user(env.user("A", "admin"))["email"]
    for i in range(LIMIT - 1):
        assert _register(admin, taken).status_code == 409, i
    assert _register(admin, _fresh_email()).status_code == 201  # 정상 등록은 세지 않는다
    assert _register(admin, taken).status_code == 409  # 10건째 거절

    limited = _register(admin, taken)  # 11번째 요청
    assert limited.status_code == 429
    body = limited.json()
    assert body["code"] == "RATE_LIMITED" and body["nextAction"] == "RETRY_LATER"
    assert limited.headers["retry-after"] == str(3600)  # 시각이 T0에 멈춰 있다
    fresh = _fresh_email()
    unknown = _register(admin, fresh)  # 없는 이메일도 조회 전에 같은 429
    assert _raw(unknown) == _raw(limited)
    assert _counts(env, admin.company_id, fresh)[0] == 0

    rows = _events(env, admin.user_id)
    assert [r.reason for r in rows] == ["EMAIL_ALREADY_REGISTERED"] * LIMIT + ["RATE_LIMITED"] * 2
    assert rows[-1].email_masked == mask_email(fresh)

    # 다른 관리자(같은 기업)는 영향이 없다
    other = _admin(env)
    assert _register(other, taken).status_code == 409


def test_limiter_counts_only_what_is_added_and_slides() -> None:
    limiter = LoginRateLimiter(max_attempts=LIMIT, window=timedelta(hours=1))
    key = str(new_id())
    for i in range(LIMIT):
        assert limiter.retry_after(key, T0 + timedelta(minutes=i)) is None
        limiter.add(key, T0 + timedelta(minutes=i))
    assert limiter.retry_after(key, T0 + timedelta(minutes=10)) == 50 * 60
    assert limiter.retry_after(key, T0 + timedelta(minutes=10)) == 50 * 60  # 판단은 세지 않는다
    assert limiter.retry_after(key, T0 + timedelta(hours=1)) is None  # 첫 거절이 창 밖으로
    assert limiter.retry_after(str(new_id()), T0) is None  # 다른 관리자


# ---------------------------------------------------------------- 경합


def test_same_email_registered_concurrently_in_two_companies(env: Env) -> None:
    a = _admin(env, "A")
    b = _admin(env, "B")
    seen = 0
    for _ in range(4):
        email = _fresh_email()
        barrier = threading.Barrier(2)

        def go(admin: User, email: str = email, barrier: threading.Barrier = barrier) -> Any:
            barrier.wait(LONG_WAIT)
            return _register(admin, email)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(go, [a, b]))
        assert sorted(r.status_code for r in results) == [201, 409]
        loser = next(r for r in results if r.status_code == 409)
        assert loser.json()["detail"] == NEUTRAL
        assert _counts(env, a.company_id, email)[0] == 1
        rejected = _events(env, a.user_id) + _events(env, b.user_id)
        assert len(rejected) == seen + 1  # 이번 라운드의 거절 1건
        assert {r.reason for r in rejected} == {"EMAIL_ALREADY_REGISTERED"}
        seen = len(rejected)


# ---------------------------------------------------------------- 한도 판단·예약의 원자성


def _same_admin(env: Env, admin: User) -> User:
    """같은 관리자의 다른 세션(동시 요청용 — 클라이언트를 스레드끼리 나누지 않는다)."""
    client, csrf = login_client(env.app, admin.email, PASSWORD)
    return User(
        admin.company, admin.key, admin.company_id, admin.user_id, admin.email, client, csrf
    )


def _limiter(env: Env) -> LoginRateLimiter:
    limiter: LoginRateLimiter = env.app.state.user_create_reject_limiter
    return limiter


def test_concurrent_rejections_at_the_limit_never_exceed_it(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    """한도 직전(9건)에서 같은 관리자의 거절될 등록 5개를 동시에 — 한도 판단과 예약이 한 잠금 안이라 1건만 거절로
    세지고(10건) 나머지는 조회 전 429. 판단 뒤 조회가 느려도(0.5초) 넘지 않는다."""
    admin = _admin(env)
    taken = create_user(env.user("A", "admin"))["email"]
    for i in range(LIMIT - 1):
        assert _register(admin, taken).status_code == 409, i
    sessions = [admin, *(_same_admin(env, admin) for _ in range(4))]
    original = admin_users.create_user

    def slow(*args: Any, **kwargs: Any) -> Any:
        time.sleep(0.5)
        return original(*args, **kwargs)

    monkeypatch.setattr(admin_users, "create_user", slow)
    barrier = threading.Barrier(len(sessions))

    def go(user: User) -> Any:
        barrier.wait(LONG_WAIT)
        return _register(user, taken)

    with ThreadPoolExecutor(max_workers=len(sessions)) as pool:
        results = list(pool.map(go, sessions))
    monkeypatch.undo()
    assert sorted(r.status_code for r in results) == [409, 429, 429, 429, 429], [
        r.status_code for r in results
    ]
    for limited in (r for r in results if r.status_code == 429):
        assert limited.headers["retry-after"] == str(3600)  # 시각이 T0에 멈춰 있다
    rows = _events(env, admin.user_id)
    assert [r.reason for r in rows].count("EMAIL_ALREADY_REGISTERED") == LIMIT
    after = _register(admin, _fresh_email())
    assert after.status_code == 429 and after.headers["retry-after"] == str(3600)


def test_reservation_is_returned_unless_the_email_is_rejected(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    """예약은 이메일 거절(409)일 때만 남는다. 성공(201)·다른 422·예외(500)는 되돌리고, 403은 예약하지 않는다.
    한도 직전(9건)에서 각각을 보낸 뒤에도 다음 거절이 10건째(409)이고 그 다음이 429면 아무것도 세지 않은 것이다."""
    admin = _admin(env)
    taken = create_user(env.user("A", "admin"))["email"]
    for i in range(LIMIT - 1):
        assert _register(admin, taken).status_code == 409, i

    assert _register(admin, _fresh_email()).status_code == 201
    bad_role = call(
        admin,
        "POST",
        USERS,
        {
            "email": _fresh_email(),
            "displayName": "등록 시험",
            "password": INITIAL_PASSWORD,
            "roles": ["NO_SUCH_ROLE"],
        },
    )
    assert bad_role.status_code == 422, bad_role.text

    def broken(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("등록 중 예외(시험 대역)")

    monkeypatch.setattr(admin_users, "create_user", broken)
    assert _register(admin, _fresh_email()).status_code == 500
    monkeypatch.undo()

    manager = env.user("A", "manager")
    assert _register(manager, taken).status_code == 403
    assert _limiter(env).retry_after(str(manager.user_id), T0) is None
    assert str(manager.user_id) not in _limiter(env)._hits

    assert _register(admin, taken).status_code == 409  # 10건째 거절
    limited = _register(admin, taken)
    assert limited.status_code == 429 and limited.headers["retry-after"] == str(3600)


def test_limiter_reserve_and_release() -> None:
    limiter = LoginRateLimiter(max_attempts=2, window=timedelta(hours=1))
    key = str(new_id())
    assert limiter.hit(key, T0) is None and limiter.hit(key, T0) is None
    assert limiter.hit(key, T0) == 3600  # 판단과 예약이 한 번에 — 초과면 세지 않는다
    limiter.release(key, T0)
    assert limiter.hit(key, T0) is None  # 되돌린 자리를 다시 쓴다
    limiter.release(key, T0 - timedelta(hours=2))  # 창 밖·없는 값은 무시
    limiter.release(str(new_id()), T0)
    assert limiter.hit(key, T0) == 3600
