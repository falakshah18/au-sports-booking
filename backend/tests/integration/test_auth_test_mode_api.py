"""AUTH_TEST_MODE through ``POST /auth/google`` (#83), against PostgreSQL.

A ``test:<email>:<Full Name>`` token skips only Google's signature check: the domain rule, the
ASCII rule, find-or-create, ``SUPER_ADMIN_EMAILS`` and the cookies are the normal sign-in path.
With the flag off a test token is just a bad Google token. Google itself is never reached: the
real verifier behind the test one is a fake that refuses every token.
"""

import logging
from collections.abc import AsyncIterator

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.google import InvalidGoogleTokenError
from app.auth.session import CSRF_COOKIE, SESSION_COOKIE
from app.auth.test_mode import TestModeVerifier
from app.db.session import get_session
from app.main import create_app
from app.models.audit_log import AuditLog
from app.models.enums import AuditAction, Role, VerificationStatus
from app.models.user import User
from tests.conftest import TEST_BASE_URL, MakeUser, make_test_config, parse_set_cookies
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

ORIGIN = "http://localhost:5173"
BOSS = "boss.example@ahduni.edu.in"


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


def _app(
    db_session: AsyncSession, *, test_mode: bool, real: FakeGoogleVerifier | None = None
) -> FastAPI:
    app = create_app(
        make_test_config(AUTH_TEST_MODE=test_mode, SUPER_ADMIN_EMAILS=f"{BOSS.upper()}")
    )

    async def _session() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_session] = _session
    fallback = real or FakeGoogleVerifier(InvalidGoogleTokenError("not a Google token"))
    if isinstance(app.state.google_verifier, TestModeVerifier):
        app.state.google_verifier = TestModeVerifier(fallback)
    else:
        app.state.google_verifier = fallback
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


async def test_a_test_token_creates_a_student_and_sets_both_cookies(
    db_session: AsyncSession,
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), "test:Neel.Desai@ahduni.edu.in:Neel D")

    assert resp.status_code == 200, resp.text
    assert resp.json()["email"] == "neel.desai@ahduni.edu.in"
    assert resp.json()["full_name"] == "Neel D"
    assert resp.json()["role"] == "student"
    assert resp.headers["cache-control"] == "no-store"
    cookies = parse_set_cookies(resp.headers.get_list("set-cookie"))
    assert SESSION_COOKIE in cookies and CSRF_COOKIE in cookies
    user = (await db_session.execute(select(User))).scalar_one()
    assert user.verification_status == VerificationStatus.PENDING


async def test_a_seeded_staff_user_keeps_their_role_and_name(
    db_session: AsyncSession, make_user: MakeUser
) -> None:
    await make_user(
        email="rohan.reception@ahduni.edu.in", full_name="Rohan R", role=Role.RECEPTION_ADMIN
    )

    resp = await _sign_in(
        _app(db_session, test_mode=True), "test:Rohan.Reception@AHDUNI.edu.in:Someone Else"
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["role"] == "reception_admin"
    assert resp.json()["full_name"] == "Rohan R"
    assert await _users(db_session) == 1


async def test_super_admin_emails_bootstrap_runs_as_for_google(db_session: AsyncSession) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), f"test:{BOSS}:Boss Example")

    assert resp.status_code == 200, resp.text
    assert resp.json()["role"] == "super_admin"
    audit = (await db_session.execute(select(AuditLog))).scalar_one()
    assert audit.action_type == AuditAction.STAFF_BOOTSTRAPPED


@pytest.mark.parametrize(
    ("token", "stored"),
    [
        pytest.param("test:a.b@ahduni.edu.in:", "a.b", id="empty-name-uses-local-part"),
        pytest.param("test:a.b@ahduni.edu.in:" + "Ā" * 500, "Ā" * 200, id="long-name-cut-to-200"),
        pytest.param("test:a.b@ahduni.edu.in:Asha:Bose", "Asha:Bose", id="colon-in-name"),
        pytest.param("test:a.b@ahduni.edu.in:A\x00B 😀", "AB 😀", id="nul-dropped"),
    ],
)
async def test_odd_names_are_stored_safely(
    db_session: AsyncSession, token: str, stored: str
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), token)

    assert resp.status_code == 200, resp.text
    assert resp.json()["full_name"] == stored


