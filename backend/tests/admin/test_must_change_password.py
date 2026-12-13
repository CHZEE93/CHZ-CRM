"""첫 로그인 비밀번호 변경 강제(오너 결정 ②): 관리자 생성 → 허용 경로 밖 403 → 본인 변경으로 해제.

CLI 재설정(`reset_password`)·시드 계정(false)·기존 사용자(false)는 `tests/f04/test_must_change_password.py`.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text

from chz_crm.modules.iam.api.guards import PASSWORD_CHANGE_ALLOWED_ROUTES
from tests.admin.conftest import (
    AUDIT,
    COMPANY,
    INITIAL_PASSWORD,
    PASSWORD_URL,
    USERS,
    create_user,
    get_user,
    login_unsettled,
)
from tests.customer.conftest import Env
from tests.f04.conftest import PASSWORD
from tests.rbac.conftest import new_client

ME = "/api/v1/auth/me"
LOGIN = "/api/v1/auth/login"
LOGOUT = "/api/v1/auth/logout"
NEW_PASSWORD = "brand-new-pw-987654"


def _fresh(env: Env, admin: Any, roles: tuple[str, ...] = ("SALES_REP",)) -> tuple[Any, Any, str]:
    created = create_user(admin, roles)
    client, csrf = login_unsettled(env, created)
    assert client is not None
    return created, client, csrf


def _change(client: Any, csrf: str, current: str, new: str) -> Any:
    return client.post(
        PASSWORD_URL,
        json={"currentPassword": current, "newPassword": new},
        headers={"X-CSRF-Token": csrf},
    )


def _events(env: Env, user_id: Any, event_type: str) -> list[Any]:
    with env.owner_engine.connect() as conn:
        return list(
            conn.execute(
                text(
                    "SELECT outcome, reason, actor_user_id, session_id, "
                    "to_jsonb(security_event)::text AS raw FROM security_event "
                    "WHERE user_id = :u AND event_type = :t"
                ),
                {"u": user_id, "t": event_type},
            ).all()
        )


def test_created_user_must_change_password_and_it_is_shown_everywhere(env: Env) -> None:
    admin = env.user("A", "admin")
    created = create_user(admin, ("SALES_REP",))
    assert created["mustChangePassword"] is True  # 생성 응답·단건·목록 항목
    assert get_user(admin, created["id"])["mustChangePassword"] is True
    listed = admin.get(USERS, q=created["email"]).json()["items"]
    assert [i["mustChangePassword"] for i in listed] == [True]

    c = new_client(env.app)  # 로그인 응답과 /auth/me 모두
    res = c.post(LOGIN, json={"email": created["email"], "password": INITIAL_PASSWORD})
    assert res.status_code == 200 and res.json()["mustChangePassword"] is True
    assert c.get(ME).json()["mustChangePassword"] is True

    # 기존·시드 사용자(공용 관리자)는 영향이 없다
    assert env.user("A", "admin").get(ME).json()["mustChangePassword"] is False
    assert admin.get(f"{USERS}/{admin.user_id}").json()["mustChangePassword"] is False


def test_requests_outside_the_allow_list_are_403_password_change_required(env: Env) -> None:
    admin = env.user("A", "admin")
    # 관리자 역할 사용자도 막힌다 — 권한 검사보다 앞
    _, client, csrf = _fresh(env, admin, ("ADMIN",))
    headers = {"X-CSRF-Token": csrf}
    blocked: list[tuple[str, str, Any]] = [
        ("GET", "/api/v1/accounts", None),
        ("POST", "/api/v1/accounts", {"name": "막힘"}),
        ("GET", "/api/v1/opportunities", None),
        ("GET", "/api/v1/leads", None),
        ("GET", "/api/v1/quotations", None),
        ("GET", "/api/v1/products", None),
        ("GET", "/api/v1/pipeline-stages", None),
        ("GET", "/api/v1/lookups/assignable-members", None),
        ("GET", "/api/v1/reports/pipeline-summary", None),
        ("GET", USERS, None),
        (
            "POST",
            USERS,
            {
                "email": "blocked@admin.test",
                "displayName": "막힘",
                "password": "blocked-pw-123456",
                "roles": ["SALES_REP"],
            },
        ),
        ("GET", COMPANY, None),
        ("PATCH", COMPANY, {"name": "막힘"}),
        ("GET", AUDIT, None),
        ("GET", "/api/v1/integration/requests", None),
    ]
    for method, path, body in blocked:
        res = client.request(method, path, json=body, headers=headers)
        assert res.status_code == 403, (method, path, res.status_code, res.text)
        problem = res.json()
        assert problem["code"] == "PASSWORD_CHANGE_REQUIRED", (method, path, problem)
        assert problem["nextAction"] is None and problem["traceId"]
    # CSRF 토큰 없이도 같은 403(인증 직후라 CSRF보다 앞) — 코드로 구분된다
    no_csrf = client.post("/api/v1/accounts", json={"name": "막힘"})
    assert no_csrf.json()["code"] == "PASSWORD_CHANGE_REQUIRED"

    # 허용 경로: 본인 확인·CSRF 토큰, 로그아웃(비밀번호 변경은 아래)
    me = client.get(ME)
    assert me.status_code == 200 and me.json()["csrfToken"] == csrf
    assert client.post(LOGOUT, headers=headers).status_code == 204
    assert client.get(ME).status_code == 401  # 로그아웃된 세션은 변경 강제보다 먼저 401

    # 인증 없음은 그대로 401(변경 강제는 인증된 세션에만)
    assert new_client(env.app).get("/api/v1/accounts").status_code == 401


def test_allow_list_is_one_constant() -> None:
    assert PASSWORD_CHANGE_ALLOWED_ROUTES == {
        ("GET", "/auth/me"),
        ("POST", "/auth/password"),
        ("POST", "/auth/logout"),
    }


def test_successful_change_clears_flag_revokes_other_sessions_and_audits(env: Env) -> None:
    admin = env.user("A", "admin")
    created, client, csrf = _fresh(env, admin)
    user_id = UUID(created["id"])
    other, _ = login_unsettled(env, created)  # 같은 사용자의 다른 세션
    assert other is not None and other.get(ME).status_code == 200

    res = _change(client, csrf, INITIAL_PASSWORD, NEW_PASSWORD)
    assert res.status_code == 204 and res.content == b""
    assert NEW_PASSWORD not in res.text and INITIAL_PASSWORD not in res.text

    assert other.get(ME).status_code == 401  # 다른 세션 폐기
    me = client.get(ME)  # 현재 세션은 유지
    assert me.status_code == 200 and me.json()["mustChangePassword"] is False
    assert client.get("/api/v1/accounts").status_code == 200  # 막힘 해제
    assert get_user(admin, created["id"])["mustChangePassword"] is False

    # 새 비밀번호로만 로그인된다
    assert (
        new_client(env.app)
        .post(LOGIN, json={"email": created["email"], "password": INITIAL_PASSWORD})
        .status_code
        == 401
    )
    again = new_client(env.app).post(
        LOGIN, json={"email": created["email"], "password": NEW_PASSWORD}
    )
    assert again.status_code == 200 and again.json()["mustChangePassword"] is False

    with env.owner_engine.connect() as conn:
        reasons = conn.execute(
            text(
                "SELECT revoked_reason FROM user_session WHERE user_id = :u AND revoked_at IS NOT NULL"
            ),
            {"u": user_id},
        ).scalars()
        assert set(reasons) == {"PASSWORD_CHANGED"}
    events = _events(env, user_id, "PASSWORD_CHANGED")
    assert len(events) == 1
    assert (events[0].outcome, events[0].actor_user_id) == ("SUCCEEDED", user_id)
    assert events[0].session_id is not None
    assert NEW_PASSWORD not in events[0].raw and INITIAL_PASSWORD not in events[0].raw


def test_change_reports_every_field_error_and_changes_nothing(env: Env) -> None:
    admin = env.user("A", "admin")
    created, client, csrf = _fresh(env, admin)
    user_id = UUID(created["id"])

    wrong = _change(client, csrf, "not-the-password-1", NEW_PASSWORD)
    assert wrong.status_code == 422
    assert [(e["field"], e["code"]) for e in wrong.json()["errors"]] == [
        ("currentPassword", "INVALID_VALUE")
    ]
    assert wrong.json()["nextAction"] == "FIX_FIELDS"

    # 현재 비밀번호 틀림 + 새 비밀번호가 입력한 현재와 같음 — 한 번에 둘 다
    both = _change(client, csrf, "not-the-password-1", "not-the-password-1")
    assert [(e["field"], e["code"]) for e in both.json()["errors"]] == [
        ("currentPassword", "INVALID_VALUE"),
        ("newPassword", "INVALID_VALUE"),
    ]

    # 새 비밀번호가 초기(현재) 비밀번호와 같으면 거부
    same = _change(client, csrf, INITIAL_PASSWORD, INITIAL_PASSWORD)
    assert same.status_code == 422
    assert [(e["field"], e["code"]) for e in same.json()["errors"]] == [
        ("newPassword", "INVALID_VALUE")
    ]

    # 12자 미만·누락은 스키마 검증(422, 필드 코드)
    short = _change(client, csrf, INITIAL_PASSWORD, "short-pw")
    assert short.status_code == 422
    assert short.json()["errors"][0]["field"] == "newPassword"
    assert short.json()["errors"][0]["code"] == "TOO_SHORT"
    missing = client.post(PASSWORD_URL, json={}, headers={"X-CSRF-Token": csrf})
    assert {e["field"] for e in missing.json()["errors"]} == {"currentPassword", "newPassword"}

    # 아무것도 바뀌지 않았다: 여전히 변경 필요, 세션 유지, 초기 비밀번호로 로그인
    assert client.get(ME).json()["mustChangePassword"] is True
    assert get_user(admin, created["id"])["mustChangePassword"] is True
    assert _events(env, user_id, "PASSWORD_CHANGED") == []
    failed = _events(env, user_id, "PASSWORD_CHANGE_FAILED")  # 틀린 현재 비밀번호 시도 2번
    assert len(failed) == 2 and {f.reason for f in failed} == {"WRONG_PASSWORD"}
    assert all(
        s not in f.raw
        for f in failed
        for s in (INITIAL_PASSWORD, NEW_PASSWORD, "not-the-password-1")
    )


def test_change_password_needs_csrf_and_login(env: Env) -> None:
    admin = env.user("A", "admin")
    _, client, _csrf = _fresh(env, admin)
    body = {"currentPassword": INITIAL_PASSWORD, "newPassword": NEW_PASSWORD}
    no_csrf = client.post(PASSWORD_URL, json=body)
    assert no_csrf.status_code == 403 and no_csrf.json()["code"] == "CSRF_FAILED"
    anonymous = new_client(env.app).post(PASSWORD_URL, json=body)
    assert anonymous.status_code == 401


def test_voluntary_change_by_a_normal_user_also_works(env: Env) -> None:
    """강제 대상이 아닌 사용자(시드·기존)도 같은 API로 바꿀 수 있고 다른 세션이 폐기된다."""
    admin = env.user("A", "admin")
    created = create_user(admin, ("SALES_REP",))
    client, csrf = login_unsettled(env, created)
    assert client is not None
    assert _change(client, csrf, INITIAL_PASSWORD, NEW_PASSWORD).status_code == 204
    second = _change(client, csrf, NEW_PASSWORD, "another-new-pw-111111")
    assert second.status_code == 204
    assert client.get(ME).json()["mustChangePassword"] is False


def test_two_companies_flags_are_independent(env: Env) -> None:
    admin_a, admin_b = env.user("A", "admin"), env.user("B", "admin")
    created_a, client_a, csrf_a = _fresh(env, admin_a)
    created_b, client_b, _ = _fresh(env, admin_b)
    assert _change(client_a, csrf_a, INITIAL_PASSWORD, NEW_PASSWORD).status_code == 204
    assert get_user(admin_a, created_a["id"])["mustChangePassword"] is False
    assert get_user(admin_b, created_b["id"])["mustChangePassword"] is True
    assert client_b.get("/api/v1/accounts").json()["code"] == "PASSWORD_CHANGE_REQUIRED"
    # 다른 기업 관리자는 상대 기업 사용자를 못 본다(기존 규칙, 플래그가 새지 않는다)
    assert admin_b.get(f"{USERS}/{created_a['id']}").status_code == 404


def test_flag_and_password_never_appear_in_audit_or_responses(env: Env) -> None:
    admin = env.user("A", "admin")
    created = create_user(admin, ("SALES_REP",))
    text_ = str(created) + str(admin.get(AUDIT, action="membership.create", limit=200).json())
    assert INITIAL_PASSWORD not in text_ and PASSWORD not in text_
    # 감사의 생성 기록에 변경 강제 표시가 남는다
    logs = admin.get(AUDIT, action="membership.create", limit=200).json()["items"]
    assert any((log.get("changes") or {}).get("mustChange") == [None, True] for log in logs)


def test_deactivation_guard_and_must_change_flag_do_not_interfere(env: Env) -> None:
    """비밀번호를 아직 안 바꾼 사용자도 이관과 함께 비활성화할 수 있고(양쪽 플래그 유지), 이후 로그인은 거부된다."""
    from tests.admin.test_deactivation_guard import KINDS, _deactivate, owners, seed

    admin = env.user("A", "admin")
    target = create_user(admin, ("SALES_REP",), name="변경 전 퇴사자")
    heir = create_user(admin, ("SALES_MANAGER",), name="변경 전 인수자")
    ids = seed(env, target["id"])
    assert target["mustChangePassword"] is True and heir["mustChangePassword"] is True

    guarded = _deactivate(admin, target["id"], target["version"])
    assert guarded.status_code == 409 and guarded.json()["code"] == "OPEN_RECORDS_OWNED"
    done = _deactivate(admin, target["id"], target["version"], {"transferToUserId": heir["id"]})
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "INACTIVE" and done.json()["mustChangePassword"] is True
    assert get_user(admin, heir["id"])["mustChangePassword"] is True  # 인수자 플래그 그대로
    now = owners(env, ids)
    assert all(set(now[k].values()) == {UUID(heir["id"])} for k in KINDS)

    # 비활성 사용자는 초기 비밀번호가 맞아도 로그인되지 않는다
    res = new_client(env.app).post(
        LOGIN, json={"email": target["email"], "password": INITIAL_PASSWORD}
    )
    assert res.status_code == 401
