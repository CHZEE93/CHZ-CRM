"""첫 로그인 비밀번호 변경 강제 — 로그인 흐름 쪽 (오너 결정 ②): 기존 사용자 영향 없음, CLI 재설정이 켠다, 변경이 해제한다.

관리자 생성 → 강제·해제·다른 세션 폐기·감사는 `tests/admin/test_must_change_password.py`.
"""

from __future__ import annotations

from typing import Any

import pytest
from sqlalchemy import Engine

from chz_crm import reset_password
from chz_crm.shared.model import new_id
from tests.f04.conftest import ME, PASSWORD, Account, AuthApp, create_account, login, user_row
from tests.f04.test_p30b_followups import _env

PASSWORD_URL = "/api/v1/auth/password"


def test_existing_users_are_not_affected(
    auth: AuthApp, account: Account, admin_engine: Engine
) -> None:
    assert user_row(admin_engine, account.user_id)["must_change_password"] is False
    client = auth.new_client()
    res = login(client, account)
    assert res.status_code == 200 and res.json()["mustChangePassword"] is False
    me = client.get(ME)
    assert me.status_code == 200 and me.json()["mustChangePassword"] is False
    # 허용 경로 밖도 변경 강제로는 막히지 않는다(역할이 없어 권한 403만)
    assert client.get("/api/v1/accounts").json()["code"] == "FORBIDDEN"


def test_cli_reset_turns_the_flag_on_and_a_change_turns_it_off(
    auth: AuthApp,
    owner_engine: Engine,
    admin_engine: Engine,
    test_db_url: Any,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    capsys: pytest.CaptureFixture[str],
) -> None:
    account = create_account(owner_engine)
    other = create_account(owner_engine, company_id=account.company_id)  # 같은 기업의 다른 사용자
    assert user_row(admin_engine, account.user_id)["must_change_password"] is False

    reset_to = f"reset-{new_id().hex}"
    _env(monkeypatch, test_db_url, CRM_RESET_PASSWORD=reset_to)
    assert reset_password.main(["--email", account.email], auth.clock) == 0
    out = capsys.readouterr()
    assert reset_to not in caplog.text + out.out + out.err

    assert user_row(admin_engine, account.user_id)["must_change_password"] is True
    assert user_row(admin_engine, other.user_id)["must_change_password"] is False  # 대상만

    client = auth.new_client()
    res = client.post("/api/v1/auth/login", json={"email": account.email, "password": reset_to})
    assert res.status_code == 200 and res.json()["mustChangePassword"] is True
    blocked = client.get("/api/v1/accounts")  # 역할이 없어도(권한 403이 아니라) 변경 강제가 먼저
    assert blocked.status_code == 403 and blocked.json()["code"] == "PASSWORD_CHANGE_REQUIRED"

    new_password = f"mine-{new_id().hex}"
    done = client.post(
        PASSWORD_URL,
        json={"currentPassword": reset_to, "newPassword": new_password},
        headers={"X-CSRF-Token": res.json()["csrfToken"]},
    )
    assert done.status_code == 204
    assert user_row(admin_engine, account.user_id)["must_change_password"] is False
    assert client.get("/api/v1/accounts").json()["code"] == "FORBIDDEN"  # 변경 강제는 풀렸다

    # CLI로 다시 재설정하면 다시 켜진다
    _env(monkeypatch, test_db_url, CRM_RESET_PASSWORD=f"again-{new_id().hex}")
    assert reset_password.main(["--email", account.email], auth.clock) == 0
    assert user_row(admin_engine, account.user_id)["must_change_password"] is True
    assert login(auth.new_client(), account, PASSWORD).status_code == 401  # 옛 비밀번호는 거부


def test_cli_reset_of_unknown_user_changes_no_flag(
    auth: AuthApp,
    owner_engine: Engine,
    admin_engine: Engine,
    test_db_url: Any,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    account = create_account(owner_engine)
    _env(monkeypatch, test_db_url, CRM_RESET_PASSWORD="whatever-pw-123456")
    assert reset_password.main(["--email", f"nobody-{new_id()}@f04.test"], auth.clock) == 1
    assert user_row(admin_engine, account.user_id)["must_change_password"] is False