@pytest.mark.parametrize(
    "token",
    [
        pytest.param("test:intruder@gmail.com:Intruder", id="other-domain"),
        pytest.param("test:x@ahduni.edu.in@gmail.com:X", id="two-at-signs-au-first"),
        pytest.param("test:x@gmail.com@ahduni.edu.in:X", id="two-at-signs-au-last"),
        pytest.param("test:x@sub.ahduni.edu.in:X", id="subdomain"),
        pytest.param("test:x@ahduni.edu.in.evil.com:X", id="suffix"),
        pytest.param("test:\N{KELVIN SIGN}avya@ahduni.edu.in:Kelvin", id="kelvin-sign"),
        pytest.param("test:a b@ahduni.edu.in:X", id="space-inside"),
        pytest.param("test:a\x00b@ahduni.edu.in:X", id="nul-in-email"),
        pytest.param("test:@ahduni.edu.in:X", id="empty-local-part"),
        pytest.param("test:@:x", id="only-at"),
    ],
)
async def test_a_test_token_still_obeys_the_domain_and_ascii_rules(
    db_session: AsyncSession, token: str
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), token)

    assert resp.status_code == 403, resp.text
    assert resp.json()["error_code"] == "DOMAIN_RESTRICTED"
    assert "set-cookie" not in resp.headers
    assert await _users(db_session) == 0


@pytest.mark.parametrize("token", ["test:", "test::", "test:nobody:Name", "test:   :x"])
async def test_a_malformed_test_token_is_a_401_not_a_500(
    db_session: AsyncSession, token: str
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), token)

    assert resp.status_code == 401, resp.text
    assert resp.json()["error_code"] == "UNAUTHENTICATED"
    assert "set-cookie" not in resp.headers
    assert await _users(db_session) == 0


async def test_an_oversized_test_token_is_refused_by_the_body_limit(
    db_session: AsyncSession,
) -> None:
    resp = await _sign_in(_app(db_session, test_mode=True), "test:a@ahduni.edu.in:" + "x" * 20_000)

    assert resp.status_code == 422
    assert await _users(db_session) == 0


async def test_real_google_tokens_still_work_with_the_flag_on(db_session: AsyncSession) -> None:
    real = FakeGoogleVerifier(au_identity(email="real.person@ahduni.edu.in", name="Real P"))

    resp = await _sign_in(_app(db_session, test_mode=True, real=real), "eyJ.header.sig")

    assert resp.status_code == 200, resp.text
    assert resp.json()["email"] == "real.person@ahduni.edu.in"
    assert real.tokens == ["eyJ.header.sig"]


async def test_with_the_flag_off_a_test_token_goes_to_google_and_is_refused(
    db_session: AsyncSession,
) -> None:
    real = FakeGoogleVerifier(InvalidGoogleTokenError("not a Google token"))
    token = "test:neel.desai@ahduni.edu.in:Neel"  # noqa: S105 (a test sign-in token)

    resp = await _sign_in(_app(db_session, test_mode=False, real=real), token)

    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"
    assert "set-cookie" not in resp.headers
    assert real.tokens == [token]
    assert await _users(db_session) == 0


async def test_the_token_email_and_name_are_never_logged(
    db_session: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    app = _app(db_session, test_mode=True)
    with caplog.at_level(logging.DEBUG):
        await _sign_in(app, "test:secret.person@ahduni.edu.in:Secret Name")
        await _sign_in(app, "test:secret.outsider@gmail.com:Secret Name")
        await _sign_in(app, "test:secretnobody:Secret Name")

    logged = caplog.text + " ".join(repr(record.__dict__) for record in caplog.records)
    for needle in ("secret.person", "secret.outsider", "secretnobody", "Secret Name"):
        assert needle not in logged
