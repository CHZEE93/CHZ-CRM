"""P6 BE-A2: 역할 조회·복사·이름·권한 교체, 검증 규칙(A-3~A-5)·시스템 역할 잠금(A-1)·자기 역할(A-4)·감사(A-7)·
즉시 반영(A-6)·provisioning 재실행 보존(A-9) (docs/project/tasks/P6-roles-stages.md).

역할 설정은 기업마다라 시험끼리 섞이지 않게 **시험마다 새 기업**(`new_company_admins`)을 만든다. 실제 두 트랜잭션
경합은 `test_roles_a2_races.py`.
"""

from __future__ import annotations

import itertools
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy import text

from chz_crm.modules.iam.domain import role_rules
from chz_crm.modules.iam.domain.rbac import (
    PERMISSION_ORDER,
    ROLE_GRANTS,
    AccessLevel,
    Grant,
    RoleCode,
    Scope,
)
from chz_crm.provisioning import seed_company
from chz_crm.shared.model import new_id
from chz_crm.shared.tenancy import set_db_company_context
from tests.admin.conftest import AUDIT, USERS, call, create_user, login_as, new_company_admins
from tests.conftest import T0
from tests.customer.conftest import Env, User

ROLES = "/api/v1/admin/roles"


# ---------------------------------------------------------------- 준비


def roles(admin: User) -> dict[str, dict[str, Any]]:
    res = admin.get(ROLES, includeInactive="true")
    assert res.status_code == 200, res.text
    return {i["code"]: i for i in res.json()["items"]}


def detail(admin: User, role_id: str) -> dict[str, Any]:
    res = admin.get(f"{ROLES}/{role_id}")
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    assert res.headers["ETag"] == f'"{body["version"]}"'
    return body


def role_id(admin: User, code: str) -> str:
    return str(roles(admin)[code]["id"])


def copy_role(admin: User, source_code: str, name: str | None = None, **kw: Any) -> Response:
    return call(
        admin,
        "POST",
        ROLES,
        {
            "name": name or f"새 역할 {new_id().hex[-8:]}",
            "sourceRoleId": role_id(admin, source_code),
        },
        **kw,
    )


def new_role(
    admin: User, source_code: str = "SALES_REP", name: str | None = None
) -> dict[str, Any]:
    res = copy_role(admin, source_code, name)
    assert res.status_code == 201, res.text
    body: dict[str, Any] = res.json()
    return body


def put_perms(
    admin: User, role: dict[str, Any], perms: list[tuple[str, str]], **kw: Any
) -> Response:
    version = kw.pop("version", role["version"])
    return call(
        admin,
        "PUT",
        f"{ROLES}/{role['id']}/permissions",
        {"permissions": [{"permission": p, "scope": s} for p, s in perms]},
        version=version,
        **kw,
    )


def grants(body: dict[str, Any]) -> set[tuple[str, str, str]]:
    return {
        (row["permission"], g["scope"], g["accessLevel"])
        for row in body["permissions"]
        for g in row["grants"]
    }


def editable_grants(body: dict[str, Any]) -> list[tuple[str, str]]:
    return [
        (row["permission"], g["scope"])
        for row in body["permissions"]
        if row["editable"]
        for g in row["grants"]
    ]


def action(body: dict[str, Any], name: str) -> dict[str, Any]:
    found: dict[str, Any] = next(a for a in body["availableActions"] if a["action"] == name)
    return found


def default_grants(code: RoleCode) -> set[tuple[str, str, str]]:
    return {(g.permission, g.scope.value, g.access_level.value) for g in ROLE_GRANTS[code]}


def audit_rows(admin: User, entity_id: str, act: str) -> list[dict[str, Any]]:
    res = admin.get(AUDIT, entityId=entity_id, action=act)
    assert res.status_code == 200, res.text
    items: list[dict[str, Any]] = res.json()["items"]
    return items


def errors_of(res: Response) -> list[tuple[str, str]]:
    assert res.status_code == 422, res.text
    return [(e["field"], e["code"]) for e in res.json()["errors"]]


def member_with_roles(env: Env, admin: User, codes: tuple[str, ...]) -> User:
    created = create_user(admin, roles=codes)
    return login_as(env, admin, created)


# ---------------------------------------------------------------- 규칙(순수) — 기본 권한표가 규칙을 모두 만족한다


def test_default_tables_of_editable_roles_pass_the_rules_unchanged() -> None:
    """A-5-4 [사실] "현재 기본 권한표는 이 규칙을 모두 만족한다"
    ADMIN을 뺀 3종을 그대로 다시 보내면 통과·같은 집합."""
    for code in (RoleCode.SALES_REP, RoleCode.SALES_MANAGER, RoleCode.INTEGRATION_OPERATOR):
        current = ROLE_GRANTS[code]
        requested = [
            (g.permission, g.scope.value) for g in current if role_rules.is_editable(g.permission)
        ]
        result, violations = role_rules.check_replacement(requested, current)
        assert violations == [], (code, violations)
        assert result is not None and set(result.grants) == set(current), code


