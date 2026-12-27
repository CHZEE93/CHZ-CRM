"""마이그레이션 0023(역할 수정 기반, P6 BE-A1): 직전 head(0022) → 새 head에서 기존 데이터가 보존된다.

- 0 → head는 `test_migrations.py`(전체 적용 + 모델·스키마 일치 + 규약·RLS)가 이미 한다.
- 여기서는 **이미 데이터가 있는 DB**(오너 DB가 다음 기동의 migrate로 겪는 경우)를 흉내 낸다: 0022까지 적용 → 두 기업의
  역할·권한 행을 넣고 → head 적용 → 행이 그대로이고 새 컬럼 기본값·제약·권한이 맞다.
"""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

from alembic import command
from sqlalchemy import create_engine, text
from sqlalchemy.engine import Connection
from sqlalchemy.pool import NullPool

from chz_crm.devtools import migrations_check as mc
from chz_crm.shared.model import new_id

NOW = datetime(2026, 12, 25, tzinfo=UTC)
CODES = ("ADMIN", "SALES_MANAGER", "SALES_REP", "INTEGRATION_OPERATOR")


def _seed_old_schema(conn: Connection) -> None:
    """0022 스키마에 가상 기업 2곳(역할 4종 × 권한 행 2개씩)을 넣는다(부트스트랩 관리자 = 슈퍼유저)."""
    user_id = new_id()
    conn.execute(
        text(
            "INSERT INTO app_user (id, email, display_name, status, is_system, must_change_password, "
            "created_at, updated_at) VALUES (:id, 'p6-migration@example.test', '가상 사용자', 'ACTIVE', "
            "true, false, :now, :now)"
        ),
        {"id": user_id, "now": NOW},
    )
    currency = conn.execute(text("SELECT code FROM currency ORDER BY code LIMIT 1")).scalar_one()
    companies: list[UUID] = []
    for n in range(2):
        company_id = new_id()
        companies.append(company_id)
        conn.execute(
            text(
                "INSERT INTO company (id, name, base_currency, timezone, locale, version) "
                "VALUES (:id, :name, :cur, 'Asia/Seoul', 'ko-KR', 1)"
            ),
            {"id": company_id, "name": f"마이그레이션 가상기업 {n}", "cur": currency},
        )
        for code in CODES:
            role_id = new_id()
            conn.execute(
                text(
                    "INSERT INTO role (id, company_id, created_at, updated_at, created_by, updated_by, "
                    "code, name, is_system) VALUES (:id, :c, :now, :now, :u, :u, :code, :name, true)"
                ),
                {
                    "id": role_id,
                    "c": company_id,
                    "now": NOW,
                    "u": user_id,
                    "code": code,
                    "name": f"이름 {code}",
                },
            )
            for permission, scope in (("lead.read", "OWN"), ("lead.update", "COMPANY")):
                conn.execute(
                    text(
                        "INSERT INTO role_permission (id, company_id, created_at, updated_at, created_by, "
                        "updated_by, role_id, permission, scope, access_level) VALUES (:id, :c, :now, "
                        ":now, :u, :u, :r, :p, :s, 'FULL')"
                    ),
                    {
                        "id": new_id(),
                        "c": company_id,
                        "now": NOW,
                        "u": user_id,
                        "r": role_id,
                        "p": permission,
                        "s": scope,
                    },
                )


def test_previous_head_to_new_head_keeps_roles_and_permissions() -> None:
    with mc.temporary_database(prefix="crm_mig0023") as url:
        engine = create_engine(url, poolclass=NullPool)
        try:
            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "0022")
            with engine.begin() as conn:
                _seed_old_schema(conn)
            with engine.connect() as conn:
                before = conn.execute(
                    text("SELECT id, company_id, code, name, is_system FROM role ORDER BY id")
                ).all()
                before_perms = conn.execute(
                    text(
                        "SELECT id, role_id, permission, scope, access_level FROM role_permission ORDER BY id"
                    )
                ).all()
            assert len(before) == 8 and len(before_perms) == 16

            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "head")

            with engine.connect() as conn:
                after = conn.execute(
                    text("SELECT id, company_id, code, name, is_system FROM role ORDER BY id")
                ).all()
                flags = conn.execute(text("SELECT DISTINCT version, is_active FROM role")).all()
                after_perms = conn.execute(
                    text(
                        "SELECT id, role_id, permission, scope, access_level FROM role_permission ORDER BY id"
                    )
                ).all()
                grants = {
                    (role, table, priv)
                    for role, table, priv in conn.execute(
                        text(
                            "SELECT grantee, table_name, privilege_type FROM information_schema.role_table_grants "
                            "WHERE table_name IN ('role', 'role_permission') "
                            "AND grantee IN ('crm_app', 'crm_worker')"
                        )
                    )
                }
        finally:
            engine.dispose()
    assert after == before and after_perms == before_perms  # 기존 행 그대로
    assert flags == [(1, True)]  # 기존 역할은 모두 version 1·활성
    assert ("crm_app", "role", "INSERT") in grants and ("crm_app", "role", "UPDATE") in grants
    for priv in ("INSERT", "UPDATE", "DELETE"):
        assert ("crm_app", "role_permission", priv) in grants
    assert ("crm_app", "role", "DELETE") not in grants
    writes = {"INSERT", "UPDATE", "DELETE", "TRUNCATE"}
    assert not {g for g in grants if g[0] == "crm_worker" and g[2] in writes}  # Worker 쓰기 없음
