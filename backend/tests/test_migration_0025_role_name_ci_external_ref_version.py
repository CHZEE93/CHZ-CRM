"""마이그레이션 0025(역할 이름 대소문자 무시 유일 + `external_ref.version`, P6 BE-A3): 직전 head(0024) → 새 head.

- 0 → head는 `test_migrations.py`(전체 적용 + 모델·스키마 일치 + 규약·RLS)가 한다.
- 여기서는 **이미 데이터가 있는 DB**를 흉내 낸다: 0024까지 적용 → 가상 기업의 역할·권한 행·외부 매핑 행을 넣고 → head
  적용 → 행이 그대로이고 기존 매핑 행의 version은 1, 유일 인덱스가 생기고, 테이블 권한(crm_app·crm_worker)은 그대로다.
- 대소문자만 다른 역할 이름이 이미 있으면 이름을 바꾸지 않고 (기업, 역할 id, 이름)을 알리며 멈춘다.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID

import pytest
from alembic import command
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection
from sqlalchemy.pool import NullPool

from chz_crm.devtools import migrations_check as mc
from chz_crm.shared.model import new_id

NOW = datetime(2026, 12, 25, tzinfo=UTC)
_ROLE_COLUMNS = "id, company_id, code, name, is_system, is_active, version, created_at, updated_at"
_PERM_COLUMNS = "id, company_id, role_id, permission, scope, access_level"
_REF_COLUMNS = (
    "id, company_id, system, target_id, entity_type, entity_id, external_id, external_code, "
    "external_uom, linked_at, linked_by, created_at, updated_at, created_by, updated_by"
)
_GRANTS = text(
    "SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants "
    "WHERE table_name IN ('role', 'role_permission', 'external_ref') "
    "AND grantee IN ('crm_app', 'crm_worker') ORDER BY 1, 2, 3"
)


def _company(conn: Connection, n: int) -> tuple[UUID, UUID]:
    user_id, company_id = new_id(), new_id()
    conn.execute(
        text(
            "INSERT INTO app_user (id, email, display_name, status, is_system, must_change_password, "
            "created_at, updated_at) VALUES (:id, :email, '가상 사용자', 'ACTIVE', true, false, "
            ":now, :now)"
        ),
        {"id": user_id, "email": f"p6-role-migration-{n}@example.test", "now": NOW},
    )
    currency = conn.execute(text("SELECT code FROM currency ORDER BY code LIMIT 1")).scalar_one()
    conn.execute(
        text(
            "INSERT INTO company (id, name, base_currency, timezone, locale, version) "
            "VALUES (:id, :name, :cur, 'Asia/Seoul', 'ko-KR', 1)"
        ),
        {"id": company_id, "name": f"역할 마이그레이션 가상기업 {n}", "cur": currency},
    )
    return company_id, user_id


def _role(
    conn: Connection, company_id: UUID, user_id: UUID, code: str, name: str, **kw: Any
) -> UUID:
    role_id = new_id()
    conn.execute(
        text(
            "INSERT INTO role (id, company_id, created_at, updated_at, created_by, updated_by, code, "
            "name, is_system, is_active) VALUES (:id, :c, :now, :now, :u, :u, :code, :name, :sys, "
            ":active)"
        ),
        {
            "id": role_id,
            "c": company_id,
            "u": user_id,
            "now": NOW,
            "code": code,
            "name": name,
            "sys": kw.get("is_system", False),
            "active": kw.get("is_active", True),
        },
    )
    return role_id


def _seed(conn: Connection) -> UUID:
    """0024 스키마에 가상 기업 하나: 시스템 역할 1·새 역할 2(하나는 꺼짐)·권한 행·ERP 매핑 2행(정정된 행 포함)."""
    company_id, user_id = _company(conn, 1)
    base = {"c": company_id, "u": user_id, "now": NOW}
    rep = _role(conn, company_id, user_id, "SALES_REP", "영업 담당자", is_system=True)
    custom = _role(conn, company_id, user_id, "CUSTOM_1", "Sales Team")
    _role(conn, company_id, user_id, "CUSTOM_2", "Support", is_active=False)
    for role_id, permission, scope in (
        (rep, "opportunity.read", "OWN"),
        (custom, "opportunity.read", "COMPANY"),
        (custom, "report.read", "COMPANY"),
    ):
        conn.execute(
            text(
                "INSERT INTO role_permission (id, company_id, created_at, updated_at, created_by, "
                "updated_by, role_id, permission, scope, access_level) VALUES (:id, :c, :now, :now, "
                ":u, :u, :r, :p, :s, 'FULL')"
            ),
            {**base, "id": new_id(), "r": role_id, "p": permission, "s": scope},
        )
    for entity_type, external_id, uom in (("CUSTOMER", "C-100", None), ("PRODUCT", "P-200", "EA")):
        conn.execute(
            text(
                "INSERT INTO external_ref (id, company_id, created_at, updated_at, created_by, "
                "updated_by, system, target_id, entity_type, entity_id, external_id, external_code, "
                "external_uom, linked_at, linked_by) VALUES (:id, :c, :now, :now, :u, :u, 'ERP', "
                "'default', :t, :e, :x, :x, :uom, :now, :u)"
            ),
            {**base, "id": new_id(), "t": entity_type, "e": new_id(), "x": external_id, "uom": uom},
        )
    return company_id


def _snapshot(conn: Connection) -> dict[str, Any]:
    return {
        "role": conn.execute(text(f"SELECT {_ROLE_COLUMNS} FROM role ORDER BY id")).all(),
        "perm": conn.execute(
            text(f"SELECT {_PERM_COLUMNS} FROM role_permission ORDER BY id")
        ).all(),
        "ref": conn.execute(text(f"SELECT {_REF_COLUMNS} FROM external_ref ORDER BY id")).all(),
        "grants": conn.execute(_GRANTS).all(),
    }


def test_previous_head_to_new_head_keeps_roles_and_mappings_and_adds_index_and_version() -> None:
    with mc.temporary_database(prefix="crm_mig0025") as url:
        engine = create_engine(url, poolclass=NullPool)
        try:
            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "0024")
            with engine.begin() as conn:
                company_id = _seed(conn)
            with engine.connect() as conn:
                before = _snapshot(conn)
            assert len(before["role"]) == 3 and len(before["ref"]) == 2

            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "head")

            with engine.connect() as conn:
                after = _snapshot(conn)
                versions = conn.execute(text("SELECT version FROM external_ref")).scalars().all()
                column = conn.execute(
                    text(
                        "SELECT is_nullable, column_default FROM information_schema.columns "
                        "WHERE table_name = 'external_ref' AND column_name = 'version'"
                    )
                ).one()
                index = conn.execute(
                    text(
                        "SELECT indexdef FROM pg_indexes "
                        "WHERE tablename = 'role' AND indexname = 'uq_role_company_id_lower_name'"
                    )
                ).scalar_one()
                with pytest.raises(Exception, match="uq_role_company_id_lower_name"):
                    with conn.begin_nested():
                        _role(conn, company_id, new_id(), "CUSTOM_3", "SALES TEAM")
        finally:
            engine.dispose()
    assert after == before  # 역할·권한 행·매핑 행·테이블 권한 그대로
    assert versions == [1, 1]  # 기존 매핑 행은 1
    assert column == ("NO", "1")
    assert "UNIQUE INDEX" in index and "lower((name)::text)" in index


def test_case_only_duplicate_role_names_stop_the_migration_without_renaming() -> None:
    with mc.temporary_database(prefix="crm_mig0025d") as url:
        engine = create_engine(url, poolclass=NullPool)
        try:
            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "0024")
            with engine.begin() as conn:
                company_id, user_id = _company(conn, 2)
                first = _role(conn, company_id, user_id, "CUSTOM_1", "Sales")
                second = _role(conn, company_id, user_id, "CUSTOM_2", "sales", is_active=False)
                _role(conn, company_id, user_id, "CUSTOM_3", "Support")

            with pytest.raises(Exception) as caught:
                with engine.begin() as conn:
                    command.upgrade(mc.alembic_config(conn), "head")

            with engine.connect() as conn:
                head = conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
                names = set(conn.execute(text("SELECT name FROM role")).scalars())
                index = conn.execute(
                    text("SELECT count(*) FROM pg_indexes WHERE indexname = :n"),
                    {"n": "uq_role_company_id_lower_name"},
                ).scalar_one()
        finally:
            engine.dispose()
    message = str(caught.value)
    assert type(caught.value).__name__ == "DuplicateRoleNames", message
    assert str(company_id) in message
    assert f'{first} "Sales"' in message and f'{second} "sales"' in message
    assert "Support" not in message
    assert head == "0024" and index == 0  # 아무것도 적용되지 않았다
    assert names == {"Sales", "sales", "Support"}  # 이름은 바꾸지 않았다
