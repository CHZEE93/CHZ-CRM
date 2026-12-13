"""운영(CRM_ENV=prod)에서 Mock ERP 어댑터로는 시작하지 않는다 (integration-contract §6).

조립 지점(`composition.assemble`)에서 한 번 검사하므로 api·Worker가 같이 막힌다. 실제 진입점은 별도 프로세스로 확인한다
(DB 접속 전에 실패하므로 DB는 필요 없다).
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

from chz_crm.composition import ErpAdapterNotAllowedError, assemble
from chz_crm.shared.config import Settings

BACKEND = Path(__file__).resolve().parents[1]

DB_ENV = {
    "CRM_DB_HOST": "db.example.invalid",
    "CRM_DB_NAME": "crm",
    "CRM_DB_USER": "crm_app",
    "CRM_DB_PASSWORD": "placeholder-not-a-secret",
}


def _settings(**overrides: object) -> Settings:
    return Settings(  # type: ignore[call-arg]
        db_host="db.example.invalid",
        db_name="crm",
        db_user="crm_app",
        db_password="placeholder-not-a-secret",  # type: ignore[arg-type]
        **overrides,  # type: ignore[arg-type]
    )


@pytest.fixture
def clean_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    for key in list(os.environ):
        if key.startswith("CRM_") and not key.startswith("CRM_TEST_"):
            monkeypatch.delenv(key)
    return monkeypatch


def test_prod_with_explicit_mock_fails_assemble(clean_env: pytest.MonkeyPatch) -> None:
    with pytest.raises(ErpAdapterNotAllowedError) as err:
        assemble(_settings(env="prod", erp_adapter="mock"))
    assert "CRM_ERP_ADAPTER" in str(err.value)
    assert "placeholder-not-a-secret" not in str(err.value)


def test_prod_with_default_adapter_fails_assemble(clean_env: pytest.MonkeyPatch) -> None:
    settings = _settings(env="prod")  # CRM_ERP_ADAPTER 미지정 = 기본값 mock
    assert settings.erp_adapter == "mock"
    with pytest.raises(ErpAdapterNotAllowedError):
        assemble(settings)


@pytest.mark.parametrize("env", ["dev", "test"])
def test_non_prod_with_mock_assembles(clean_env: pytest.MonkeyPatch, env: str) -> None:
    assemble(_settings(env=env, erp_adapter="mock"))


@pytest.mark.parametrize(
    "args",
    [
        ["-m", "chz_crm.worker"],
        ["-m", "uvicorn", "chz_crm.main:create_app", "--factory", "--port", "0"],
    ],
    ids=["worker", "api"],
)
@pytest.mark.parametrize("explicit", [True, False], ids=["explicit-mock", "default-mock"])
def test_entrypoints_refuse_to_start_in_prod_with_mock(args: list[str], explicit: bool) -> None:
    env = {k: v for k, v in os.environ.items() if not k.startswith("CRM_")}
    env.update(DB_ENV)
    env["CRM_ENV"] = "prod"
    if explicit:
        env["CRM_ERP_ADAPTER"] = "mock"
    done = subprocess.run(
        [sys.executable, *args],
        cwd=BACKEND,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    output = done.stdout + done.stderr
    assert done.returncode != 0
    assert "ErpAdapterNotAllowedError" in output and "CRM_ERP_ADAPTER" in output
    assert DB_ENV["CRM_DB_PASSWORD"] not in output