def test_assignable_list_excludes_admin_and_audit_and_fixes_customer_reads() -> None:
    assert role_rules.NOT_ASSIGNABLE == {
        "audit.read",
        "admin.user.manage",
        "admin.role.manage",
        "admin.company.manage",
        "admin.code.manage",
        "admin.pipeline.manage",
    }
    assert role_rules.FIXED == {"account.read", "contact.read"}
    assert role_rules.read_pair("quotation.evidence.read") == "quotation.read"
    assert role_rules.read_pair("integration.mapping.manage") == "integration.read"
    assert role_rules.read_pair("report.read") == "opportunity.read"
    assert role_rules.read_pair("lead.read") is None
    assert role_rules.next_custom_code(["ADMIN", "CUSTOM_2", "CUSTOM_ABC", "CUSTOM_10"]) == (
        "CUSTOM_11"
    )
    assert role_rules.next_custom_code(["SALES_REP"]) == "CUSTOM_1"


def _support(
    pair: str,
    read_scope: Scope | None,
    requested: list[tuple[str, str]],
    current: list[Grant],
    explicit: frozenset[str] = frozenset(),
) -> None:
    """`pair`를 실제 범위 `read_scope`로 쓸 수 있게 채운다(None이면 없이 — 고정 권한이면 요약만). `pair` 자신이
    묶여 있으면(연쇄, `task.read` → 두 조회) 그 조회들은 COMPANY로 둬서 `pair`의 범위를 줄이지 않는다. 단, 시험이
    직접 정한 조회(`explicit`, 겹치는 묶음 — `quotation.evidence.read` → `opportunity.read`·`quotation.read` →
    `opportunity.read`)는 다시 채우지 않는다(정한 값 그대로)."""
    if pair in role_rules.FIXED:
        current.append(
            Grant(
                pair,
                read_scope or Scope.COMPANY,
                AccessLevel.FULL if read_scope else AccessLevel.SUMMARY,
            )
        )
        return
    if read_scope is None:
        return
    requested.append((pair, read_scope.value))
    inner = role_rules.scope_bound(pair)
    for support in inner[0] if inner else ():
        if support not in explicit:
            _support(support, Scope.COMPANY, requested, current, explicit)


def _bound_case(
    permission: str, scope: Scope, reads: dict[str, Scope | None]
) -> list[role_rules.Violation]:
    """묶는 조회마다 `reads`의 실제 범위로 두고 `permission`을 `scope`로 보낸다. 마지막 항목이 `permission`이다."""
    requested: list[tuple[str, str]] = []
    current: list[Grant] = []
    for pair, read_scope in reads.items():
        _support(pair, read_scope, requested, current, frozenset(reads))
    requested.append((permission, scope.value))
    assert len({p for p, _ in requested}) == len(requested), (
        requested
    )  # 받침 권한끼리 겹치지 않는다
    result, violations = role_rules.check_replacement(requested, current)
    assert (result is None) is bool(violations)
    last = len(requested) - 1
    # 다른 위반은 시험이 직접 정한 조회끼리 어긋난 경우뿐이다
    # (겹치는 묶음: `quotation.read`가 `opportunity.read`보다 넓음)
    assert all(requested[v.index][0] in reads for v in violations if v.index != last), violations
    return [v for v in violations if v.index == last]


