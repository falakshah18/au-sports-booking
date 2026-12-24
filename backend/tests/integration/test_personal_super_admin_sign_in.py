"""Personal Gmail accounts listed in ``SUPER_ADMIN_EMAILS`` (ADR-017, owner decision 19 Dec 2026).

"When logging in via Google it only takes @ahduni.edu.in emails for students and staff; only a
Super admin can have a personal account." A listed @gmail.com account signs in only as a Super
admin; anything else personal is ``403 DOMAIN_RESTRICTED``; the list lives in the deployment,
never in the database; de-listing or removing it ends its sessions. Each attack is kept here as a
regression test.
"""

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.google import GoogleIdentity, get_google_verifier
from app.core.config import AppConfig
from app.models import AuditLog
from app.models.enums import Role, VerificationStatus
from app.models.user import User
from tests.conftest import TEST_BASE_URL, ClientAs, make_test_config
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

LISTED = "owner.personal@gmail.com"
LISTED_AU = "boss@ahduni.edu.in"
ORIGIN = "http://localhost:5173"
TOKEN = "header.payload.signature"  # noqa: S105 (the fake verifier ignores it)
DOMAIN_RESTRICTED = {
    "error_code": "DOMAIN_RESTRICTED",
    "message": "Please sign in with your @ahduni.edu.in account.",
}


def gmail_identity(email: str = LISTED, **overrides: Any) -> GoogleIdentity:
    """A verified personal Gmail identity: no ``hd`` claim, as Google sends it."""
    values: dict[str, Any] = {"email": email, "hosted_domain": None, "name": "Owner Personal"}
    values.update(overrides)
    return au_identity(**values)


@pytest.fixture
def test_config() -> AppConfig:
    return make_test_config(SUPER_ADMIN_EMAILS=f"{LISTED_AU},{LISTED}")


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
        headers={"Origin": ORIGIN},
    ) as client:
        yield client


async def _sign_in(client: httpx.AsyncClient) -> httpx.Response:
    return await client.post(GOOGLE_PATH, json={"id_token": TOKEN})


async def _user(db: AsyncSession, email: str) -> User | None:
    stmt = select(User).where(User.email == email).execution_options(populate_existing=True)
    return (await db.execute(stmt)).scalar_one_or_none()


async def _count(db: AsyncSession) -> int:
    return (await db.execute(select(func.count()).select_from(User))).scalar_one()


# --- Sign-in ---------------------------------------------------------------------------------


async def test_a_listed_gmail_account_signs_in_as_a_super_admin(
    browser: httpx.AsyncClient, verifier: FakeGoogleVerifier, db_session: AsyncSession
) -> None:
    verifier.result = gmail_identity()

    resp = await _sign_in(browser)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["role"] == "super_admin"
    assert body["email"] == LISTED
    assert "manage_setup" in body["permissions"]
    # It manages the app but does not play on AU courts: no booking, no rules to accept.
    assert body["can_book"] is False
    assert body["terms"] is None
    user = await _user(db_session, LISTED)
    assert user is not None
    assert (user.role, user.verification_status) == (Role.SUPER_ADMIN, VerificationStatus.APPROVED)
    audit = (
        await db_session.scalars(
            select(AuditLog).where(
                AuditLog.target_id == str(user.id), AuditLog.action_type == "STAFF_BOOTSTRAPPED"
            )
        )
    ).one()
    assert audit.details["source"] == "SUPER_ADMIN_EMAILS"
    # The session works on the staff pages.
    assert (await browser.get("/api/v1/admin/staff")).status_code == 200


async def test_the_gmail_address_matches_whatever_case_google_sends(
    browser: httpx.AsyncClient, verifier: FakeGoogleVerifier, db_session: AsyncSession
) -> None:
    verifier.result = gmail_identity("Owner.Personal@GMAIL.com")

    resp = await _sign_in(browser)

    assert resp.status_code == 200, resp.text
    assert resp.json()["email"] == LISTED
    assert await _user(db_session, LISTED) is not None


