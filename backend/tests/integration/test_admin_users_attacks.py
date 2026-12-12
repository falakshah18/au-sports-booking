"""Adversarial inputs for the ID checks API: ``GET /admin/users`` and ``GET /admin/users/{id}``.

The documented behaviour is in ``test_admin_users.py``; this file pins what happens to hostile or
odd query strings (LIKE wildcards, backslashes, NUL bytes, SQL, huge or repeated parameters).
"""

import uuid
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import VerificationStatus
from app.models.user import User
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

LIST_URL = "/api/v1/admin/users"
S = VerificationStatus


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
def tag() -> str:
    return f"zq{uuid.uuid4().hex[:10]}"


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session)


async def _get(client_as: ClientAs, viewer: User, **params: Any) -> dict[str, Any]:
    resp = await client_as(viewer).get(LIST_URL, params=params)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


def _assert_validation_error(resp: Any) -> None:
    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


# --- Search -------------------------------------------------------------------------------------


@pytest.mark.parametrize("q", ["a\x00", "\x00\x00", "ab\x00cd"])
async def test_a_nul_byte_in_the_search_is_a_validation_error_not_a_500(
    client_as: ClientAs, admin: User, q: str
) -> None:
    resp = await client_as(admin).get(LIST_URL, params={"q": q, "status": "ALL"})
    _assert_validation_error(resp)