def test_scope_bound_matches_check_replacement_for_every_permission() -> None:
    """편집표 `scopeBoundBy`·`scopeBoundMode`(규칙 함수 `scope_bound`)가 422 검증과 같다 — 권한 목록 전체.

    - 묶인 행: 묶는 조회가 하나라도 FULL로 없으면 거부. 모두 있으면 AT_MOST는 그중 가장 좁은 범위 이하만, SAME은
      같은 범위만 통과(묶는 조회의 범위 조합 전부).
    - 묶이지 않은 편집 행: 혼자 보내도 허용 범위 전부 통과(다른 권한이 묶지 않는다).
    - 편집할 수 없는 행: 묶임 없음, 422 문구는 `lockedMessage`(화면 문구)로 시작한다
      (고정 권한은 API 설명이 뒤에 붙는다)."""
    rank = {Scope.OWN: 0, Scope.COMPANY: 1}
    bound_rows = 0
    for permission in PERMISSION_ORDER:
        bound = role_rules.scope_bound(permission)
        if not role_rules.is_editable(permission):
            assert bound is None, permission
            message = role_rules.locked_message(permission)
            assert message is not None, permission
            for scope in ("OWN", "COMPANY"):
                _, violations = role_rules.check_replacement([(permission, scope)], [])
                assert [v.code for v in violations] == [role_rules.PERMISSION_NOT_ASSIGNABLE]
                assert violations[0].message.startswith(message), permission
                assert violations[0].message == role_rules.locked_violation_message(permission)
            continue
        assert role_rules.locked_message(permission) is None, permission
        assert role_rules.locked_violation_message(permission) is None, permission
        if bound is None:
            for scope in role_rules.allowed_scopes(permission):
                result, violations = role_rules.check_replacement([(permission, scope.value)], [])
                assert violations == [] and result is not None, (permission, scope)
            continue
        bound_rows += 1
        pairs, mode = bound
        assert pairs and len(set(pairs)) == len(pairs), permission
        options: list[list[Scope | None]] = []
        for pair in pairs:
            # 묶는 조회는 표에 있는 행이다(편집 가능 또는 고정)
            assert role_rules.is_editable(pair) or pair in role_rules.FIXED, pair
            scopes = (
                (Scope.OWN, Scope.COMPANY)
                if pair in role_rules.FIXED
                else role_rules.allowed_scopes(pair)
            )
            options.append([None, *scopes])
        for scope in role_rules.allowed_scopes(permission):
            for combo in itertools.product(*options):
                reads = dict(zip(pairs, combo, strict=True))
                present = [s for s in combo if s is not None]
                if len(present) < len(pairs):
                    ok = False  # 하나라도 없으면 줄 수 없다
                else:
                    limit = min(present, key=lambda s: rank[s])
                    ok = scope is limit if mode == "SAME" else rank[scope] <= rank[limit]
                violations = _bound_case(permission, scope, reads)
                assert (violations == []) is ok, (permission, scope, reads, violations)
    assert bound_rows > 0
    assert role_rules.scope_bound("task.read") == (("lead.read", "opportunity.read"), "AT_MOST")
    assert role_rules.scope_bound("activity.read") == (("lead.read", "opportunity.read"), "AT_MOST")
    assert role_rules.scope_bound("quotation.read") == (("opportunity.read",), "AT_MOST")
    assert role_rules.scope_bound("quotation.evidence.read") == (
        ("opportunity.read", "quotation.read"),
        "AT_MOST",
    )
    assert role_rules.scope_bound("quotation.send") == (("quotation.read",), "AT_MOST")
    assert role_rules.scope_bound("integration.read") is None  # 묶지 않는다(편집표 `notice`로 안내)


def test_task_and_activity_reads_need_both_lead_and_opportunity_reads_chained() -> None:
    """P6 BE-A3: `task.read`·`activity.read`는 `lead.read`·`opportunity.read` 모두 FULL, 둘 중 좁은 범위 이하.
    연쇄: 조회와 그 행위가 한 요청에서 함께 넓으면 **둘 다** 위반으로 나온다(행위는 줄어든 조회 범위로 판정)."""
    full = [
        ("lead.read", "OWN"),
        ("opportunity.read", "COMPANY"),
        ("task.read", "COMPANY"),
        ("task.update", "COMPANY"),
        ("activity.read", "OWN"),
    ]
    _, violations = role_rules.check_replacement(full, [])
    assert [(v.field, v.message) for v in violations] == [
        (
            "permissions[2]",
            "'Lead 조회', '영업기회 조회' 권한의 범위 중 좁은 쪽(본인)보다 넓게 줄 수 없습니다.",
        ),
        ("permissions[3]", "'Task 조회' 권한의 범위(본인)보다 넓게 줄 수 없습니다."),
    ]
    # 둘 중 하나가 없으면 조회와 그 행위 모두 거부
    _, violations = role_rules.check_replacement(
        [("opportunity.read", "COMPANY"), ("task.read", "OWN"), ("task.create", "OWN")], []
    )
    assert [(v.field, v.message) for v in violations] == [
        (
            "permissions[1]",
            "'Lead 조회', '영업기회 조회' 권한(전체 보기)이 모두 있어야 이 권한을 줄 수 있습니다.",
        ),
        ("permissions[2]", "'Task 조회' 권한(전체 보기)이 없어 이 권한을 줄 수 없습니다."),
    ]
    ok, violations = role_rules.check_replacement(
        [("lead.read", "OWN"), ("opportunity.read", "OWN"), ("task.read", "OWN")], []
    )
    assert violations == [] and ok is not None


def test_default_role_tables_satisfy_the_task_activity_rule() -> None:
    """기본 역할 4종(시드 권한표) 모두 새 규칙을 만족한다 — 기본값 복원(A-8) 결과도 이 표다."""
    for code in RoleCode:
        table = ROLE_GRANTS[code]
        for permission in ("task.read", "activity.read"):
            scope = role_rules.effective_scope(table, permission)
            assert scope == next((g.scope for g in table if g.permission == permission), None), (
                code,
                permission,
            )


# ---------------------------------------------------------------- 조회


