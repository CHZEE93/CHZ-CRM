"""첫 로그인 비밀번호 변경 강제 (오너 결정 ②): `app_user.must_change_password`.

- 관리자가 사용자를 만들거나 비밀번호를 재설정(CLI)하면 켜지고, 본인이 비밀번호를 바꾸면 꺼진다.
- 기존 사용자는 모두 false(`NOT NULL DEFAULT false`는 PG11+에서 테이블을 다시 쓰지 않는다). 개발 시드·admin 시드도 false.
- RLS 제외 테이블(`app_user`)의 컬럼 추가뿐이다: 새 테이블·FK·정책 변경 없음. `crm_owner`로 실행한다(rules §11).

Revision ID: 0020
Revises: 0019
Create Date: 2026-12-13
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from chz_crm.shared.migration_ops import run_as_owner

revision: str = "0020"
down_revision: str | None = "0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    run_as_owner()
    op.add_column(
        "app_user",
        sa.Column("must_change_password", sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    raise NotImplementedError("forward-only")
