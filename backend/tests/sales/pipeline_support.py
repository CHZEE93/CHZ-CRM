"""P6 파이프라인 단계 관리 테스트 공용 (가상 데이터).

단계 설정은 기업마다 하나라 시험끼리 섞이지 않게 **시험마다 새 기업**(`fresh_company`: provisioning 시드 + 운영 관리자·
영업 관리자 실제 로그인)을 만든다. 세계(`env`)는 tests/sales/conftest.py의 모듈 세계를 쓴다(앱·DB·소유자 연결).
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import Engine, text

from chz_crm.modules.iam import public as iam
from chz_crm.provisioning import provision_company
from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import TenantContext, set_db_company_context
from tests.conftest import T0
from tests.customer.conftest import Env, User, create_account, if_match
from tests.rbac.conftest import add_member, login_client

PIPE = "/api/v1/admin/pipeline"
STAGES = f"{PIPE}/stages"
OPPS = "/api/v1/opportunities"


@dataclass
class Co:
    company_id: UUID
    admin: User
    manager: User


def fresh_company(env: Env, tag: str = "단계") -> Co:
    with env.owner_engine.begin() as conn:
        company_id = provision_company(
            conn, name=f"{tag} 관리 가상기업 {new_id().hex[-10:]}", now=T0
        )
    users: dict[str, User] = {}
    for key, role in (("admin", iam.RoleCode.ADMIN), ("manager", iam.RoleCode.SALES_MANAGER)):
        user_id, email = add_member(
            env.owner_engine,
            env.database,
            env.system_user_id,
            company_id=company_id,
            roles=(role,),
            prefix=f"p6b-{key}",
        )
        client, csrf = login_client(env.app, email)
        users[key] = User("P", key, company_id, user_id, email, client, csrf)
    return Co(company_id, users["admin"], users["manager"])


def put(user: User, path: str, json: Any = None, headers: dict[str, str] | None = None) -> Response:
    return user.client.put(path, json=json, headers=user._headers(headers))


def get_pipeline(admin: User) -> dict[str, Any]:
    res = admin.get(PIPE)
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    assert res.headers["ETag"] == f'"{body["version"]}"'
    return body


def stage(p: dict[str, Any], key: str) -> dict[str, Any]:
    found: dict[str, Any] = next(s for s in p["stages"] if s["stageKey"] == key)
    return found


def by_label(p: dict[str, Any], label: str) -> dict[str, Any]:
    found: dict[str, Any] = next(s for s in p["stages"] if s["label"] == label)
    return found


def action(s: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = next(a for a in s["availableActions"] if a["action"] == name)
    return found


def add_stage(admin: User, label: str, *, send: bool = False) -> dict[str, Any]:
    p = get_pipeline(admin)
    res = admin.post(
        STAGES, json={"label": label, "allowsQuoteSend": send}, headers=if_match(p["version"])
    )
    assert res.status_code == 201, res.text
    body: dict[str, Any] = res.json()
    return body


def stage_act(admin: User, stage_id: str, verb: str, version: int | None = None) -> Response:
    if version is None:
        version = get_pipeline(admin)["version"]
    return admin.post(f"{STAGES}/{stage_id}/actions/{verb}", headers=if_match(version))


def patch_stage(admin: User, stage_id: str, body: Any, version: int | None = None) -> Response:
    if version is None:
        version = get_pipeline(admin)["version"]
    return admin.patch(f"{STAGES}/{stage_id}", json=body, headers=if_match(version))


def reorder(admin: User, stage_ids: list[str], version: int | None = None) -> Response:
    if version is None:
        version = get_pipeline(admin)["version"]
    return put(admin, f"{STAGES}/order", {"stageIds": stage_ids}, if_match(version))


def new_opportunity(manager: User, **fields: Any) -> dict[str, Any]:
    account = create_account(manager)
    res = manager.post(
        OPPS, json={"accountId": account["id"], "name": f"가상 기회 {new_id().hex[-8:]}", **fields}
    )
    assert res.status_code == 201, res.text
    body: dict[str, Any] = res.json()
    return body


def opp_act(user: User, opp: dict[str, Any], verb: str, body: Any = None) -> Response:
    return user.post(
        f"{OPPS}/{opp['id']}/actions/{verb}", json=body, headers=if_match(opp["version"])
    )


def get_opp(user: User, opp_id: str) -> dict[str, Any]:
    res = user.get(f"{OPPS}/{opp_id}")
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def manager_authorization(manager: User) -> iam.Authorization:
    return iam.Authorization(
        company_id=manager.company_id,
        user_id=manager.user_id,
        roles=frozenset({iam.RoleCode.SALES_MANAGER.value}),
        grants=iam.grants_of_roles([iam.RoleCode.SALES_MANAGER]),
    )


def owner_exec(env: Env, company_id: UUID, sql: str, **params: Any) -> None:
    """소유자 연결(그 기업 컨텍스트)로 문장 하나 — 권한 행 삭제 등 테스트 준비용."""
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, company_id)
        conn.execute(text(sql), params)


def assert_no_open_in_inactive(admin: User) -> None:
    """불변식(B-7): 비활성 단계에 열린 기회가 없다(건수는 기업 전체, 잠금 없이 커밋된 값)."""
    for s in get_pipeline(admin)["stages"]:
        if not s["isActive"]:
            assert s["openOpportunityCount"] == 0, s


# ---------------------------------------------------------------- 실제 두 트랜잭션 (경합)


def wait_until_blocked(engine: Engine, pattern: str, timeout: float = 15) -> None:
    """다른 세션이 `pattern`(ILIKE) 문장에서 잠금 대기 중이 될 때까지 기다린다(pg_stat_activity, 관찰 전용)."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with engine.connect() as conn:
            n = conn.execute(
                text(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' "
                    "AND query ILIKE :p"
                ),
                {"p": pattern},
            ).scalar_one()
        if n:
            return
        time.sleep(0.05)
    raise AssertionError(f"잠금 대기 상태가 되지 않았다: {pattern}")


#: 기회 배치 명령(생성·전환·이동·재개)이 기다리는 문장 / 단계 설정 변경이 기다리는 문장
WAIT_PLACEMENT = "%FROM pipeline%FOR SHARE%"
WAIT_CHANGE = "%FROM pipeline%FOR UPDATE%"


@contextmanager
def holding(env: Env, tenant: TenantContext, fn: Callable[[Any], Any]) -> Iterator[dict[str, Any]]:
    """독립 트랜잭션 하나(별도 스레드·커넥션)에서 `fn`(실제 application 서비스)을 실행하고 **커밋하지 않은 채**
    잡아 둔다. 블록이 끝나면 커밋한다. 결과는 `box["result"]`."""
    held, release = threading.Event(), threading.Event()
    box: dict[str, Any] = {}

    def body(session: Any) -> None:
        box["result"] = fn(session)
        held.set()
        if not release.wait(30):
            raise AssertionError("잡아 둔 트랜잭션을 풀지 않았다")

    def go() -> None:
        try:
            env.database.unit_of_work(now=T0, tenant=tenant).run(body)
        except BaseException as exc:  # 스레드 예외를 본 스레드로 넘긴다
            box["error"] = exc
        finally:
            held.set()

    thread = threading.Thread(target=go, daemon=True)
    thread.start()
    assert held.wait(30), "잡는 쪽 트랜잭션이 시작되지 않았다"
    if "error" in box:
        raise box["error"]
    try:
        yield box
    finally:
        release.set()
        thread.join(30)
    if "error" in box:
        raise box["error"]