@pytest.mark.parametrize(
    ("email", "hosted_domain"),
    [
        pytest.param("someone.else@gmail.com", None, id="gmail-not-listed"),
        pytest.param("owner@yahoo.com", None, id="other-personal-domain"),
        pytest.param(LISTED, "gmail.com", id="hd-claim-present"),
        pytest.param(f" {LISTED}", None, id="leading-space"),
        pytest.param("owner.personal\u200b@gmail.com", None, id="zero-width-space"),
        pytest.param("\u212awner.personal@gmail.com", None, id="kelvin-sign"),
        pytest.param("owner.personal\uff20gmail.com", None, id="fullwidth-at"),
        pytest.param(f"{LISTED}@evil.example", None, id="two-ats"),
        pytest.param("owner.personal@gmail.com.evil.example", None, id="gmail-prefix-domain"),
        pytest.param("boss@ahduni.edu.in", None, id="listed-au-address-without-hd"),
    ],
)
async def test_other_personal_accounts_and_lookalikes_are_refused(
    browser: httpx.AsyncClient,
    verifier: FakeGoogleVerifier,
    db_session: AsyncSession,
    email: str,
    hosted_domain: str | None,
) -> None:
    verifier.result = gmail_identity(email, hosted_domain=hosted_domain)
    before = await _count(db_session)

    resp = await _sign_in(browser)

    assert resp.status_code == 403
    assert resp.json() == DOMAIN_RESTRICTED
    assert "set-cookie" not in resp.headers
    assert await _count(db_session) == before


async def test_a_listed_gmail_account_still_needs_a_verified_email(
    browser: httpx.AsyncClient, verifier: FakeGoogleVerifier, db_session: AsyncSession
) -> None:
    verifier.result = gmail_identity(email_verified=False)

    resp = await _sign_in(browser)

    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"
    assert await _user(db_session, LISTED) is None


async def test_removed_on_staff_and_roles_it_can_no_longer_sign_in(
    browser: httpx.AsyncClient,
    verifier: FakeGoogleVerifier,
    db_session: AsyncSession,
    client_as: ClientAs,
) -> None:
    """The listed row was removed on Staff & roles (kept as a pending student so the list cannot
    bootstrap it again): sign-in is refused and nothing is written."""
    boss = await make_staff(db_session, email=LISTED_AU)
    owner = await make_staff(db_session, email=LISTED, last_sign_in_at=None)
    removed = await client_as(boss).delete(f"/api/v1/admin/staff/{owner.id}")
    assert removed.status_code == 204, removed.text
    row = await _user(db_session, LISTED)
    assert row is not None and row.role == Role.STUDENT
    verifier.result = gmail_identity()

    resp = await _sign_in(browser)

    assert resp.status_code == 403
    assert resp.json() == DOMAIN_RESTRICTED
    assert "set-cookie" not in resp.headers
    row = await _user(db_session, LISTED)
    assert row is not None
    assert row.role == Role.STUDENT
    assert row.last_sign_in_at is None


# --- Sessions --------------------------------------------------------------------------------


