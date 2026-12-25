"""P6 BE-A3: 역할 비활성화·재활성화·기본값 복원, `availableActions` 전수 대조, Task·활동 조회 묶음 규칙
(docs/project/tasks/P6-roles-stages.md A-2·A-4·A-6·A-8·A-9·A-12). 실제 두 트랜잭션 경합은 `test_roles_a3_races.py`.

역할 설정은 기업마다라 시험끼리 섞이지 않게 **시험마다 새 기업**(`new_company_admins`)을 만든다.
"""

from __future__ import annotations

from typing import Any

from httpx import Response

from chz_crm.modules.iam.domain.rbac import RoleCode
from tests.admin.conftest import call, new_company_admins
from tests.admin.test_roles_a2 import (
    ROLES,
    default_grants,
    detail,
    editable_grants,
    errors_of,
    grants,
    new_role,
    put_perms,
    role_id,
)
from tests.customer.conftest import Env, User


def role_action(admin: User, role: dict[str, Any], name: str, **kw: Any) -> Response:
    version = kw.pop("version", role["version"])
    return call(admin, "POST", f"{ROLES}/{role['id']}/actions/{name}", None, version=version, **kw)


# ---------------------------------------------------------------- Task·활동 조회 묶음 규칙 (API)


def test_task_and_activity_reads_follow_both_lead_and_opportunity_reads(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a3bound")
    role = new_role(admin, "SALES_MANAGER")
    base = editable_grants(role)
    # lead.read를 빼면 task.read·activity.read와 그 행위가 모두 거부된다(Lead 행위도)
    without_lead = [p for p in base if not p[0].startswith("lead.")]
    res = put_perms(admin, role, without_lead)
    bad = {without_lead[int(f[12:-1])][0] for f, _c in errors_of(res)}
    assert {"task.read", "activity.read"} <= bad
    assert all(p.startswith(("task.", "activity.")) for p in bad), bad
    assert {c for _f, c in errors_of(res)} == {"PERMISSION_NOT_ASSIGNABLE"}
    # opportunity.read만 OWN으로 줄이면 COMPANY로 남긴 Task·활동 조회가 거부된다
    narrowed = [(p, "OWN") if p == "opportunity.read" else (p, s) for p, s in base]
    res = put_perms(admin, role, narrowed)
    bad = {narrowed[int(f[12:-1])][0] for f, _c in errors_of(res)}
    assert {"task.read", "activity.read", "report.read"} <= bad
    assert detail(admin, role["id"])["version"] == role["version"]  # 아무것도 바뀌지 않았다
    # 둘 다 OWN으로 줄이고 Task·활동도 OWN이면 통과
    both_own = [
        (p, "OWN")
        if p.startswith(("lead.", "opportunity.", "task.", "activity.", "report.", "quotation."))
        else (p, s)
        for p, s in base
    ]
    ok = put_perms(admin, role, both_own)
    assert ok.status_code == 200, ok.text


def test_copies_of_every_default_role_pass_the_rules_unchanged(env: Env) -> None:
    """기본 역할(ADMIN 제외)의 복사본 편집 가능 권한을 그대로 보내면 통과하고 바뀌는 것이 없다."""
    admin, _ = new_company_admins(env, 2, "a3copies")
    for code in ("SALES_REP", "SALES_MANAGER", "INTEGRATION_OPERATOR"):
        role = new_role(admin, code)
        assert grants(role) == default_grants(RoleCode(code))
        res = put_perms(admin, role, editable_grants(role))
        assert res.status_code == 200, (code, res.text)
        assert res.json()["version"] == role["version"], code
    assert role_id(admin, "SALES_REP")
