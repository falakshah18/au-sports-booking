"""POST /auth/google without a database: claim rules, refusals, request body, logging (#24).

A refused or failed sign-in must not reach PostgreSQL at all, so these apps get a session that
fails the test if it is used. Successful sign-ins are tested against PostgreSQL in
``tests/integration/test_google_sign_in.py``.
"""

import logging
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI

from app.auth.google import (
    GoogleIdentity,
    GoogleUnavailableError,
    InvalidGoogleTokenError,
    get_google_verifier,
)
from app.auth.session import CSRF_COOKIE, SESSION_COOKIE
from app.core.config import AppConfig
from app.db.session import get_session
from app.main import create_app
from app.models.enums import Role
from app.models.user import normalize_email
from app.services.auth import full_name_from_identity, is_au_account, resolve_new_user_role
from tests.conftest import TEST_BASE_URL, make_test_config
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

ALLOWED_ORIGIN = "http://localhost:5173"
TOKEN = "header.payload.signature-of-a-google-id-token"  # noqa: S105 (a fake token)
SIGN_IN_FAILED = {
    "error_code": "UNAUTHENTICATED",
    "message": "Your Google sign-in didn't work. Please try again.",
}
DOMAIN_RESTRICTED = {
    "error_code": "DOMAIN_RESTRICTED",
    "message": "Please sign in with your @ahduni.edu.in account.",
}


# --- The AU account rule -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("email", "hd"),
    [
        ("aarav.p@ahduni.edu.in", "ahduni.edu.in"),
        ("Aarav.P@AhDuni.edu.in", "ahduni.edu.in"),
        ("AARAV@AHDUNI.EDU.IN", "ahduni.edu.in"),
    ],
)
def test_au_accounts_pass(email: str, hd: str) -> None:
    assert is_au_account(email, hd) is True


@pytest.mark.parametrize(
    ("email", "hd"),
    [
        pytest.param("aarav@gmail.com", None, id="gmail"),
        pytest.param("aarav@gmail.com", "ahduni.edu.in", id="gmail-with-au-hd"),
        pytest.param("aarav@ahduni.edu.in", None, id="missing-hd"),
        pytest.param("aarav@ahduni.edu.in", "", id="empty-hd"),
        pytest.param("aarav@ahduni.edu.in", "gmail.com", id="other-hd"),
        pytest.param("aarav@ahduni.edu.in", "sub.ahduni.edu.in", id="sub-domain-hd"),
        pytest.param("aarav@ahduni.edu.in", "AHDUNI.EDU.IN", id="hd-not-exact"),
        pytest.param("aarav@ahduni.edu.in", "ahduni.edu.in.", id="hd-trailing-dot"),
        pytest.param("x@ahduni.edu.in.evil.com", "ahduni.edu.in", id="au-prefix-domain"),
        pytest.param("x@sub.ahduni.edu.in", "ahduni.edu.in", id="sub-domain-email"),
        pytest.param("x@evilahduni.edu.in", "ahduni.edu.in", id="no-at-before-domain"),
        pytest.param("x@ahduni.edu.in@evil.com", "ahduni.edu.in", id="second-at"),
        pytest.param("@ahduni.edu.in", "ahduni.edu.in", id="empty-local-part"),
        pytest.param("ahduni.edu.in", "ahduni.edu.in", id="no-at"),
        pytest.param("x@ahduni.edu.in ", "ahduni.edu.in", id="trailing-space"),
        pytest.param(" x@ahduni.edu.in", "ahduni.edu.in", id="leading-space"),
        pytest.param("x y@ahduni.edu.in", "ahduni.edu.in", id="inner-space"),
        pytest.param("x@ahduni.edu.in\t", "ahduni.edu.in", id="tab"),
        pytest.param("x\u00a0@ahduni.edu.in", "ahduni.edu.in", id="no-break-space"),
        pytest.param("\n@ahduni.edu.in", "ahduni.edu.in", id="newline-local-part"),
        pytest.param("x@evil.com@ahduni.edu.in", "ahduni.edu.in", id="two-ats-au-last"),
        pytest.param("x@@ahduni.edu.in", "ahduni.edu.in", id="double-at"),
    ],
)
def test_other_accounts_fail(email: str, hd: str | None) -> None:
    assert is_au_account(email, hd) is False


