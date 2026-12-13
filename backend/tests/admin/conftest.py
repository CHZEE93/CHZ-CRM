"""V9 시스템 관리 테스트 공용: 2개 기업(시드 함수) × 역할별 사용자(실제 로그인). 바꾸는 테스트가 많아 따로 둔다.

공용 사용자(`env.user`)의 세션·역할·활성은 바꾸지 않는다 — 바꾸는 테스트는 `new_user`로 새 사용자를 만들어 쓴다.
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy.engine import URL

from chz_crm.modules.iam import public as iam
from chz_crm.provisioning import provision_company
from tests.conftest import T0
from tests.customer.conftest import Env, User, build_env
from tests.f04.conftest import PASSWORD
from tests.rbac.conftest import add_member, login_client, new_client

USERS = "/api/v1/admin/users"
COMPANY = "/api/v1/admin/company"
CODE_SETS = "/api/v1/admin/code-sets"
AUDIT = "/api/v1/audit-logs"
INITIAL_PASSWORD = "initial-pw-123456"
SETTLED_PASSWORD = "settled-pw-123456"
PASSWORD_URL = "/api/v1/auth/password"


@pytest.fixture(scope="module")
def env(test_db_url: URL) -> Iterator[Env]:
    e = build_env(test_db_url)
    try:
        yield e
    finally:
        e.database.dispose()
        e.owner_engine.dispose()


def call(
    user: User,
    method: str,
    path: str,
    json: Any = None,
    *,
    version: int | str | None = None,
    key: str | None = None,
    params: dict[str, Any] | None = None,
) -> Response:
    """변경 호출(CSRF 포함). `version`은 `If-Match`로 보낸다(없으면 헤더 없음)."""
    headers = {"X-CSRF-Token": user.csrf}
    if version is not None:
        headers["If-Match"] = f'"{version}"'
    if key is not None:
        headers["Idempotency-Key"] = key
    return user.client.request(method, path, json=json, headers=headers, params=params)


def get_user(admin: User, user_id: UUID | str) -> dict[str, Any]:
    res = admin.get(f"{USERS}/{user_id}")
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def create_user(
    admin: User, roles: tuple[str, ...] = ("SALES_REP",), name: str = "가상 사용자"
) -> dict[str, Any]:
    from chz_crm.shared.model import new_id

    res = call(
        admin,
        "POST",
        USERS,
        {
            "email": f"u-{new_id().hex[-14:]}@admin.test",
            "displayName": name,
            "password": INITIAL_PASSWORD,
            "roles": list(roles),
        },
    )
    assert res.status_code == 201, res.text
    body: dict[str, Any] = res.json()
    return body


def login_unsettled(env: Env, created: dict[str, Any]) -> tuple[Any, str]:
    """초기 비밀번호로 로그인한 `(클라이언트, CSRF)`. 이미 바뀐 사용자면 `(None, "")`."""
    client = new_client(env.app)
    res = client.post(
        "/api/v1/auth/login", json={"email": created["email"], "password": INITIAL_PASSWORD}
    )
    if res.status_code == 401:
        client.close()
        return None, ""
    assert res.status_code == 200, res.text
    return client, str(res.json()["csrfToken"])


def login_as(env: Env, admin: User, created: dict[str, Any]) -> User:
    """`create_user`로 만든 사용자로 로그인한 클라이언트.

    관리자가 만든 사용자는 첫 로그인에서 비밀번호를 바꿔야 한다(`mustChangePassword`) - 다른 시험이 업무 API를 부를 수 있게
    첫 호출에서 `SETTLED_PASSWORD`로 바꿔 둔다(이후 호출은 바뀐 비밀번호로 로그인). 변경 강제 자체는
    `test_must_change_password.py`가 `login_unsettled`로 따로 다룬다.
    """
    client, csrf = login_unsettled(env, created)
    if client is None:
        client, csrf = login_client(env.app, created["email"], SETTLED_PASSWORD)
    else:
        res = client.post(
            PASSWORD_URL,
            json={"currentPassword": INITIAL_PASSWORD, "newPassword": SETTLED_PASSWORD},
            headers={"X-CSRF-Token": csrf},
        )
        assert res.status_code == 204, res.text
    return User(
        admin.company,
        "created",
        admin.company_id,
        UUID(created["id"]),
        created["email"],
        client,
        csrf,
    )


def new_company_admins(env: Env, count: int, label: str) -> list[User]:
    """따로 만든 기업의 관리자 `count`명(실제 로그인). 마지막 관리자·동시 요청 검사용."""
    from chz_crm.shared.model import new_id

    with env.owner_engine.begin() as conn:
        company_id = provision_company(
            conn, name=f"관리 테스트 {label} {new_id().hex[-6:]}", now=T0
        )
    users: list[User] = []
    for i in range(count):
        user_id, email = add_member(
            env.owner_engine,
            env.database,
            env.system_user_id,
            company_id=company_id,
            roles=(iam.RoleCode.ADMIN,),
            prefix=f"adm-{label}-{i}",
        )
        client, csrf = login_client(env.app, email, PASSWORD)
        users.append(User(label, f"admin{i}", company_id, user_id, email, client, csrf))
    return users
