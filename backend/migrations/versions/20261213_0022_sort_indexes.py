"""목록 정렬 인덱스 3개 (성능 점검 P4, docs/qa/reports/perf-p4.md §4.2·§4.3).

- `contact (company_id, name, id)`: 담당자 목록 기본 정렬 `ORDER BY name, id`.
- `opportunity (company_id, expected_close_date, id)`: 영업기회 목록 기본 정렬 `ORDER BY expected_close_date, id`
  (NULL은 기본 NULLS LAST - 쿼리의 ASC와 같다).
- `account (company_id, name, id)`: 고객 목록 기본 정렬 `ORDER BY name, id`.
- 실제 쿼리는 `shared/listing.py`가 컬럼 그대로 `ASC/DESC`로 정렬한다(lower()·collation 식 없음) → 인덱스도 컬럼 그대로.
  내림차순은 같은 인덱스의 역방향 스캔을 쓴다.
- 같은 선두 컬럼의 기존 인덱스(`ix_*_company_id_*`)는 정렬 키가 달라 대체되지 않는다(중복 아님).
- 인덱스만 추가한다: 새 테이블·정책·컬럼 변경 없음. 운영 데이터가 없는 MVP라 일반 CREATE INDEX.

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-13
"""

from collections.abc import Sequence

from alembic import op

from chz_crm.shared.migration_ops import run_as_owner

revision: str = "0022"
down_revision: str | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    run_as_owner()
    op.create_index("ix_contact_company_id_name_id", "contact", ["company_id", "name", "id"])
    op.create_index(
        "ix_opportunity_company_id_expected_close_date_id",
        "opportunity",
        ["company_id", "expected_close_date", "id"],
    )
    op.create_index("ix_account_company_id_name_id", "account", ["company_id", "name", "id"])


def downgrade() -> None:
    raise NotImplementedError("forward-only")
