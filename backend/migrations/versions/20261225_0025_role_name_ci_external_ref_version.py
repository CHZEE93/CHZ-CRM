"""역할 이름 대소문자 무시 유일 + 외부 매핑 버전 (P6 BE-A3, Architect A2 검수·PM 결정).

- `role`에 유일 인덱스 `uq_role_company_id_lower_name (company_id, lower(name))`: 0023의 `UNIQUE(company_id, name)`은
  대소문자만 다른 이름("Sales"·"sales")의 동시 생성을 막지 못한다. 기존 제약은 그대로 둔다.
  대소문자만 다른 기존 중복이 있으면 **이름을 바꾸지 않고** 어떤 행인지(기업·역할 id·이름) 알리며 멈춘다 — 운영자가
  이름을 정리한 뒤 다시 실행한다. 여러 기업 행을 읽어야 하므로 이 확인은 `SET ROLE` 없이 부트스트랩 관리자로 한다
  (rules §11, 0024와 같은 방식). 인덱스·컬럼 DDL은 `crm_owner`.
- `external_ref.version int NOT NULL DEFAULT 1`: ERP 매핑 정정의 `If-Match`(ADR-009). 지금까지는 수정 시각과 값으로
  계산한 임시 버전을 썼다(P6 1차 설계 이탈). 기존 행은 1. 매핑 없음(행 없음)은 응답에서 0이다(그대로).
- 테이블 권한·RLS 정책은 바꾸지 않는다(컬럼 추가는 기존 테이블 권한을 따른다).

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from chz_crm.shared.migration_ops import run_as_owner

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ROLE_NAME_INDEX = "uq_role_company_id_lower_name"

_DUPLICATES = sa.text(
    "SELECT company_id, string_agg(id::text || ' \"' || name || '\"', ', ' ORDER BY id) AS rows "
    "FROM role GROUP BY company_id, lower(name) HAVING count(*) > 1 ORDER BY company_id"
)


class DuplicateRoleNames(RuntimeError):
    """대소문자만 다른 역할 이름이 이미 있다 — 이름을 정리한 뒤 다시 실행한다."""


def _require_rls_bypass() -> None:
    bypass = (
        op.get_bind()
        .execute(
            sa.text("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user")
        )
        .scalar_one()
    )
    if not bypass:
        raise RuntimeError(
            "0025는 부트스트랩 관리자(슈퍼유저)로 실행한다: 여러 기업의 역할 이름을 확인한다(rules §11)"
        )


def check_duplicate_role_names() -> None:
    rows = op.get_bind().execute(_DUPLICATES).all()
    if rows:
        found = "; ".join(f"company_id={company_id}: {names}" for company_id, names in rows)
        raise DuplicateRoleNames(
            "대소문자만 다른 역할 이름이 있어 0025를 멈춘다(이름은 바꾸지 않았다). "
            f'같은 기업 안에서 이름을 서로 다르게 고친 뒤 다시 실행한다. 대상(역할 id "이름"): {found}'
        )


def upgrade() -> None:
    op.execute("RESET ROLE")
    _require_rls_bypass()
    check_duplicate_role_names()
    run_as_owner()
    op.create_index(ROLE_NAME_INDEX, "role", ["company_id", sa.text("lower(name)")], unique=True)
    op.add_column(
        "external_ref", sa.Column("version", sa.Integer(), nullable=False, server_default="1")
    )


def downgrade() -> None:
    raise NotImplementedError("forward-only (rules §11)")