@pytest.mark.parametrize(
    ("email", "expected"),
    [
        ("aarav.p@ahduni.edu.in", "aarav.p@ahduni.edu.in"),
        ("Aarav.P@AhDuni.edu.in", "aarav.p@ahduni.edu.in"),
        ("  AARAV@AHDUNI.EDU.IN\n", "aarav@ahduni.edu.in"),
    ],
)
def test_normalize_email_strips_and_lowercases(email: str, expected: str) -> None:
    assert normalize_email(email) == expected


# --- Names and the new-user role -------------------------------------------------------------


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        pytest.param({}, "Aarav Patel", id="name"),
        pytest.param({"name": "  Aarav  Patel \n"}, "Aarav  Patel", id="name-trimmed"),
        pytest.param({"name": None}, "Aarav Patel", id="given-family"),
        pytest.param({"name": "   "}, "Aarav Patel", id="blank-name"),
        pytest.param({"name": None, "family_name": None}, "Aarav", id="given-only"),
        pytest.param({"name": None, "given_name": None}, "Patel", id="family-only"),
        pytest.param(
            {
                "name": None,
                "given_name": None,
                "family_name": None,
                "email": "Aarav.P@AhDuni.edu.in",
            },
            "aarav.p",
            id="email-local-part",
        ),
        pytest.param({"name": "A" * 250}, "A" * 200, id="cut-to-200"),
        pytest.param({"name": "A" * 199 + " B"}, "A" * 199, id="cut-then-trimmed"),
    ],
)
def test_full_name_from_identity(overrides: dict[str, Any], expected: str) -> None:
    assert full_name_from_identity(au_identity(**overrides)) == expected


def test_new_users_are_students_without_a_super_admin_list() -> None:
    assert resolve_new_user_role("aarav.p@ahduni.edu.in") is Role.STUDENT
    assert resolve_new_user_role("aarav.p@ahduni.edu.in", ["boss@ahduni.edu.in"]) is Role.STUDENT


def test_an_email_in_the_super_admin_list_resolves_to_super_admin() -> None:
    emails = ["boss@ahduni.edu.in", "aarav.p@ahduni.edu.in"]
    assert resolve_new_user_role("aarav.p@ahduni.edu.in", emails) is Role.SUPER_ADMIN
    assert resolve_new_user_role("  Aarav.P@AhDuni.edu.in ", emails) is Role.SUPER_ADMIN


# --- HTTP: refused attempts ------------------------------------------------------------------


class _UnusedSession:
    """Stand-in session that fails the test if a refused sign-in touches the database."""

    def __getattr__(self, name: str) -> Any:
        raise AssertionError(f"a refused sign-in must not use the database (session.{name})")


def _app(verifier: Any, config: AppConfig | None = None) -> FastAPI:
    app = create_app(config or make_test_config())

    async def _session() -> AsyncIterator[_UnusedSession]:
        yield _UnusedSession()

    app.dependency_overrides[get_session] = _session
    if verifier is not None:
        app.dependency_overrides[get_google_verifier] = lambda: verifier
    return app


def _client(app: FastAPI, cookies: dict[str, str] | None = None) -> httpx.AsyncClient:
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=TEST_BASE_URL,
        headers={"Origin": ALLOWED_ORIGIN},
        cookies=cookies,
    )


def _sign_in_records(caplog: pytest.LogCaptureFixture) -> list[logging.LogRecord]:
    return [r for r in caplog.records if r.name == "app.services.auth"]


def _assert_refused(resp: httpx.Response, status: int, body: dict[str, str]) -> None:
    assert resp.status_code == status
    assert resp.json() == body
    assert "set-cookie" not in resp.headers
    assert resp.headers["cache-control"] == "no-store"
    assert "X-Request-ID" in resp.headers


