"""역할 권한 수정의 데이터 기반 (P6 BE-A1, docs/project/tasks/P6-roles-stages.md A-13·A-10).

- `role.version int NOT NULL DEFAULT 1`: 역할 수정의 `If-Match`(ADR-009). 기존 행은 1.
- `role.is_active boolean NOT NULL DEFAULT true`: 새 역할을 끄는 상태. CHECK `NOT is_system OR is_active` —
  시스템 역할은 항상 활성. 기존 행은 모두 true(시스템 4종).
- `UNIQUE(company_id, name)`: 역할 이름 중복 방지. 기존 행은 시드 이름 4종이라 충돌하지 않는다
  (지금까지 런타임 역할에 쓰기 권한이 없었다 — 0011).
- 0011이 회수한 쓰기를 `crm_app`에만 되돌린다: `role` INSERT·UPDATE, `role_permission` INSERT·UPDATE·DELETE.
  `role` DELETE와 `crm_worker`의 쓰기는 계속 없다. (F-05 결정 "런타임 역할은 역할 정의에 쓰기 없음"의 변경 —
  오너 2026-12-25 "권한 수정까지".)
- 기존 권한 행의 데이터 변경은 없다. 기존 RLS 테이블의 컬럼·제약·권한만 바꾼다(새 FK·여러 기업 데이터 이동 없음):
  RLS 정책은 그대로이고 `crm_owner`로 전환해 실행한다(rules §11, 0018과 같은 방식).

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from chz_crm.shared.db_roles import APP_ROLE
from chz_crm.shared.migration_ops import run_as_owner

revision: str = "0023"
down_revision: str | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    run_as_owner()
    op.add_column("role", sa.Column("version", sa.Integer(), nullable=False, server_default="1"))
    op.add_column(
        "role", sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true())
    )
    op.create_check_constraint("ck_role_system_role_active", "role", "NOT is_system OR is_active")
    op.create_unique_constraint("uq_role_company_id_name", "role", ["company_id", "name"])
    op.execute(f"GRANT INSERT, UPDATE ON role TO {APP_ROLE}")
    op.execute(f"GRANT INSERT, UPDATE, DELETE ON role_permission TO {APP_ROLE}")


def downgrade() -> None:
    raise NotImplementedError("forward-only")
