"""P7-BE-1: 권한 표시 이름(`rbac.PERMISSION_LABELS`)·범위 표기(`rbac.SCOPE_LABELS`)와 그것을 쓰는 응답·문구.

- 권한 목록(`rbac.PERMISSIONS`)의 모든 권한이 이름을 가진다 — 권한표에 권한을 더하고 이름을 빠뜨리면 여기서 실패한다.
- 편집표(`GET /admin/roles/{id}`)의 모든 행에 `label`이 있다.
- 역할 규칙의 사람이 읽는 문구(422 `PERMISSION_NOT_ASSIGNABLE`·`lockedMessage`·`notice`)에 권한 코드·범위 코드가 없다.
"""

from __future__ import annotations

import re

from chz_crm.modules.iam.domain import role_rules
from chz_crm.modules.iam.domain.rbac import (
    PERMISSION_LABELS,
    PERMISSION_ORDER,
    PERMISSIONS,
    SCOPE_LABELS,
    SUPPORTED_SCOPES,
    Scope,
    permission_label,
)
from tests.admin.conftest import new_company_admins
from tests.admin.test_roles_a2 import detail, new_role, role_id
from tests.customer.conftest import Env

#: 문구 안의 권한 코드(`<resource>.<action>`)·범위 코드
_CODE = re.compile(r"[a-z_]+\.[a-z_]+|\b(?:OWN|COMPANY)\b")


def test_every_permission_in_the_registry_has_a_label() -> None:
    assert set(PERMISSION_LABELS) == PERMISSIONS, {
        "이름 없음": sorted(PERMISSIONS - set(PERMISSION_LABELS)),
        "목록에 없음": sorted(set(PERMISSION_LABELS) - PERMISSIONS),
    }
    assert all(label.strip() == label and label for label in PERMISSION_LABELS.values())
    # 이름으로 권한을 구분할 수 있다
    assert len(set(PERMISSION_LABELS.values())) == len(PERMISSION_LABELS)
    assert set(SCOPE_LABELS) == SUPPORTED_SCOPES
    assert SCOPE_LABELS == {Scope.OWN: "본인", Scope.COMPANY: "기업 전체"}


def _messages() -> list[str]:
    """역할 규칙이 내는 사람이 읽는 문구 전부: 편집할 수 없는 권한·COMPANY만·묶음(없음·넓음·같은 범위) 위반."""
    out: list[str] = []
    for permission in PERMISSION_ORDER:
        for scope in ("OWN", "COMPANY"):
            _, violations = role_rules.check_replacement([(permission, scope)], [])
            out.extend(v.message for v in violations)
        bound = role_rules.scope_bound(permission)
        # 묶는 조회를 모두 OWN으로 주고 이 권한을 COMPANY로 = 넓음·같은 범위 위반
        if bound is not None:
            reads = [(p, "OWN") for p in bound[0]]
            _, violations = role_rules.check_replacement([*reads, (permission, "COMPANY")], [])
            out.extend(v.message for v in violations)
        for text in (role_rules.locked_message(permission), role_rules.notice(permission)):
            if text is not None:
                out.append(text)
    return out


def test_role_rule_messages_use_labels_not_codes() -> None:
    messages = _messages()
    assert messages
    leaked = sorted({m for m in messages if _CODE.search(m)})
    assert leaked == []
    # 묶음 문구는 표시 이름을 화면과 같은 모양('이름', '이름')으로 싣는다
    assert (
        "'Lead 조회', '영업기회 조회' 권한(전체 보기)이 모두 있어야 이 권한을 줄 수 있습니다."
        in messages
    )
    assert "'영업기회 조회' 권한과 같은 범위(본인)로만 줄 수 있습니다." in messages
    assert "이 권한은 기업 전체 범위로만 줄 수 있습니다." in messages


def test_role_detail_rows_carry_the_label(env: Env) -> None:
    admin, _ = new_company_admins(env, 2, "p7label")
    for role in (
        detail(admin, role_id(admin, "ADMIN")),
        detail(admin, role_id(admin, "SALES_REP")),
        new_role(admin, "SALES_MANAGER"),
    ):
        rows = role["permissions"]
        assert [r["permission"] for r in rows] == list(PERMISSION_ORDER)
        assert [r["label"] for r in rows] == [permission_label(r["permission"]) for r in rows]
