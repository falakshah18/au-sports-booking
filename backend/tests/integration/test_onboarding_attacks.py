"""Adversarial inputs for ``POST /api/v1/me/onboarding``: form fields, files and states.

Every attack that the endpoint already withstands is pinned here as a regression test; the
happy paths and documented refusals live in ``test_onboarding_upload.py``.
"""

from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import today_ist
from app.models.program import Program
from tests import imaging
from tests.conftest import ClientAs, MakeUser, make_test_config

pytestmark = pytest.mark.db

PATH = "/api/v1/me/onboarding"


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


@pytest.fixture
async def program(db_session: AsyncSession) -> Program:
    program = Program(name="BTech", duration_years=4)
    db_session.add(program)
    await db_session.flush()
    return program


def stored_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


def fields(program: Program, **overrides: str) -> dict[str, str]:
    values = {
        "program_id": str(program.id),
        "admission_year": str(today_ist().year - 1),
        "consent": "true",
    }
    values.update(overrides)
    return values


def photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((64, 48), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((64, 48), "PNG"), "image/png"),
    }


def assert_error(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code
    return body


# --- Integer fields ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    [
        "2147483648",  # one past PostgreSQL INTEGER
        "99999999999999999999",  # past BIGINT
        "9" * 5000,  # past Python's int-from-str digit limit
        "-1",
        "0",
    ],
)
async def test_an_out_of_range_program_id_is_invalid_onboarding_not_a_500(
    make_user: MakeUser, client_as: ClientAs, program: Program, storage: Path, value: str
) -> None:
    client = client_as(await make_user())
    resp = await client.post(PATH, data=fields(program, program_id=value), files=photos())
    body = assert_error(resp, 400, "INVALID_ONBOARDING")
    assert body["message"] == "Choose your programme from the list."
    assert stored_files(storage) == []


@pytest.mark.parametrize("value", ["9" * 5000, "99999999999999999999"])
async def test_an_out_of_range_admission_year_is_invalid_onboarding_not_a_500(
    make_user: MakeUser, client_as: ClientAs, program: Program, storage: Path, value: str
) -> None:
    client = client_as(await make_user())
    resp = await client.post(PATH, data=fields(program, admission_year=value), files=photos())
    body = assert_error(resp, 400, "INVALID_ONBOARDING")
    assert body["message"] == "Choose the year you joined AU."
    assert stored_files(storage) == []
