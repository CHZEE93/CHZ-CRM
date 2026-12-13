"""`company.updated_at`·`updated_by` (마이그레이션 0021): 기업 설정 변경이 채운다. 응답에는 아직 내보내지 않는다."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import text

from tests.admin.conftest import COMPANY, call, new_company_admins
from tests.customer.conftest import Env


def _row(env: Env, company_id: UUID) -> Any:
    with env.owner_engine.begin() as conn:
        conn.execute(text("SELECT set_config('app.company_id', :c, true)"), {"c": str(company_id)})
        return conn.execute(
            text("SELECT name, updated_at, updated_by FROM company WHERE id = :c"),
            {"c": company_id},
        ).one()


def test_company_patch_fills_updated_at_and_updated_by_only_when_changed(env: Env) -> None:
    (admin,) = new_company_admins(env, 1, "updated")
    before = _row(env, admin.company_id)
    assert before.updated_at is None and before.updated_by is None  # 생성·시드 이후 변경 없음

    version = admin.get(COMPANY).json()["version"]
    res = call(admin, "PATCH", COMPANY, {"name": "이름 바뀐 가상기업"}, version=version)
    assert res.status_code == 200, res.text
    assert "updatedAt" not in res.json() and "updatedBy" not in res.json()  # 응답에는 없다
    after = _row(env, admin.company_id)
    assert after.name == "이름 바뀐 가상기업"
    assert after.updated_by == admin.user_id and after.updated_at is not None
    first_at = after.updated_at

    # 같은 값으로 보내면 바뀐 것이 없어 갱신 시각·행위자를 건드리지 않는다
    same = call(
        admin, "PATCH", COMPANY, {"name": "이름 바뀐 가상기업"}, version=res.json()["version"]
    )
    assert same.status_code == 200
    assert _row(env, admin.company_id).updated_at == first_at


def test_other_company_is_not_touched(env: Env) -> None:
    admin_a, admin_b = (
        new_company_admins(env, 1, "upd-a")[0],
        new_company_admins(env, 1, "upd-b")[0],
    )
    version = admin_a.get(COMPANY).json()["version"]
    assert (
        call(admin_a, "PATCH", COMPANY, {"timezone": "Asia/Tokyo"}, version=version).status_code
        == 200
    )
    assert _row(env, admin_a.company_id).updated_by == admin_a.user_id
    assert _row(env, admin_b.company_id).updated_by is None