async def test_a_listed_super_admin_session_works(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    owner = await make_staff(db_session, email=LISTED)
    resp = await client_as(owner).get("/api/v1/me")
    assert resp.status_code == 200
    assert resp.json()["role"] == "super_admin"


@pytest.mark.parametrize(
    ("email", "role"),
    [
        # Taken out of SUPER_ADMIN_EMAILS (a new deployment): its session ends at once.
        pytest.param("former.personal@gmail.com", Role.SUPER_ADMIN, id="de-listed"),
        # Listed, but its row is not a Super admin any more.
        pytest.param(LISTED, Role.ADMIN, id="listed-but-admin"),
        pytest.param(LISTED, Role.STUDENT, id="listed-but-student"),
        # Never listed: such a row can only come from the database, never from sign-in.
        pytest.param("intruder@example.com", Role.SUPER_ADMIN, id="planted-row"),
    ],
)
async def test_a_personal_account_that_may_not_sign_in_loses_its_session(
    db_session: AsyncSession, client_as: ClientAs, email: str, role: Role
) -> None:
    if role == Role.STUDENT:
        user = await make_student(db_session, email=email)
    else:
        user = await make_staff(db_session, email=email, role=role)
    client = client_as(user)

    for method, url in (
        ("GET", "/api/v1/me"),
        ("GET", "/api/v1/admin/staff"),
        ("GET", "/api/v1/me/bookings"),
        ("POST", "/api/v1/me/terms"),
    ):
        resp = await client.request(method, url, json={} if method == "POST" else None)
        assert resp.status_code == 401, (url, resp.text)
        assert resp.json()["error_code"] == "UNAUTHENTICATED"
        cleared = resp.headers.get_list("set-cookie")
        assert any(c.startswith("__session=") and "Max-Age=0" in c for c in cleared), cleared


# --- Never via the database ------------------------------------------------------------------


@pytest.mark.parametrize("role", ["super_admin", "admin"])
async def test_staff_and_roles_never_adds_a_personal_account(
    db_session: AsyncSession, client_as: ClientAs, role: str
) -> None:
    boss = await make_staff(db_session, email=LISTED_AU)
    before = await _count(db_session)

    resp = await client_as(boss).post(
        "/api/v1/admin/staff", json={"email": "friend.personal@gmail.com", "role": role}
    )

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "DOMAIN_RESTRICTED"
    assert await _count(db_session) == before


async def test_a_personal_super_admin_cannot_be_made_an_admin(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    boss = await make_staff(db_session, email=LISTED_AU)
    owner = await make_staff(db_session, email=LISTED)

    resp = await client_as(boss).patch(f"/api/v1/admin/staff/{owner.id}", json={"role": "admin"})

    assert resp.status_code == 403
    assert resp.json() == {
        "error_code": "DOMAIN_RESTRICTED",
        "message": "Only @ahduni.edu.in accounts can be Admins.",
    }
    row = await _user(db_session, LISTED)
    assert row is not None and row.role == Role.SUPER_ADMIN


async def test_the_grant_cli_still_refuses_a_personal_account(db_session: AsyncSession) -> None:
    from app.services.bootstrap import InvalidAuEmailError, grant_super_admin

    with pytest.raises(InvalidAuEmailError):
        await grant_super_admin(db_session, LISTED)
    assert await _user(db_session, LISTED) is None


# --- A listed Gmail on the student side --------------------------------------------------------


async def test_a_personal_super_admin_cannot_book_accept_rules_or_upload_photos(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    owner = await make_staff(db_session, email=LISTED)
    court = await make_venue(db_session, await make_sport(db_session))
    client = client_as(owner)
    message = "Please sign in with your @ahduni.edu.in account to book courts."

    booked = await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": court.id,
            "start_time": "2030-01-01T10:00:00+05:30",
            "end_time": "2030-01-01T11:00:00+05:30",
            "companions": 0,
        },
    )
    terms = await client.post(
        "/api/v1/me/terms",
        json={"terms_accepted": True, "terms_version": "2026-12-21", "privacy_version": "built-in"},
    )
    photos = await client.post("/api/v1/me/onboarding", data={"consent": "true"})

    # The booking date is checked after the account: the account is refused first.
    assert (booked.status_code, booked.json()) == (
        403,
        {"error_code": "FORBIDDEN_ROLE", "message": message},
    )
    assert (terms.status_code, terms.json()) == (
        403,
        {"error_code": "FORBIDDEN_ROLE", "message": message},
    )
    assert (photos.status_code, photos.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    count = await db_session.scalar(text("SELECT count(*) FROM bookings"))
    assert count == 0
    my = await client.get("/api/v1/me/bookings")
    assert my.status_code == 200 and my.json()["upcoming"] == []
