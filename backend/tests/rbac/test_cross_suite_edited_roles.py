"""교차 권한 스위트를 **역할 권한을 고친 세계**에서 다시 돌린다 (P6 BE-A3, 설계 A-6·A-14 교차 스위트 확장).

기업 B의 역할을 실제 API(`PUT /admin/roles/{id}/permissions`)로 고친다 — 기업 A는 시드 기본값 그대로:
- 영업 관리자(SALES_MANAGER): 범위를 고를 수 있는 권한을 모두 OWN으로 좁힌다
  (`catalog.*`·`integration.*`은 COMPANY만이라 그대로).
- 영업 담당자(SALES_REP): 견적 권한(`quotation.*`)을 모두 뺀다.

기대값은 고친 뒤 DB 권한 행(`world.load_tables`)에서 계산하므로, 아래 시험(교차 스위트의 권한·행 범위 시험을 그대로
가져온 것)이 통과하면 서버가 하드코딩된 기본표가 아니라 저장된 값을 따른다는 뜻이다. 권한 변경은 세션을 끊지 않으므로
로그인한 클라이언트를 그대로 쓴다(다음 요청부터 적용, A-6).
"""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy.engine import URL

from chz_crm.modules.iam import public as iam
from tests.rbac.conftest import build_world
from tests.rbac.test_cross_suite import (  # noqa: F401 - 같은 시험을 이 모듈의 `world`로 모은다
    test_in_scope_commands_succeed,
    test_missing_other_company_and_out_of_scope_records_share_one_404,
    test_role_without_permission_gets_403,
    test_visible_rows_and_levels_match_role_table,
)
from tests.rbac.world import World

ROLES = "/api/v1/admin/roles"
COMPANY_ONLY = ("catalog.", "integration.")


def _all_own(perms: list[tuple[str, str]]) -> list[tuple[str, str]]:
    out = {p: ("COMPANY" if p.startswith(COMPANY_ONLY) else "OWN") for p, _s in perms}
    return sorted(out.items())


def _without_quotation(perms: list[tuple[str, str]]) -> list[tuple[str, str]]:
    return [(p, s) for p, s in perms if not p.startswith("quotation.")]


EDITS = {"SALES_MANAGER": _all_own, "SALES_REP": _without_quotation}


def _edit_company_b(world: World) -> None:
    admin = world.member("B", "admin")
    headers = {"X-CSRF-Token": admin.csrf}
    listed = admin.client.get(ROLES).json()["items"]
    ids = {i["code"]: i["id"] for i in listed}
    for code, change in EDITS.items():
        role: dict[str, Any] = admin.client.get(f"{ROLES}/{ids[code]}").json()
        perms = [
            (row["permission"], g["scope"])
            for row in role["permissions"]
            if row["editable"]
            for g in row["grants"]
        ]
        target = change(perms)
        assert set(target) != set(perms), code  # 실제로 바뀐다
        res = admin.client.put(
            f"{ROLES}/{ids[code]}/permissions",
            json={"permissions": [{"permission": p, "scope": s} for p, s in target]},
            headers={**headers, "If-Match": f'"{role["version"]}"'},
        )
        assert res.status_code == 200, (code, res.text)


@pytest.fixture(scope="module")
def world(test_db_url: URL) -> Iterator[World]:
    """이 모듈만의 세계: 기본 세계와 같게 만든 뒤 기업 B의 역할 두 개를 고친다."""
    with build_world(test_db_url, edit=_edit_company_b) as w:
        yield w


def test_company_b_tables_are_the_edited_values_and_company_a_keeps_the_defaults(
    world: World,
) -> None:
    for member in world.members:
        assert member.table is not None
        defaults = set(iam.grants_of_roles(member.roles))
        edited = member.company_key == "B" and member.roles[0].value in EDITS
        assert (set(member.table) != defaults) is edited, member.label
    manager = world.member("B", "manager")
    assert manager.table is not None
    assert not any(
        g.scope is iam.Scope.COMPANY and not g.permission.startswith(COMPANY_ONLY)
        for g in manager.table
        if g.permission not in ("account.read", "contact.read")  # 고정 권한은 바꿀 수 없다
    )
    rep = world.member("B", "rep")
    assert not rep.has("quotation.read") and world.member("A", "rep").has("quotation.read")
