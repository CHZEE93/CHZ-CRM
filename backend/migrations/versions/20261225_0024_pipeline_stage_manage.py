"""파이프라인 단계 관리의 데이터 기반 (P6 BE-B1, docs/project/tasks/P6-roles-stages.md B-9·B-7).

- `pipeline.version int NOT NULL DEFAULT 1`: 단계 설정 전체의 `If-Match`(ADR-009). 기존 행은 1.
  `pipeline_stage`에는 버전을 두지 않는다.
- `ck_pipeline_stage_stage_key` 교체: 기본 키 5개 **또는** `CUSTOM_` + 양의 정수(관리자가 추가한 진행 단계).
  유일 제약과 키·범주 일치 CHECK는 그대로다.
- CHECK 추가 `ck_pipeline_stage_closed_stage_fixed`: 성공·실패 단계는 항상 활성이고 견적 발송은 꺼짐(시드 값과 같다).
- DB 권한 좁히기(B-9 4, §0.2-10): 0002 기본 권한으로 두 런타임 역할이 쓸 수 있던 것을
  `pipeline` = `crm_app` SELECT·UPDATE, `pipeline_stage` = `crm_app` SELECT·INSERT·UPDATE, `crm_worker` = SELECT만으로.
  `FOR SHARE`에 UPDATE 권한이 필요하므로 `crm_app`의 `pipeline` UPDATE는 남긴다. RLS 정책은 그대로다.
- 시드 표시명 1회 갱신(B-9 5): 시드가 더 이상 표시명을 고치지 않으므로, 첫 판 시드 표시명이 남은 단계
  (`QUALIFICATION`=`검증`, `WON`=`수주`, `LOST`=`실주`)만 여기서 한 번 문서 용어(`자격 확인`·`성공`·`실패`)로 바꾼다.
  여러 기업 행을 고치므로 rules §11대로 `SET ROLE` 없이 부트스트랩 관리자로 실행한다(DDL은 `crm_owner`).

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-25
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from chz_crm.shared.db_roles import APP_ROLE, WORKER_ROLE
from chz_crm.shared.migration_ops import run_as_owner

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

#: 첫 판 시드 표시명 → 문서 용어 (이 마이그레이션에 고정. 이후 시드 코드 변경과 무관)
_FIRST_EDITION_LABELS: tuple[tuple[str, str, str], ...] = (
    ("QUALIFICATION", "검증", "자격 확인"),
    ("WON", "수주", "성공"),
    ("LOST", "실주", "실패"),
)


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
            "0024는 부트스트랩 관리자(슈퍼유저)로 실행한다: 여러 기업의 pipeline_stage 행을 고친다(rules §11)"
        )


def upgrade() -> None:
    run_as_owner()
    op.add_column(
        "pipeline", sa.Column("version", sa.Integer(), nullable=False, server_default="1")
    )
    op.drop_constraint("ck_pipeline_stage_stage_key", "pipeline_stage", type_="check")
    op.create_check_constraint(
        "ck_pipeline_stage_stage_key",
        "pipeline_stage",
        "stage_key IN ('QUALIFICATION', 'PROPOSAL', 'NEGOTIATION', 'WON', 'LOST') "
        "OR stage_key ~ '^CUSTOM_[1-9][0-9]*$'",
    )
    op.create_check_constraint(
        "ck_pipeline_stage_closed_stage_fixed",
        "pipeline_stage",
        "category = 'OPEN' OR (is_active AND NOT allows_quote_send)",
    )
    op.execute(f"REVOKE INSERT, DELETE, TRUNCATE ON pipeline FROM {APP_ROLE}")
    op.execute(f"REVOKE DELETE, TRUNCATE ON pipeline_stage FROM {APP_ROLE}")
    op.execute(
        f"REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON pipeline, pipeline_stage FROM {WORKER_ROLE}"
    )

    # 표시명 1회 갱신: SET ROLE 없이 부트스트랩 관리자(여러 기업 행, rules §11)
    op.execute("RESET ROLE")
    _require_rls_bypass()
    bind = op.get_bind()
    for stage_key, old, new in _FIRST_EDITION_LABELS:
        bind.execute(
            sa.text(
                "UPDATE pipeline_stage SET label = :new WHERE stage_key = :key AND label = :old"
            ),
            {"key": stage_key, "old": old, "new": new},
        )
    run_as_owner()


def downgrade() -> None:
    raise NotImplementedError("forward-only (rules §11)")
