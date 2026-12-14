"""AUTH_TEST_MODE through POST /auth/google (#91, G34), against PostgreSQL.

A ``test:<email>:<name>`` token skips only Google's signature check: the domain rule, the ASCII
rule (B2), find-or-create and the cookies are the normal sign-in path. With the flag off a test
token is just a bad Google token.
"""

from collections.abc import AsyncIterator

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.auth.google import InvalidGoogleTokenError
from app.auth.session import SESSION_COOKIE
from app.auth.test_mode import TestModeVerifier
from app.main import create_app
from app.models.user import User
from tests.conftest import TEST_BASE_URL, make_test_config, parse_set_cookies
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier

pytestmark = pytest.mark.db

ORIGIN = "http://localhost:5173"


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


def _app(db_session: AsyncSession, *, test_mode: bool) -> FastAPI:
    app = create_app(make_test_config(AUTH_TEST_MODE=test_mode))

    async def _session() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_session] = _session
    # Never reach Google from a test: a real-looking token is refused by a fake.
    rejecting = FakeGoogleVerifier(InvalidGoogleTokenError("not a Google token"))
    if isinstance(app.state.google_verifier, TestModeVerifier):
        app.state.google_verifier = TestModeVerifier(rejecting)
    else:
        app.state.google_verifier = rejecting
    return app


async def _sign_in(app: FastAPI, token: str) -> httpx.Response:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url=TEST_BASE_URL,
        headers={"Origin": ORIGIN},
    ) as client:
        return await client.post(GOOGLE_PATH, json={"id_token": token})


async def _users(db_session: AsyncSession) -> int:
    return (await db_session.execute(select(func.count()).select_from(User))).scalar_one()


async def test_a_test_token_signs_in_and_sets_the_session_cookie(db_session: AsyncSession) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), "test:Neel.Desai@ahduni.edu.in:Neel D")

    assert resp.status_code == 200, resp.text
    assert resp.json()["email"] == "neel.desai@ahduni.edu.in"
    assert resp.json()["full_name"] == "Neel D"
    assert SESSION_COOKIE in parse_set_cookies(resp.headers.get_list("set-cookie"))


@pytest.mark.parametrize(
    "token",
    [
        pytest.param("test:intruder@gmail.com:Intruder", id="other-domain"),
        pytest.param("test:x@ahduni.edu.in@gmail.com:X", id="two-at-signs"),
        pytest.param("test:x@sub.ahduni.edu.in:X", id="subdomain"),
        pytest.param("test:\u212aavya@ahduni.edu.in:Kelvin", id="kelvin-sign-B2"),
    ],
)
async def test_a_test_token_still_obeys_the_domain_and_ascii_rules(
    db_session: AsyncSession, token: str
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), token)

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "DOMAIN_RESTRICTED"
    assert "set-cookie" not in resp.headers
    assert await _users(db_session) == 0


@pytest.mark.parametrize("token", ["test:", "test:nobody:Name", "test::", "test:@:x"])
async def test_a_malformed_test_token_is_an_invalid_token_not_a_500(
    db_session: AsyncSession, token: str
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), token)

    assert resp.status_code in (401, 403), resp.text
    assert "set-cookie" not in resp.headers
    assert await _users(db_session) == 0


async def test_with_the_flag_off_a_test_token_is_refused(db_session: AsyncSession) -> None:
    resp = await _sign_in(_app(db_session, test_mode=False), "test:neel.desai@ahduni.edu.in:Neel")

    assert resp.status_code == 401
    assert "set-cookie" not in resp.headers
    assert await _users(db_session) == 0
