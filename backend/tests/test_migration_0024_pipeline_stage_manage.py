"""마이그레이션 0024(파이프라인 단계 관리, P6 BE-B1): 직전 head(0023) → 새 head에서 기존 데이터가 보존된다.

- 0 → head는 `test_migrations.py`(전체 적용 + 모델·스키마 일치 + 규약·RLS)가 이미 한다.
- 여기서는 **이미 데이터가 있는 DB**를 흉내 낸다: 0023까지 적용 → 두 기업의 파이프라인·단계(첫 판 이름 그대로인 기업,
  관리자가 이름을 고친 기업)를 넣고 → head 적용 → 행이 그대로이고, 첫 판 이름만 한 번 바뀌고(B-9 5), 새 컬럼 기본값·
  CHECK·좁힌 권한이 맞다.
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
#: (키, 범주, 발송, 순서)
KEYS = (
    ("QUALIFICATION", "OPEN", False, 10),
    ("PROPOSAL", "OPEN", True, 20),
    ("NEGOTIATION", "OPEN", True, 30),
    ("WON", "WON", False, 40),
    ("LOST", "LOST", False, 50),
)
#: 기업별 0023 시점 표시명. 0 = 첫 판 그대로, 1 = 관리자가 일부 고침(QUALIFICATION·LOST)
LABELS = (
    {
        "QUALIFICATION": "검증",
        "PROPOSAL": "제안",
        "NEGOTIATION": "협상",
        "WON": "수주",
        "LOST": "실주",
    },
    {
        "QUALIFICATION": "초기 접촉",
        "PROPOSAL": "제안",
        "NEGOTIATION": "협상",
        "WON": "수주",
        "LOST": "놓침",
    },
)
EXPECTED = (
    {
        "QUALIFICATION": "자격 확인",
        "PROPOSAL": "제안",
        "NEGOTIATION": "협상",
        "WON": "성공",
        "LOST": "실패",
    },
    {
        "QUALIFICATION": "초기 접촉",
        "PROPOSAL": "제안",
        "NEGOTIATION": "협상",
        "WON": "성공",
        "LOST": "놓침",
    },
)
_STAGE_COLUMNS = (
    "id, company_id, pipeline_id, stage_key, sort_order, category, allows_quote_send, is_active, "
    "created_at, created_by"
)


def _seed_old_schema(conn: Connection) -> list[UUID]:
    """0023 스키마에 가상 기업 2곳의 기본 파이프라인·단계 5개를 넣는다(부트스트랩 관리자 = 슈퍼유저)."""
    user_id = new_id()
    conn.execute(
        text(
            "INSERT INTO app_user (id, email, display_name, status, is_system, must_change_password, "
            "created_at, updated_at) VALUES (:id, 'p6-stage-migration@example.test', '가상 사용자', "
            "'ACTIVE', true, false, :now, :now)"
        ),
        {"id": user_id, "now": NOW},
    )
    currency = conn.execute(text("SELECT code FROM currency ORDER BY code LIMIT 1")).scalar_one()
    companies: list[UUID] = []
    for n, labels in enumerate(LABELS):
        company_id, pipeline_id = new_id(), new_id()
        companies.append(company_id)
        args = {"c": company_id, "p": pipeline_id, "now": NOW, "u": user_id}
        conn.execute(
            text(
                "INSERT INTO company (id, name, base_currency, timezone, locale, version) "
                "VALUES (:id, :name, :cur, 'Asia/Seoul', 'ko-KR', 1)"
            ),
            {"id": company_id, "name": f"단계 마이그레이션 가상기업 {n}", "cur": currency},
        )
        conn.execute(
            text(
                "INSERT INTO pipeline (id, company_id, created_at, updated_at, created_by, updated_by, "
                "name, is_default, is_active) VALUES (:p, :c, :now, :now, :u, :u, '기본 파이프라인', "
                "true, true)"
            ),
            args,
        )
        for stage_key, category, send, order in KEYS:
            conn.execute(
                text(
                    "INSERT INTO pipeline_stage (id, company_id, created_at, updated_at, created_by, "
                    "updated_by, pipeline_id, stage_key, label, sort_order, category, allows_quote_send, "
                    "is_active) VALUES (:id, :c, :now, :now, :u, :u, :p, :k, :l, :o, :cat, :send, true)"
                ),
                {
                    **args,
                    "id": new_id(),
                    "k": stage_key,
                    "l": labels[stage_key],
                    "o": order,
                    "cat": category,
                    "send": send,
                },
            )
    return companies


def _labels(conn: Connection, company_id: UUID) -> dict[str, str]:
    rows = conn.execute(
        text("SELECT stage_key, label FROM pipeline_stage WHERE company_id = :c"), {"c": company_id}
    ).all()
    return {k: v for k, v in rows}


def test_previous_head_to_new_head_keeps_stages_and_renames_first_edition_labels_once() -> None:
    with mc.temporary_database(prefix="crm_mig0024") as url:
        engine = create_engine(url, poolclass=NullPool)
        try:
            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "0023")
            with engine.begin() as conn:
                companies = _seed_old_schema(conn)
            with engine.connect() as conn:
                before = conn.execute(
                    text(f"SELECT {_STAGE_COLUMNS} FROM pipeline_stage ORDER BY id")
                ).all()
                before_pipes = conn.execute(
                    text(
                        "SELECT id, company_id, name, is_default, is_active FROM pipeline ORDER BY id"
                    )
                ).all()
            assert len(before) == 10 and len(before_pipes) == 2

            with engine.begin() as conn:
                command.upgrade(mc.alembic_config(conn), "head")

            with engine.connect() as conn:
                after = conn.execute(
                    text(f"SELECT {_STAGE_COLUMNS} FROM pipeline_stage ORDER BY id")
                ).all()
                after_pipes = conn.execute(
                    text(
                        "SELECT id, company_id, name, is_default, is_active FROM pipeline ORDER BY id"
                    )
                ).all()
                versions = conn.execute(text("SELECT DISTINCT version FROM pipeline")).all()
                labels = [_labels(conn, c) for c in companies]
                checks = set(
                    conn.execute(
                        text(
                            "SELECT conname FROM pg_constraint "
                            "WHERE conrelid = 'pipeline_stage'::regclass AND contype = 'c'"
                        )
                    ).scalars()
                )
                grants = {
                    (role, table, priv)
                    for role, table, priv in conn.execute(
                        text(
                            "SELECT grantee, table_name, privilege_type "
                            "FROM information_schema.role_table_grants "
                            "WHERE table_name IN ('pipeline', 'pipeline_stage') "
                            "AND grantee IN ('crm_app', 'crm_worker') "
                            "AND privilege_type IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE')"
                        )
                    )
                }
        finally:
            engine.dispose()
    assert after == before and after_pipes == before_pipes  # 기존 행 그대로(표시명 밖)
    assert versions == [(1,)]
    assert labels == list(EXPECTED)  # 첫 판 이름만 바뀌고 관리자가 고친 이름은 그대로
    # 마이그레이션의 op 이름은 명명 규칙을 한 번 더 거쳐 접두사가 겹친다(기존 CHECK도 같다) → 끝 이름으로 본다
    names = {c.rsplit("ck_pipeline_stage_", 1)[-1] for c in checks}
    assert {"stage_key", "closed_stage_fixed"} <= names, sorted(checks)
    app = {(t, p) for r, t, p in grants if r == "crm_app"}
    assert app == {
        ("pipeline", "SELECT"),
        ("pipeline", "UPDATE"),
        ("pipeline_stage", "SELECT"),
        ("pipeline_stage", "INSERT"),
        ("pipeline_stage", "UPDATE"),
    }
    worker = {(t, p) for r, t, p in grants if r == "crm_worker"}
    assert worker == {("pipeline", "SELECT"), ("pipeline_stage", "SELECT")}
