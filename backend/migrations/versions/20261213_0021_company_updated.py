"""`company`에 `updated_at`·`updated_by` (정리): 기업 설정 변경의 마지막 변경 시각·행위자.

- 다른 기업 테이블의 `updated_at`·`updated_by`(§1.1 공통 컬럼)와 같은 뜻이다. 값은 기업 설정 변경(PATCH `/admin/company`의
  `update_company_settings`)이 채운다. 응답에는 아직 내보내지 않는다(계약 변경 없음).
- **NULL 허용**(설계 판단): 이미 있는 기업 행에는 채울 값이 없고(`company`에는 `created_at`도 없다), 마이그레이션 시점에
  시스템 사용자가 있다는 보장이 없다. NULL = 생성·시드 이후 바뀐 적 없음. 변경이 생기면 두 컬럼이 함께 채워진다.
- `updated_by` → `app_user(id)` FK. 이미 있는 RLS 테이블에 거는 FK라 `SET ROLE` 없이 부트스트랩 관리자로 실행한다(rules §11).
- 기존 RLS 테이블 `company`의 컬럼 추가뿐이다: 새 테이블·정책 변경 없음(정책 식은 `id`만 쓴다). `crm_owner`로 실행(rules §11).

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-13
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from chz_crm.shared.migration_ops import add_foreign_keys_as_bootstrap, run_as_owner

revision: str = "0021"
down_revision: str | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    run_as_owner()
    op.add_column("company", sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column("company", sa.Column("updated_by", sa.Uuid(), nullable=True))
    # 이미 있는 RLS 테이블에 거는 FK: `SET ROLE` 없이 부트스트랩 관리자로(모든 기업 행 검증, rules §11) - DDL 맨 끝
    add_foreign_keys_as_bootstrap(
        [("fk_company_updated_by_app_user", "company", "updated_by", "app_user")]
    )


def downgrade() -> None:
    raise NotImplementedError("forward-only")
