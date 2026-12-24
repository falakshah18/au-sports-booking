"""Sign-in and sessions with ``SUPER_ADMIN_PERSONAL_DOMAINS`` (open items 34 and 37, 19 Dec 2026).

The product owner may add another personal domain later "on Firebase" (the deploy settings). With
``outlook.com`` added, a listed ``@outlook.com`` address signs in exactly as a listed Gmail does:
Super admin only, ``email_verified`` required, no ``hd`` claim, and it never books (open item 34:
only AU accounts book). Without the domain in the setting it is ``403 DOMAIN_RESTRICTED``, and a
session whose domain left the setting ends at its next request.
"""

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.google import GoogleIdentity, get_google_verifier
from app.core.config import AppConfig
from app.models import Booking, User
from tests.conftest import TEST_BASE_URL, ClientAs, make_test_config
from tests.factories import make_settings, make_sport, make_staff, make_venue
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

OUTLOOK = "owner@outlook.com"
GMAIL = "owner.personal@gmail.com"
TOKEN = "header.payload.signature"  # noqa: S105 (the fake verifier ignores it)
DOMAIN_RESTRICTED = {
    "error_code": "DOMAIN_RESTRICTED",
    "message": "Please sign in with your @ahduni.edu.in account.",
}


def personal_identity(email: str, **overrides: Any) -> GoogleIdentity:
    values: dict[str, Any] = {"email": email, "hosted_domain": None, "name": "Owner Personal"}
    values.update(overrides)
    return au_identity(**values)


@pytest.fixture
def test_config() -> AppConfig:
    # Gmail and Outlook allowed; both addresses listed.
    return make_test_config(
        SUPER_ADMIN_EMAILS=f"boss@ahduni.edu.in,{GMAIL},{OUTLOOK}",
        SUPER_ADMIN_PERSONAL_DOMAINS="gmail.com,outlook.com",
    )


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
def verifier(test_app: FastAPI) -> FakeGoogleVerifier:
    fake = FakeGoogleVerifier()
    test_app.dependency_overrides[get_google_verifier] = lambda: fake
    return fake


@pytest.fixture
async def browser(
    test_app: FastAPI, verifier: FakeGoogleVerifier
) -> AsyncIterator[httpx.AsyncClient]:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=test_app),
        base_url=TEST_BASE_URL,
        headers={"Origin": "http://localhost:5173"},
    ) as client:
        yield client


async def _sign_in(client: httpx.AsyncClient) -> httpx.Response:
    return await client.post(GOOGLE_PATH, json={"id_token": TOKEN})


async def _users(db: AsyncSession) -> int:
    return (await db.execute(select(func.count()).select_from(User))).scalar_one()


async def test_a_listed_address_on_an_added_domain_signs_in_as_super_admin_only(
    browser: httpx.AsyncClient, verifier: FakeGoogleVerifier
) -> None:
    verifier.result = personal_identity("Owner@Outlook.com")
    resp = await _sign_in(browser)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["email"], body["role"], body["can_book"]) == (OUTLOOK, "super_admin", False)


@pytest.mark.parametrize(
    "identity",
    [
        pytest.param(personal_identity("someone.else@outlook.com"), id="not-listed"),
        pytest.param(personal_identity(OUTLOOK, hosted_domain="outlook.com"), id="hd-claim"),
        pytest.param(personal_identity("owner@sub.outlook.com"), id="subdomain"),
        pytest.param(personal_identity("owner@outlook.com.evil.example"), id="suffix"),
    ],
)
async def test_the_added_domain_keeps_every_other_rule(
    browser: httpx.AsyncClient,
    verifier: FakeGoogleVerifier,
    db_session: AsyncSession,
    identity: GoogleIdentity,
) -> None:
    before = await _users(db_session)
    verifier.result = identity
    resp = await _sign_in(browser)
    assert (resp.status_code, resp.json()) == (403, DOMAIN_RESTRICTED)
    assert await _users(db_session) == before


async def test_an_unverified_email_on_the_added_domain_is_refused(
    browser: httpx.AsyncClient, verifier: FakeGoogleVerifier
) -> None:
    verifier.result = personal_identity(OUTLOOK, email_verified=False)
    resp = await _sign_in(browser)
    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"


async def test_a_session_ends_when_its_domain_leaves_the_setting(
    db_session: AsyncSession, client_as: ClientAs, test_config: AppConfig
) -> None:
    owner = await make_staff(db_session, email=OUTLOOK)
    client = client_as(owner)
    assert (await client.get("/api/v1/me")).status_code == 200

    # A new deployment without outlook.com (and without the address, or it would not start).
    test_config.SUPER_ADMIN_PERSONAL_DOMAINS = ["gmail.com"]
    resp = await client.get("/api/v1/me")
    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"


async def test_a_personal_super_admin_on_an_added_domain_cannot_book(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Open item 34: only AU (@ahduni.edu.in) accounts book, whatever the personal domain."""
    owner = await make_staff(db_session, email=OUTLOOK)
    court = await make_venue(db_session, await make_sport(db_session))
    client = client_as(owner)
    assert (await client.get("/api/v1/me")).json()["can_book"] is False
    resp = await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": court.id,
            "start_time": "2030-01-01T10:00:00+05:30",
            "end_time": "2030-01-01T11:00:00+05:30",
            "companions": 0,
        },
    )
    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert await db_session.scalar(select(func.count()).select_from(Booking)) == 0


def test_default_settings_refuse_a_listed_outlook_address_at_startup() -> None:
    with pytest.raises(ValueError, match="SUPER_ADMIN_PERSONAL_DOMAINS"):
        make_test_config(SUPER_ADMIN_EMAILS=OUTLOOK)