def test_detail_has_full_permission_table_actions_and_etag(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2get")
    rep = detail(admin, role_id(admin, "SALES_REP"))
    assert [r["permission"] for r in rep["permissions"]] == list(PERMISSION_ORDER)
    assert grants(rep) == default_grants(RoleCode.SALES_REP)
    assert {k for k in rep if k not in ("permissions", "availableActions")} == {
        "id",
        "code",
        "name",
        "isSystem",
        "isActive",
        "assignedCount",
        "version",
    }
    rows = {r["permission"]: r for r in rep["permissions"]}
    assert rows["account.read"] == {
        "permission": "account.read",
        "label": "고객 조회·검색",
        "grants": [
            {"scope": "OWN", "accessLevel": "FULL"},
            {"scope": "COMPANY", "accessLevel": "SUMMARY"},
        ],
        "defaultGrants": [
            {"scope": "OWN", "accessLevel": "FULL"},
            {"scope": "COMPANY", "accessLevel": "SUMMARY"},
        ],
        "allowedScopes": [],
        "editable": False,
        "lockedReason": "PERMISSION_NOT_ASSIGNABLE",
        "scopeBoundBy": [],
        "scopeBoundMode": None,
        "lockedMessage": role_rules.FIXED_MESSAGE,
        "notice": None,
    }
    for p in ("admin.role.manage", "audit.read", "contact.read"):
        assert (
            rows[p]["editable"] is False and rows[p]["lockedReason"] == "PERMISSION_NOT_ASSIGNABLE"
        )
        assert rows[p]["scopeBoundBy"] == [] and rows[p]["scopeBoundMode"] is None
    assert rows["admin.user.manage"]["lockedMessage"] == role_rules.NOT_ASSIGNABLE_MESSAGE
    assert rows["lead.update"]["allowedScopes"] == ["OWN", "COMPANY"]
    assert rows["lead.update"]["editable"] is True and rows["lead.update"]["lockedReason"] is None
    assert (rows["lead.update"]["scopeBoundBy"], rows["lead.update"]["scopeBoundMode"]) == (
        ["lead.read"],
        "AT_MOST",
    )
    assert rows["lead.update"]["lockedMessage"] is None
    assert (rows["report.read"]["scopeBoundBy"], rows["report.read"]["scopeBoundMode"]) == (
        ["opportunity.read"],
        "SAME",
    )
    assert (rows["task.read"]["scopeBoundBy"], rows["task.read"]["scopeBoundMode"]) == (
        ["lead.read", "opportunity.read"],
        "AT_MOST",
    )
    assert (rows["lead.read"]["scopeBoundBy"], rows["lead.read"]["scopeBoundMode"]) == ([], None)
    # 표의 값 = 규칙 함수의 값(행마다 — 라우트가 따로 만들지 않는다)
    for p, row in rows.items():
        bound = role_rules.scope_bound(p)
        expected = (list(bound[0]), bound[1]) if bound else ([], None)
        assert (row["scopeBoundBy"], row["scopeBoundMode"]) == expected, p
        assert row["lockedMessage"] == role_rules.locked_message(p), p
        assert (row["lockedMessage"] is None) is row["editable"], p
    assert rows["catalog.read"]["allowedScopes"] == ["COMPANY"]
    assert rows["integration.retry"]["allowedScopes"] == ["COMPANY"]
    assert rows["lead.transfer"]["grants"] == []
    assert action(rep, "update") == {
        "action": "update",
        "enabled": False,
        "reasonCode": "SYSTEM_ROLE_PROTECTED",
    }
    assert action(rep, "update-permissions")["enabled"] is True
    assert action(rep, "copy")["enabled"] is True

    adm = detail(admin, role_id(admin, "ADMIN"))
    assert grants(adm) == default_grants(RoleCode.ADMIN)
    assert adm["assignedCount"] == 2
    for name in ("update", "update-permissions", "copy"):
        assert action(adm, name)["reasonCode"] == "SYSTEM_ROLE_PROTECTED", name


def test_detail_of_missing_or_other_company_role_is_the_same_404(env: Env) -> None:
    a_admin, _ = new_company_admins(env, 2, "a2nf")
    b_admin, _ = new_company_admins(env, 2, "a2nfb")
    other = role_id(b_admin, "SALES_REP")
    r1 = a_admin.get(f"{ROLES}/{other}")
    r2 = a_admin.get(f"{ROLES}/{new_id()}")
    assert r1.status_code == r2.status_code == 404
    assert r1.json()["code"] == r2.json()["code"] == "NOT_FOUND"
    # 변경도 같다(데이터 범위 단계에서 404, If-Match 전)
    stale = {"id": other, "version": 999}
    assert put_perms(a_admin, stale, []).status_code == 404
    assert call(a_admin, "PATCH", f"{ROLES}/{other}", {"name": "x"}, version=1).status_code == 404
    # 다른 기업 역할을 복사 원본으로 → 422 sourceRoleId (본문 값이라 404가 아니다)
    res = call(a_admin, "POST", ROLES, {"name": "다른 기업 복사", "sourceRoleId": other})
    assert errors_of(res) == [("sourceRoleId", "INVALID_CHOICE")]
    assert detail(b_admin, other)["version"] == 1


def test_role_endpoints_need_admin_role_manage(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2perm")
    manager = member_with_roles(env, admin, ("SALES_MANAGER",))
    rid = role_id(admin, "SALES_REP")
    assert manager.get(f"{ROLES}/{rid}").status_code == 403
    assert call(manager, "POST", ROLES, {"name": "x", "sourceRoleId": rid}).status_code == 403
    assert (
        call(
            manager, "PUT", f"{ROLES}/{rid}/permissions", {"permissions": []}, version=1
        ).status_code
        == 403
    )
    assert call(manager, "PATCH", f"{ROLES}/{rid}", {"name": "x"}, version=1).status_code == 403


# ---------------------------------------------------------------- 복사로 새 역할 (A-2)


def test_copy_creates_custom_role_with_the_source_permissions_and_audit(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2copy")
    res = copy_role(admin, "SALES_MANAGER", "  지역 영업 관리자  ")
    assert res.status_code == 201, res.text
    body = res.json()
    assert res.headers["Location"] == f"/api/v1/admin/roles/{body['id']}"
    assert res.headers["ETag"] == '"1"'
    assert body["code"] == "CUSTOM_1" and body["name"] == "지역 영업 관리자"
    assert body["isSystem"] is False and body["isActive"] is True
    assert body["assignedCount"] == 0 and body["version"] == 1
    assert grants(body) == default_grants(RoleCode.SALES_MANAGER)
    assert action(body, "update")["enabled"] is True
    assert action(body, "update-permissions")["enabled"] is True
    assert action(body, "copy")["enabled"] is True
    assert detail(admin, body["id"]) == body

    second = new_role(admin, "CUSTOM_1", "두 번째 복사")  # 새 역할도 원본이 될 수 있다
    assert second["code"] == "CUSTOM_2" and grants(second) == grants(body)
    listed = roles(admin)
    assert list(listed)[4:] == ["CUSTOM_1", "CUSTOM_2"]

    (row,) = audit_rows(admin, body["id"], "role.create")
    assert row["entityType"] == "role"
    changes = row["changes"]
    assert changes["code"] == [None, "CUSTOM_1"] and changes["name"] == [None, "지역 영업 관리자"]
    removed, added = changes["permissions"]
    assert removed == [] and "quotation.evidence.read:COMPANY:FULL" in added  # 값은 가리지 않는다
    assert len(added) == len(default_grants(RoleCode.SALES_MANAGER))


def test_copy_rejects_bad_source_and_duplicate_name_in_one_422(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2copybad")
    admin_role = role_id(admin, "ADMIN")
    res = call(admin, "POST", ROLES, {"name": "영업 담당자", "sourceRoleId": admin_role})
    assert errors_of(res) == [("name", "INVALID_VALUE"), ("sourceRoleId", "INVALID_CHOICE")]
    res = call(admin, "POST", ROLES, {"name": "없는 원본", "sourceRoleId": str(new_id())})
    assert errors_of(res) == [("sourceRoleId", "INVALID_CHOICE")]

    custom = new_role(admin, name="Field Team")
    res = copy_role(admin, "SALES_REP", "field team")  # 대소문자 무시 중복
    assert errors_of(res) == [("name", "INVALID_VALUE")]
    # 꺼진 역할은 원본이 될 수 없다(비활성화 API는 BE-A3 — 소유자 연결로 끈다)
    with env.owner_engine.begin() as conn:
        set_db_company_context(conn, admin.company_id)
        conn.execute(text("UPDATE role SET is_active = false WHERE id = :i"), {"i": custom["id"]})
    res = call(admin, "POST", ROLES, {"name": "꺼진 원본 복사", "sourceRoleId": custom["id"]})
    assert errors_of(res) == [("sourceRoleId", "INVALID_CHOICE")]
    assert action(detail(admin, custom["id"]), "copy")["reasonCode"] == "INVALID_STATE_TRANSITION"
    # 이름 형식: 앞뒤 공백을 자른 뒤 1~100자
    res = copy_role(admin, "SALES_REP", "   ")
    assert errors_of(res) == [("name", "REQUIRED")]
    res = copy_role(admin, "SALES_REP", "가" * 101)
    assert errors_of(res) == [("name", "TOO_LONG")]
    assert new_role(admin, name=" " + "가" * 100 + " ")["name"] == "가" * 100
    assert sorted(roles(admin)) == sorted([*(c.value for c in RoleCode), "CUSTOM_1", "CUSTOM_2"])


def test_copy_replays_with_the_same_idempotency_key(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2idem")
    key = f"a2-{new_id().hex}"
    first = copy_role(admin, "SALES_REP", "멱등 역할", key=key)
    again = call(
        admin,
        "POST",
        ROLES,
        {"name": "멱등 역할", "sourceRoleId": role_id(admin, "SALES_REP")},
        key=key,
    )
    assert first.status_code == again.status_code == 201
    assert first.json()["id"] == again.json()["id"]
    assert [c for c in roles(admin) if c.startswith("CUSTOM_")] == ["CUSTOM_1"]


# ---------------------------------------------------------------- 이름 변경


def test_rename_custom_role_only_with_if_match_and_audit(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2ren")
    role = new_role(admin, name="이전 이름")
    path = f"{ROLES}/{role['id']}"
    assert call(admin, "PATCH", path, {"name": "새 이름"}).status_code == 428
    stale = call(admin, "PATCH", path, {"name": "새 이름"}, version=role["version"] + 5)
    assert stale.status_code == 412 and stale.json()["code"] == "VERSION_CONFLICT"
    res = call(admin, "PATCH", path, {"name": "  새 이름 "}, version=role["version"])
    assert res.status_code == 200, res.text
    assert res.json()["name"] == "새 이름" and res.json()["version"] == role["version"] + 1
    assert res.headers["ETag"] == f'"{role["version"] + 1}"'
    same = call(admin, "PATCH", path, {"name": "새 이름"}, version=role["version"] + 1)
    assert same.status_code == 200 and same.json()["version"] == role["version"] + 1
    (row,) = audit_rows(admin, role["id"], "role.rename")
    assert row["changes"] == {"name": ["이전 이름", "새 이름"]}

    dup = call(admin, "PATCH", path, {"name": "영업 관리자"}, version=role["version"] + 1)
    assert errors_of(dup) == [("name", "INVALID_VALUE")]
    for code in ("SALES_REP", "ADMIN"):
        sys_role = detail(admin, role_id(admin, code))
        res = call(admin, "PATCH", f"{ROLES}/{sys_role['id']}", {"name": "바꾼 이름"}, version=1)
        assert res.status_code == 409 and res.json()["code"] == "SYSTEM_ROLE_PROTECTED", code
    assert roles(admin)["SALES_REP"]["name"] == "영업 담당자"


# ---------------------------------------------------------------- 권한 교체


def test_replace_permissions_keeps_fixed_reads_bumps_version_and_audits_the_diff(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2put")
    role = new_role(admin, "SALES_REP")
    wanted = [
        ("lead.read", "COMPANY"),
        ("lead.update", "COMPANY"),
        ("opportunity.read", "COMPANY"),
        ("report.read", "COMPANY"),
        ("quotation.read", "OWN"),
        ("quotation.evidence.read", "OWN"),
        ("catalog.read", "COMPANY"),
        ("account.update", "OWN"),
    ]
    res = put_perms(admin, role, wanted)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["version"] == role["version"] + 1 and res.headers["ETag"] == f'"{body["version"]}"'
    fixed = {g for g in default_grants(RoleCode.SALES_REP) if g[0] in role_rules.FIXED}
    assert grants(body) == fixed | {(p, s, "FULL") for p, s in wanted}
    assert (
        body.pop("ownershipWarnings") == [] and body.pop("ownershipWarningsTotal") == 0
    )  # 보유자 없음
    assert detail(admin, role["id"]) == body

    (row,) = audit_rows(admin, role["id"], "role.update_permissions")
    removed, added = row["changes"]["permissions"]
    assert sorted(added) == sorted(
        f"{p}:{s}:FULL"
        for p, s in wanted
        if (p, s, "FULL") not in default_grants(RoleCode.SALES_REP)
    )
    assert "quotation.evidence.read:OWN:FULL" not in removed  # 그대로 둔 권한은 차이에 없다
    assert "lead.read:OWN:FULL" in removed and "lead.read:COMPANY:FULL" in added
    assert not any(x.startswith(("account.read", "contact.read")) for x in removed + added)

    again = put_perms(admin, body, wanted)  # 같은 집합 → 변경 없음
    assert again.status_code == 200 and again.json()["version"] == body["version"]
    assert len(audit_rows(admin, role["id"], "role.update_permissions")) == 1

    cleared = put_perms(admin, body, [])  # 편집 가능 권한 전부 빼기 — 고정 권한만 남는다
    assert cleared.status_code == 200 and grants(cleared.json()) == fixed


def test_system_sales_roles_can_be_edited_but_admin_role_is_locked(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2sys")
    manager = detail(admin, role_id(admin, "SALES_MANAGER"))
    keep = [p for p in editable_grants(manager) if p[0] != "lead.transfer"]
    res = put_perms(admin, manager, keep)
    assert res.status_code == 200, res.text
    assert ("lead.transfer", "COMPANY", "FULL") not in grants(res.json())

    adm = detail(admin, role_id(admin, "ADMIN"))
    # 검사 순서: If-Match(412)가 시스템 역할 보호(409)보다 먼저
    stale = put_perms(admin, adm, [], version=adm["version"] + 3)
    assert stale.status_code == 412
    locked = put_perms(admin, adm, [("catalog.read", "COMPANY")])
    assert locked.status_code == 409 and locked.json()["code"] == "SYSTEM_ROLE_PROTECTED"
    # 409가 422보다 먼저(보낸 본문이 규칙 위반이어도)
    locked = put_perms(admin, adm, [("admin.user.manage", "COMPANY")])
    assert locked.status_code == 409 and locked.json()["code"] == "SYSTEM_ROLE_PROTECTED"
    assert grants(detail(admin, adm["id"])) == default_grants(RoleCode.ADMIN)
    assert (
        call(admin, "PUT", f"{ROLES}/{adm['id']}/permissions", {"permissions": []}).status_code
        == 428
    )


def test_admin_cannot_change_a_role_assigned_to_themselves(env: Env) -> None:
    admin1, admin2 = new_company_admins(env, 2, "a2self")
    role = new_role(admin1, "INTEGRATION_OPERATOR", "연동 보조")
    target = admin1.get(f"{USERS}/{admin2.user_id}").json()
    res = call(
        admin1,
        "PUT",
        f"{USERS}/{admin2.user_id}/roles",
        {"roles": ["ADMIN", role["code"]]},
        version=target["version"],
    )
    assert res.status_code == 200, res.text
    admin2 = env.relogin(admin2)  # 역할 배정은 그 사용자의 세션을 끊는다

    mine = detail(admin2, role["id"])
    assert mine["assignedCount"] == 1
    for name in ("update", "update-permissions"):
        assert action(mine, name) == {
            "action": name,
            "enabled": False,
            "reasonCode": "SELF_CHANGE_FORBIDDEN",
        }
    res = put_perms(admin2, mine, [("integration.read", "COMPANY")])
    assert res.status_code == 409 and res.json()["code"] == "SELF_CHANGE_FORBIDDEN"
    res = call(admin2, "PATCH", f"{ROLES}/{role['id']}", {"name": "바꿈"}, version=mine["version"])
    assert res.status_code == 409 and res.json()["code"] == "SELF_CHANGE_FORBIDDEN"
    assert detail(admin2, role["id"])["version"] == mine["version"]

    other = detail(admin1, role["id"])  # 배정받지 않은 관리자는 바꿀 수 있다
    assert action(other, "update-permissions")["enabled"] is True
    res = put_perms(admin1, other, [("integration.read", "COMPANY")])
    assert res.status_code == 200, res.text


def test_rule_violations_are_one_422_with_every_field_and_nothing_changes(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2rules")
    role = new_role(admin, "SALES_REP")
    body = [
        ("admin.user.manage", "COMPANY"),  # 0 관리자 권한
        ("audit.read", "COMPANY"),  # 1 감사 조회
        ("account.read", "COMPANY"),  # 2 고객 조회 확대(고정 권한)
        ("lead.read", "TEAM"),  # 3 TEAM(P1)
        ("catalog.manage", "OWN"),  # 4 회사 단위 권한의 OWN
        ("no.such", "OWN"),  # 5 목록 밖
        ("lead.update", "COMPANY"),  # 6 조회(없음 — 3이 거부됨)보다 넓음
        ("opportunity.update", "OWN"),  # 7 opportunity.read 없음
        ("quotation.read", "OWN"),  # 8 opportunity.read 없음(P6 BE-A3 견적 조회 묶음)
        ("quotation.evidence.read", "COMPANY"),  # 9 quotation.read(OWN)보다 넓음
        ("quotation.read", "COMPANY"),  # 10 같은 권한 두 번
        ("integration.mapping.manage", "COMPANY"),  # 11 integration.read 없음
        ("contact.update", "COMPANY"),  # 12 contact.read FULL은 OWN뿐(O+S)
        ("contact.update", "OWN"),  # 13 같은 권한 두 번
    ]
    res = put_perms(admin, role, body)
    assert errors_of(res) == [
        ("permissions[0]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[1]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[2]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[3]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[4]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[5]", "INVALID_CHOICE"),
        ("permissions[6]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[7]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[8]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[9]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[10]", "INVALID_VALUE"),
        ("permissions[11]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[12]", "PERMISSION_NOT_ASSIGNABLE"),
        ("permissions[13]", "INVALID_VALUE"),
    ]
    assert res.json()["detail"] == "14개 항목을 확인해 주세요."
    # 편집할 수 없는 권한의 422 문구는 편집표 lockedMessage(화면 문구)로 시작한다
    messages = {e["field"]: e["message"] for e in res.json()["errors"]}
    rows = {r["permission"]: r for r in role["permissions"]}
    for i in (0, 1):
        assert messages[f"permissions[{i}]"] == rows[body[i][0]]["lockedMessage"], i
    assert rows["account.read"]["lockedMessage"] == "고객·담당자 조회 권한은 바꿀 수 없습니다."
    assert messages["permissions[2]"] == (
        "고객·담당자 조회 권한은 바꿀 수 없습니다. 보내지 않으면 지금 값을 유지합니다."
    )
    after = detail(admin, role["id"])
    assert after["version"] == role["version"] and grants(after) == grants(role)
    assert audit_rows(admin, role["id"], "role.update_permissions") == []

    # report.read는 opportunity.read와 같은 범위만
    res = put_perms(admin, role, [("opportunity.read", "OWN"), ("report.read", "COMPANY")])
    assert errors_of(res) == [("permissions[1]", "PERMISSION_NOT_ASSIGNABLE")]
    res = put_perms(admin, role, [("opportunity.read", "COMPANY"), ("report.read", "OWN")])
    assert errors_of(res) == [("permissions[1]", "PERMISSION_NOT_ASSIGNABLE")]
    ok = put_perms(admin, role, [("report.read", "COMPANY"), ("opportunity.read", "COMPANY")])
    assert ok.status_code == 200, ok.text
    # 요약(SUMMARY)만 있는 조회로는 행위를 줄 수 없다: 연동 운영자 복사본의 account.read는 S뿐
    ops = new_role(admin, "INTEGRATION_OPERATOR")
    res = put_perms(admin, ops, [("account.update", "OWN")])
    assert errors_of(res) == [("permissions[0]", "PERMISSION_NOT_ASSIGNABLE")]
    # 형식: 범위 열거 밖은 스키마 422(INVALID_CHOICE), accessLevel은 받지 않는다(UNKNOWN_FIELD)
    res = call(
        admin,
        "PUT",
        f"{ROLES}/{role['id']}/permissions",
        {"permissions": [{"permission": "lead.read", "scope": "ALL", "accessLevel": "FULL"}]},
        version=1,
    )
    assert sorted(errors_of(res)) == [
        ("permissions[0].accessLevel", "UNKNOWN_FIELD"),
        ("permissions[0].scope", "INVALID_CHOICE"),
    ]


# ---------------------------------------------------------------- A-6 즉시 반영


def test_removed_permission_is_403_on_the_very_next_request_of_the_same_session(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2now")
    role = new_role(admin, "SALES_REP", "즉시 반영 역할")
    rep = member_with_roles(env, admin, (role["code"],))
    assert rep.get("/api/v1/leads").status_code == 200
    me = rep.get("/api/v1/auth/me").json()
    assert any(p["permission"] == "lead.read" for p in me["permissions"])

    # Lead 조회를 빼면 그에 묶인 Task·활동 조회(BE-A3 규칙)도 함께 뺀다
    keep = [
        p for p in editable_grants(role) if not p[0].startswith(("lead.", "task.", "activity."))
    ]
    res = put_perms(admin, role, keep)
    assert res.status_code == 200, res.text

    nxt = rep.get("/api/v1/leads")  # 같은 세션(재로그인 없음)의 바로 다음 요청
    assert nxt.status_code == 403 and nxt.json()["code"] == "FORBIDDEN"
    me = rep.get("/api/v1/auth/me")
    assert me.status_code == 200  # 세션은 끊지 않는다
    assert not any(p["permission"].startswith("lead.") for p in me.json()["permissions"])

    back = put_perms(
        admin, res.json(), [*keep, ("lead.read", "OWN")]
    )  # 다시 주면 다음 요청부터 200
    assert back.status_code == 200, back.text
    assert rep.get("/api/v1/leads").status_code == 200


# ---------------------------------------------------------------- A-9 provisioning 재실행


def test_provisioning_rerun_keeps_permission_edits_and_custom_role_names(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "a2seed")
    rep = detail(admin, role_id(admin, "SALES_REP"))
    edited = put_perms(admin, rep, [p for p in editable_grants(rep) if p[0] != "quotation.send"])
    assert edited.status_code == 200, edited.text
    custom = new_role(admin, "SALES_MANAGER", "보존 역할")
    renamed = call(admin, "PATCH", f"{ROLES}/{custom['id']}", {"name": "바꾼 보존 역할"}, version=1)
    assert renamed.status_code == 200, renamed.text
    before = {c: detail(admin, i["id"]) for c, i in roles(admin).items()}

    for _ in range(2):
        with env.owner_engine.begin() as conn:
            seed_company(conn, company_id=admin.company_id, now=T0)

    after = {c: detail(admin, i["id"]) for c, i in roles(admin).items()}
    assert after == before
    assert ("quotation.send", "OWN", "FULL") not in grants(after["SALES_REP"])
    assert after[custom["code"]]["name"] == "바꾼 보존 역할"


def test_created_member_holding_only_a_custom_role_sees_its_menu(env: Env) -> None:
    """복사한 역할만 가진 사용자도 원본과 같은 권한으로 동작한다(배정은 기존 역할 배정 API)."""
    admin, _ = new_company_admins(env, 2, "a2member")
    role = new_role(admin, "SALES_MANAGER", "관리자 복사")
    member = member_with_roles(env, admin, (role["code"],))
    me = member.get("/api/v1/auth/me").json()
    assert me["roles"] == [role["code"]]
    assert me["roleRefs"] == [{"code": role["code"], "name": "관리자 복사"}]
    assert {
        (p["permission"], p["scope"], p["accessLevel"]) for p in me["permissions"]
    } == default_grants(RoleCode.SALES_MANAGER)
    assert member.get("/api/v1/leads").status_code == 200
    assert UUID(role["id"])