@pytest.mark.parametrize(
    ("result", "status", "body", "outcome"),
    [
        pytest.param(
            InvalidGoogleTokenError("bad"), 401, SIGN_IN_FAILED, "invalid_token", id="invalid"
        ),
        pytest.param(
            au_identity(email_verified=False),
            401,
            SIGN_IN_FAILED,
            "email_unverified",
            id="email-unverified",
        ),
        pytest.param(
            au_identity(email="aarav@gmail.com", hosted_domain=None),
            403,
            DOMAIN_RESTRICTED,
            "domain_restricted",
            id="gmail",
        ),
        pytest.param(
            au_identity(hosted_domain=None),
            403,
            DOMAIN_RESTRICTED,
            "domain_restricted",
            id="missing-hd",
        ),
        pytest.param(
            au_identity(hosted_domain="other.edu"),
            403,
            DOMAIN_RESTRICTED,
            "domain_restricted",
            id="different-hd",
        ),
        pytest.param(
            au_identity(email="x@ahduni.edu.in.evil.com"),
            403,
            DOMAIN_RESTRICTED,
            "domain_restricted",
            id="au-prefix-domain",
        ),
        pytest.param(
            au_identity(email="x@sub.ahduni.edu.in"),
            403,
            DOMAIN_RESTRICTED,
            "domain_restricted",
            id="sub-domain",
        ),
        pytest.param(
            # Not verified and not AU: email_verified is checked first.
            au_identity(email="aarav@gmail.com", hosted_domain=None, email_verified=False),
            401,
            SIGN_IN_FAILED,
            "email_unverified",
            id="unverified-gmail",
        ),
    ],
)
async def test_refused_sign_in(
    result: GoogleIdentity | Exception,
    status: int,
    body: dict[str, str],
    outcome: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    verifier = FakeGoogleVerifier(result)

    with caplog.at_level(logging.INFO):
        async with _client(_app(verifier)) as client:
            resp = await client.post(GOOGLE_PATH, json={"id_token": TOKEN})

    _assert_refused(resp, status, body)
    assert verifier.tokens == [TOKEN]
    [record] = _sign_in_records(caplog)
    assert record.levelno == logging.WARNING
    assert record.__dict__["outcome"] == outcome
    assert "user_id" not in record.__dict__


async def test_refused_sign_in_keeps_existing_cookies() -> None:
    # No Set-Cookie at all: a failed attempt neither replaces nor clears a current session.
    cookies = {SESSION_COOKIE: "existing-session", CSRF_COOKIE: "existing.csrf"}

    async with _client(_app(FakeGoogleVerifier(InvalidGoogleTokenError())), cookies) as client:
        resp = await client.post(GOOGLE_PATH, json={"id_token": TOKEN})

    _assert_refused(resp, 401, SIGN_IN_FAILED)


async def test_google_unavailable_is_a_logged_503_not_a_401(
    caplog: pytest.LogCaptureFixture,
) -> None:
    verifier = FakeGoogleVerifier(
        GoogleUnavailableError("Google's certificates could not be fetched.")
    )

    with caplog.at_level(logging.INFO):
        async with _client(_app(verifier)) as client:
            resp = await client.post(
                GOOGLE_PATH, json={"id_token": TOKEN}, headers={"X-Request-ID": "req-google-503"}
            )

    assert resp.status_code == 503
    assert resp.json() == {
        "error_code": "SERVICE_UNAVAILABLE",
        "message": "The service is temporarily unavailable. Please try again.",
        "request_id": "req-google-503",
    }
    assert "set-cookie" not in resp.headers
    assert resp.headers["cache-control"] == "no-store"
    [record] = _sign_in_records(caplog)
    assert record.levelno == logging.ERROR
    assert record.__dict__["outcome"] == "google_unavailable"
    assert record.__dict__["error"] == "GoogleUnavailableError"


async def test_real_verifier_without_a_client_id_answers_503_without_a_request() -> None:
    # The app's own GoogleIdTokenVerifier; with GOOGLE_CLIENT_ID unset it never goes online.
    app = _app(None, make_test_config(GOOGLE_CLIENT_ID=""))

    async with _client(app) as client:
        resp = await client.post(GOOGLE_PATH, json={"id_token": TOKEN})

    assert resp.status_code == 503
    assert resp.json()["error_code"] == "SERVICE_UNAVAILABLE"


async def test_logs_never_contain_the_token_claims_or_email(
    caplog: pytest.LogCaptureFixture,
) -> None:
    identity = au_identity(email="secret.person@gmail.com", hosted_domain=None, name="Secret Name")

    with caplog.at_level(logging.DEBUG):
        async with _client(_app(FakeGoogleVerifier(identity))) as client:
            await client.post(GOOGLE_PATH, json={"id_token": TOKEN})

    for record in caplog.records:
        text = f"{record.getMessage()} {record.__dict__}"
        for secret in (TOKEN, "secret.person", "Secret Name", "gmail.com"):
            assert secret not in text


# --- HTTP: the request body -----------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({}, id="missing"),
        pytest.param({"id_token": ""}, id="empty"),
        pytest.param({"id_token": "x" * 4097}, id="too-long"),
        pytest.param({"id_token": 12345}, id="not-a-string"),
        pytest.param({"id_token": None}, id="null"),
        pytest.param({"credential": TOKEN}, id="gis-field-name"),
        pytest.param({"id_token": TOKEN, "role": "super_admin"}, id="extra-field"),
        pytest.param([TOKEN], id="not-an-object"),
    ],
)
async def test_invalid_bodies_are_422_and_never_reach_google(body: object) -> None:
    verifier = FakeGoogleVerifier()

    async with _client(_app(verifier)) as client:
        resp = await client.post(GOOGLE_PATH, json=body)

    assert resp.status_code == 422
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    assert TOKEN not in resp.text
    assert verifier.tokens == []
    assert "set-cookie" not in resp.headers


async def test_a_4096_character_token_reaches_the_verifier() -> None:
    verifier = FakeGoogleVerifier(InvalidGoogleTokenError())

    async with _client(_app(verifier)) as client:
        resp = await client.post(GOOGLE_PATH, json={"id_token": "x" * 4096})

    assert resp.status_code == 401
    assert verifier.tokens == ["x" * 4096]


async def test_sign_in_is_post_only() -> None:
    async with _client(_app(FakeGoogleVerifier())) as client:
        resp = await client.get(GOOGLE_PATH)

    assert resp.status_code == 405
    assert resp.json()["error_code"] == "METHOD_NOT_ALLOWED"


async def test_sign_in_needs_an_allowed_origin_but_no_csrf_token() -> None:
    verifier = FakeGoogleVerifier(InvalidGoogleTokenError())
    app = _app(verifier)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url=TEST_BASE_URL
    ) as client:
        no_origin = await client.post(GOOGLE_PATH, json={"id_token": TOKEN})
        evil = await client.post(
            GOOGLE_PATH, json={"id_token": TOKEN}, headers={"Origin": "https://evil.example"}
        )
        allowed = await client.post(
            GOOGLE_PATH, json={"id_token": TOKEN}, headers={"Origin": ALLOWED_ORIGIN}
        )

    assert no_origin.json()["error_code"] == "CSRF_FAILED"
    assert evil.json()["error_code"] == "CSRF_FAILED"
    # Only the allowed origin reached the endpoint (which refused the fake token).
    assert allowed.status_code == 401
    assert verifier.tokens == [TOKEN]


def test_openapi_documents_the_body_and_the_error_responses() -> None:
    schema = create_app(make_test_config()).openapi()

    operation = schema["paths"][GOOGLE_PATH]["post"]
    body_ref = operation["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    body = schema["components"]["schemas"][body_ref.rsplit("/", 1)[-1]]
    assert body["properties"]["id_token"] == {
        "type": "string",
        "minLength": 1,
        "maxLength": 4096,
        "title": "Id Token",
    }
    assert body["additionalProperties"] is False
    assert {"200", "401", "403", "503"} <= set(operation["responses"])
    examples = {
        status: operation["responses"][status]["content"]["application/json"]["example"]
        for status in ("401", "403", "503")
    }
    assert examples["401"] == SIGN_IN_FAILED
    assert examples["403"] == DOMAIN_RESTRICTED
    assert examples["503"]["error_code"] == "SERVICE_UNAVAILABLE"
    codes = {
        status: operation["responses"][status]["content"]["application/json"]["schema"][
            "properties"
        ]["error_code"]["enum"]
        for status in ("401", "403", "503")
    }
    assert codes == {
        "401": ["UNAUTHENTICATED"],
        "403": ["DOMAIN_RESTRICTED", "CSRF_FAILED"],
        "503": ["SERVICE_UNAVAILABLE"],
    }
