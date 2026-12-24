"""App-level rate limits (#30, decisions G38 and H9): 429 + Retry-After, per-user keys, shared
counts, window reset, kill switch, and the attacks (shared campus IP, spoofed X-Forwarded-For,
email and booking-id spellings, refused callers, races, clock edges, storage failure).
"""

import logging
import random
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any

import httpx
import pytest
from fastapi import Depends, FastAPI, Path
from fastapi.routing import APIRoute
from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.router import api_router
from app.auth.google import (
    GoogleUnavailableError,
    InvalidGoogleTokenError,
    get_google_verifier,
)
from app.auth.permissions import Permission, require_permission
from app.core import rate_limit as rate_limit_module
from app.core.config import AppConfig
from app.core.rate_limit import (
    LIMITS,
    RateLimitedError,
    enforce,
    limits_of,
    rate_limit,
)
from app.core.time import IST, now_utc
from app.models import Booking
from app.models.enums import Role, VerificationStatus
from app.models.rate_limit_counter import RateLimitCounter
from app.models.user import User
from app.services.terms import TERMS_VERSION
from tests.conftest import (
    TEST_BASE_URL,
    ClientAs,
    CommittedDb,
    FreezeTime,
    MakeUser,
    make_test_config,
    run_concurrently,
)
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

ORIGIN = {"Origin": "http://localhost:5173"}
BODY = {"id_token": "header.payload.signature"}
NOW = "2026-12-14T10:00:30+05:30"
MANUAL = "/api/v1/admin/bookings/manual"
ENVELOPE = {
    "error_code": "RATE_LIMITED",
    "message": "Too many tries. Please wait a few seconds and try again.",
}
# httpx.ASGITransport's default socket peer: the address the app counts for anonymous callers.
TRANSPORT_IP = "127.0.0.1"


@pytest.fixture
def test_config() -> AppConfig:
    return make_test_config(RATE_LIMIT_ENABLED=True)


@pytest.fixture
async def _default_settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


def _sign_in_app(test_app: FastAPI, result: Any = None) -> FakeGoogleVerifier:
    verifier = FakeGoogleVerifier(result or au_identity())
    test_app.dependency_overrides[get_google_verifier] = lambda: verifier
    return verifier


async def _sign_in(client: httpx.AsyncClient, **headers: str) -> httpx.Response:
    return await client.post(GOOGLE_PATH, json=BODY, headers=ORIGIN | headers)


async def _prefill(session: AsyncSession, name: str, key: str, count: int) -> None:
    """Put ``count`` hits for ``key`` into the current window of limit ``name``."""
    window = LIMITS[name].window_seconds
    epoch = int(now_utc().timestamp())
    start = datetime.fromtimestamp(epoch - epoch % window, tz=UTC)
    await session.execute(
        insert(RateLimitCounter).values(key=f"{name}:{key}", window_start=start, count=count)
    )


async def _counter_rows(session: AsyncSession) -> int:
    return int(await session.scalar(select(func.count()).select_from(RateLimitCounter)) or 0)


def _assert_limited(response: httpx.Response, retry_after: str | None = None) -> None:
    assert response.status_code == 429, response.text
    assert response.json() == ENVELOPE
    assert response.headers["Retry-After"].isdecimal()
    if retry_after is not None:
        assert response.headers["Retry-After"] == retry_after
    assert response.headers["Cache-Control"] == "no-store"
    assert "set-cookie" not in response.headers


# --- Sign-in: per email -------------------------------------------------------------------


async def test_eleventh_sign_in_for_one_email_is_429_with_retry_after(
    _default_settings: None, test_app: FastAPI, client: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    _sign_in_app(test_app)
    frozen_time(NOW)
    for _ in range(10):
        assert (await _sign_in(client)).status_code == 200

    response = await _sign_in(client)

    # 10:00:30 into a 10-minute window (10:00 to 10:10): 9.5 minutes left.
    _assert_limited(response, retry_after="570")


async def test_a_new_window_resets_the_count(
    _default_settings: None, test_app: FastAPI, client: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    _sign_in_app(test_app)
    clock = frozen_time(NOW)
    for _ in range(11):
        await _sign_in(client)
    assert (await _sign_in(client)).status_code == 429

    clock.shift(timedelta(minutes=10))

    assert (await _sign_in(client)).status_code == 200


async def test_other_emails_are_not_affected(
    _default_settings: None, test_app: FastAPI, client: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    _sign_in_app(test_app)
    for _ in range(11):
        await _sign_in(client)
    _sign_in_app(test_app, au_identity(email="riya.s@ahduni.edu.in"))

    assert (await _sign_in(client)).status_code == 200


@pytest.mark.parametrize("variant", ["AARAV.P@AHDUNI.EDU.IN", "Aarav.P@ahduni.edu.in"])
async def test_email_case_variants_share_one_counter(
    _default_settings: None,
    test_app: FastAPI,
    client: httpx.AsyncClient,
    frozen_time: FreezeTime,
    variant: str,
) -> None:
    frozen_time(NOW)
    _sign_in_app(test_app)
    for _ in range(10):
        assert (await _sign_in(client)).status_code == 200
    _sign_in_app(test_app, au_identity(email=variant))

    _assert_limited(await _sign_in(client))


async def test_disabled_limit_never_answers_429(
    db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    config = make_test_config(RATE_LIMIT_ENABLED=False)
    for _ in range(LIMITS["booking_create"].max_requests + 5):
        await enforce(db_session, config, "booking_create", "u", key_type="user")
    assert await _counter_rows(db_session) == 0


async def test_429_log_has_limit_and_key_type_but_no_email(
    _default_settings: None,
    test_app: FastAPI,
    client: httpx.AsyncClient,
    frozen_time: FreezeTime,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _sign_in_app(test_app)
    frozen_time(NOW)
    for _ in range(10):
        await _sign_in(client)
    with caplog.at_level(logging.INFO, logger="app.core.rate_limit"):
        await _sign_in(client)

    record = next(r for r in caplog.records if r.getMessage() == "Rate limited")
    assert (record.limit, record.key_type) == ("auth_google_email", "email")  # type: ignore[attr-defined]
    assert "aarav" not in caplog.text


# --- Sign-in: per IP (a shared campus IP must not lock everyone out) ------------------------


async def test_a_campus_ip_over_its_budget_still_lets_a_valid_sign_in_through(
    _default_settings: None,
    test_app: FastAPI,
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    frozen_time: FreezeTime,
) -> None:
    # One student behind the campus NAT sent 300 junk tokens; the others must still sign in.
    frozen_time(NOW)
    _sign_in_app(test_app)
    await _prefill(db_session, "auth_google_ip", TRANSPORT_IP, 10_000)

    assert (await _sign_in(client)).status_code == 200


async def test_refused_sign_ins_past_the_ip_budget_get_429(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    _sign_in_app(test_app, InvalidGoogleTokenError("bad"))
    limit = LIMITS["auth_google_ip"].max_requests
    await _prefill(db_session, "auth_google_ip", TRANSPORT_IP, limit - 1)

    last_allowed = await _sign_in(client)
    refused = await _sign_in(client)

    assert last_allowed.status_code == 401
    # 10:00:30 into a 5-minute window (10:00 to 10:05): 4.5 minutes left.
    _assert_limited(refused, retry_after="270")


async def test_a_domain_refusal_counts_against_the_ip_but_google_being_down_does_not(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    _sign_in_app(test_app, au_identity(email="someone@gmail.com", hosted_domain=None))
    assert (await _sign_in(client)).status_code == 403
    _sign_in_app(test_app, GoogleUnavailableError("down"))
    assert (await _sign_in(client)).status_code == 503

    keys = (await db_session.scalars(select(RateLimitCounter.key))).all()
    counts = (await db_session.scalars(select(RateLimitCounter.count))).all()
    email_hash = rate_limit_module.email_key("someone@gmail.com")
    assert sorted(keys)[0] == f"auth_google_email:{email_hash}"
    assert f"auth_google_ip:{TRANSPORT_IP}" in keys
    assert sum(counts) == 2  # one email hit and one IP hit; the 503 counted nothing


async def test_a_spoofed_x_forwarded_for_does_not_change_the_counted_ip(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    # In production Uvicorn takes the client from nginx, which overwrites X-Forwarded-For with
    # $remote_addr (tests/unit/test_nginx_rate_limits.py); here no proxy is trusted at all.
    frozen_time(NOW)
    _sign_in_app(test_app, InvalidGoogleTokenError("bad"))
    await _prefill(
        db_session, "auth_google_ip", TRANSPORT_IP, LIMITS["auth_google_ip"].max_requests
    )

    for forged in ("203.0.113.9", "198.51.100.1, 203.0.113.9", "unknown"):
        _assert_limited(await _sign_in(client, **{"X-Forwarded-For": forged}))
    keys = (await db_session.scalars(select(RateLimitCounter.key))).all()
    assert keys == [f"auth_google_ip:{TRANSPORT_IP}"]


async def test_a_foreign_origin_never_reaches_the_sign_in_counters(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    _sign_in_app(test_app, InvalidGoogleTokenError("bad"))
    for _ in range(3):
        response = await client.post(
            GOOGLE_PATH, json=BODY, headers={"Origin": "https://evil.example"}
        )
        assert response.json()["error_code"] == "CSRF_FAILED"
    assert await _counter_rows(db_session) == 0


# --- Per signed-in user: bookings and uploads (H9) ------------------------------------------


async def _bookable_court(session: AsyncSession) -> tuple[int, str, str]:
    await make_settings(session)
    venue = await make_venue(session, await make_sport(session), capacity=4)
    start = datetime(2026, 12, 14, 11, 0, tzinfo=IST)
    return venue.id, start.isoformat(), (start + timedelta(hours=1)).isoformat()


async def test_booking_create_is_limited_per_student_not_per_ip(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    venue_id, start, end = await _bookable_court(db_session)
    body = {"venue_id": venue_id, "start_time": start, "end_time": end, "companions": 0}
    eager, other = await make_student(db_session), await make_student(db_session)
    # Both come through the same campus IP (the same transport address).
    eager_client, other_client = client_as(eager), client_as(other)

    statuses = [
        (await eager_client.post("/api/v1/bookings", json=body)).status_code for _ in range(10)
    ]
    limited = await eager_client.post("/api/v1/bookings", json=body)
    other_response = await other_client.post("/api/v1/bookings", json=body)

    assert statuses[0] == 201
    assert set(statuses[1:]) == {409}  # already booked: still counted
    # 10:00:30 into a 1-minute window: 30 seconds left.
    _assert_limited(limited, retry_after="30")
    assert other_response.status_code == 201, other_response.text


async def test_onboarding_upload_is_limited_per_student(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    await make_settings(db_session)
    first = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)
    second = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)
    one, two = client_as(first), client_as(second)
    form = {"consent": "true"}

    for _ in range(10):
        assert (await one.post("/api/v1/me/onboarding", data=form)).status_code == 400
    limited = await one.post("/api/v1/me/onboarding", data=form)
    other = await two.post("/api/v1/me/onboarding", data=form)

    # 10:00:30 IST is 04:30:30 UTC, 30.5 minutes into the UTC hour window.
    _assert_limited(limited, retry_after=str(29 * 60 + 30))
    assert other.status_code == 400


async def test_terms_acceptance_is_limited_per_user(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """``POST /me/terms`` carries ``terms_accept`` (10 per hour per signed-in user): every try
    counts, a wrong version (400) and a no-op repeat (200) alike, and another student on the same
    campus IP is unaffected. Staff accept it too before booking (ADR-017), on their own count."""
    frozen_time(NOW)
    await make_settings(db_session)
    first = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)
    second = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)
    staff = await make_staff(db_session, role=Role.ADMIN)
    one, two = client_as(first), client_as(second)
    stale = {"terms_accepted": True, "terms_version": "1999-01-01", "privacy_version": "built-in"}
    current = {
        "terms_accepted": True,
        "terms_version": TERMS_VERSION,
        "privacy_version": "built-in",
    }

    statuses = [(await one.post("/api/v1/me/terms", json=stale)).status_code for _ in range(9)]
    statuses.append((await one.post("/api/v1/me/terms", json=current)).status_code)
    limited = await one.post("/api/v1/me/terms", json=current)
    other = await two.post("/api/v1/me/terms", json=current)
    assert (await client_as(staff).post("/api/v1/me/terms", json=current)).status_code == 200

    assert statuses == [400] * 9 + [200]
    _assert_limited(limited, retry_after=str(29 * 60 + 30))
    assert other.status_code == 200
    keys = set((await db_session.scalars(select(RateLimitCounter.key))).all())
    assert keys == {
        f"terms_accept:{first.id}",
        f"terms_accept:{second.id}",
        f"terms_accept:{staff.id}",
    }


async def test_self_cancel_is_limited_per_user(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """#52's route carries ``booking_cancel`` (10 per minute per signed-in user, H9): every try
    counts, whatever its outcome (here another person's or an unknown booking: 404), and another
    student on the same campus IP is unaffected. Staff cancel their own bookings here too
    (ADR-017) and are limited the same way, on their own count."""
    frozen_time(NOW)
    await make_settings(db_session)
    eager, other = await make_student(db_session), await make_student(db_session)
    eager_client, other_client = client_as(eager), client_as(other)
    staff = client_as(await make_staff(db_session, role=Role.ADMIN))

    staff_statuses = [
        (await staff.post(f"/api/v1/bookings/{uuid.uuid4()}/cancel")).status_code for _ in range(10)
    ]
    assert set(staff_statuses) == {404}
    _assert_limited(await staff.post(f"/api/v1/bookings/{uuid.uuid4()}/cancel"), retry_after="30")
    assert await _counter_rows(db_session) == 1
    statuses = [
        (await eager_client.post(f"/api/v1/bookings/{uuid.uuid4()}/cancel")).status_code
        for _ in range(10)
    ]
    limited = await eager_client.post(f"/api/v1/bookings/{uuid.uuid4()}/cancel")
    other_response = await other_client.post(f"/api/v1/bookings/{uuid.uuid4()}/cancel")

    assert set(statuses) == {404}
    _assert_limited(limited, retry_after="30")
    assert other_response.status_code == 404


async def test_the_real_override_route_counts_per_booking_and_never_for_a_student(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """#56/#57's route carries ``staff_override`` + ``staff_override_booking`` (#30's table):
    10 tries on one booking id in a minute, whatever their outcome (here ``404``, an unknown
    booking), then ``429``; another booking is still open to the same staff member; a student,
    refused by the permission check, counts nothing."""
    frozen_time(NOW)
    await make_settings(db_session)
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))
    student = client_as(await make_student(db_session))
    booking_id, other_id = uuid.uuid4(), uuid.uuid4()
    body = {"action": "CANCEL", "reason": "The court is closed."}

    for _ in range(12):
        refused = await student.post(f"/api/v1/admin/bookings/{booking_id}/override", json=body)
        assert refused.json()["error_code"] == "FORBIDDEN"
    assert await _counter_rows(db_session) == 0
    statuses = [
        (await admin.post(f"/api/v1/admin/bookings/{booking_id}/override", json=body)).status_code
        for _ in range(10)
    ]
    limited = await admin.post(
        f"/api/v1/admin/bookings/{str(booking_id).upper()}/override", json=body
    )
    other = await admin.post(f"/api/v1/admin/bookings/{other_id}/override", json=body)

    assert set(statuses) == {404}
    _assert_limited(limited, retry_after="30")
    assert other.status_code == 404


async def test_the_real_manual_booking_route_counts_every_try_per_staff_member(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """#284's route carries ``staff_manual_booking`` (60 a minute per staff member, whatever the
    outcome: here ``404``, an unknown student), then ``429``. Another staff member is not
    affected, and a student, refused by the permission check, counts nothing."""
    frozen_time(NOW)
    await make_settings(db_session)
    first = client_as(await make_staff(db_session, role=Role.ADMIN))
    second = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    student = client_as(await make_student(db_session))
    body = {
        "user_id": str(uuid.uuid4()),
        "venue_id": 1,
        "start_time": "2026-12-20T09:00:00+05:30",
        "end_time": "2026-12-20T10:00:00+05:30",
        "companions": 0,
    }

    for _ in range(12):
        assert (await student.post(MANUAL, json=body)).json()["error_code"] == "FORBIDDEN"
    assert await _counter_rows(db_session) == 0
    statuses = {(await first.post(MANUAL, json=body)).status_code for _ in range(60)}
    limited = await first.post(MANUAL, json=body)
    other = await second.post(MANUAL, json=body)

    assert statuses == {404}
    _assert_limited(limited, retry_after="30")
    assert other.status_code == 404


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_refused_by_the_role_check_never_burn_a_counter(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, role: Role
) -> None:
    """Staff never upload ID photos (``POST /me/onboarding`` stays students-only)."""
    frozen_time(NOW)
    await make_settings(db_session)
    staff = client_as(await make_staff(db_session, role=role))

    for _ in range(12):
        response = await staff.post("/api/v1/me/onboarding", data={"consent": "true"})
        assert response.json()["error_code"] == "FORBIDDEN_ROLE"
    assert await _counter_rows(db_session) == 0


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_booking_tries_count_per_staff_member(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, role: Role
) -> None:
    """Staff book for themselves (ADR-017): their tries count like a student's, refused or not
    (here ``403 TERMS_NOT_ACCEPTED``), and only on their own key."""
    frozen_time(NOW)
    venue_id, start, end = await _bookable_court(db_session)
    member = await make_staff(db_session, role=role)
    staff = client_as(member)
    body = {"venue_id": venue_id, "start_time": start, "end_time": end, "companions": 0}

    for _ in range(10):
        response = await staff.post("/api/v1/bookings", json=body)
        assert response.json()["error_code"] == "TERMS_NOT_ACCEPTED"
    _assert_limited(await staff.post("/api/v1/bookings", json=body), retry_after="30")
    keys = set((await db_session.scalars(select(RateLimitCounter.key))).all())
    assert keys == {f"booking_create:{member.id}"}


async def test_signed_out_and_csrf_failures_never_burn_a_counter(
    db_session: AsyncSession,
    client: httpx.AsyncClient,
    client_as: ClientAs,
    frozen_time: FreezeTime,
) -> None:
    frozen_time(NOW)
    venue_id, start, end = await _bookable_court(db_session)
    body = {"venue_id": venue_id, "start_time": start, "end_time": end, "companions": 0}
    student = client_as(await make_student(db_session))
    del student.headers["X-CSRF-Token"]

    for _ in range(12):
        assert (await client.post("/api/v1/bookings", json=body, headers=ORIGIN)).status_code == 401
        no_csrf = await student.post("/api/v1/bookings", json=body)
        assert no_csrf.json()["error_code"] == "CSRF_FAILED"
    assert await _counter_rows(db_session) == 0
    assert await db_session.scalar(select(func.count()).select_from(Booking)) == 0


async def test_user_limit_dependency_is_per_user(
    test_app: FastAPI,
    client_as: ClientAs,
    make_user: MakeUser,
    frozen_time: FreezeTime,
) -> None:
    frozen_time(NOW)

    @test_app.post("/_limited")
    async def limited(  # pyright: ignore[reportUnusedFunction]
        _: Annotated[None, Depends(rate_limit("booking_cancel"))],
    ) -> dict[str, bool]:
        return {"ok": True}

    first: User = await make_user()
    second: User = await make_user()
    one, two = client_as(first), client_as(second)
    for _ in range(10):
        assert (await one.post("/_limited")).status_code == 200

    _assert_limited(await one.post("/_limited"))
    assert (await two.post("/_limited")).status_code == 200


# --- Staff override limits: per staff user and per booking ---------------------------------


async def _override_route(test_app: FastAPI, session: AsyncSession) -> None:
    await make_settings(session)  # the permission check reads the settings row
    gate = require_permission(Permission.MANAGE_BOOKINGS)

    @test_app.post(
        "/_override/{booking_id}",
        dependencies=[
            Depends(rate_limit("staff_override", requires=gate)),
            Depends(rate_limit("staff_override_booking", requires=gate)),
        ],
    )
    async def override(  # pyright: ignore[reportUnusedFunction]
        booking_id: Annotated[uuid.UUID, Path()],
        _: Annotated[User, Depends(gate)],
    ) -> dict[str, str]:
        return {"id": str(booking_id)}


async def test_a_booking_counter_cannot_be_burnt_by_the_signed_out_or_a_student(
    test_app: FastAPI,
    client: httpx.AsyncClient,
    client_as: ClientAs,
    db_session: AsyncSession,
    frozen_time: FreezeTime,
) -> None:
    frozen_time(NOW)
    await _override_route(test_app, db_session)
    booking_id = uuid.uuid4()
    student = client_as(await make_student(db_session))
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))

    for _ in range(12):
        assert (await client.post(f"/_override/{booking_id}", headers=ORIGIN)).status_code == 401
        assert (await student.post(f"/_override/{booking_id}")).json()["error_code"] == "FORBIDDEN"
    assert await _counter_rows(db_session) == 0

    assert (await admin.post(f"/_override/{booking_id}")).status_code == 200


async def test_spellings_of_one_booking_id_share_one_counter(
    test_app: FastAPI, client_as: ClientAs, db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    await _override_route(test_app, db_session)
    booking_id = uuid.uuid4()
    spellings = [str(booking_id), str(booking_id).upper(), booking_id.hex, booking_id.hex.upper()]
    staff = [client_as(await make_staff(db_session, role=Role.SUPER_ADMIN)) for _ in range(3)]

    for n in range(10):
        response = await staff[n % 3].post(f"/_override/{spellings[n % len(spellings)]}")
        assert response.status_code == 200, response.text

    _assert_limited(await staff[0].post(f"/_override/{booking_id.hex.upper()}"))
    # Another booking is not affected, and the per-staff limit (60) is far away.
    assert (await staff[0].post(f"/_override/{uuid.uuid4()}")).status_code == 200
    keys = set((await db_session.scalars(select(RateLimitCounter.key))).all())
    assert f"staff_override_booking:{booking_id}" in keys


async def test_a_path_that_is_not_a_uuid_is_a_422_and_counts_nothing_per_booking(
    test_app: FastAPI, client_as: ClientAs, db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    await _override_route(test_app, db_session)
    staff = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))

    for _ in range(12):
        assert (await staff.post("/_override/not-a-uuid")).status_code == 422
    keys = (await db_session.scalars(select(RateLimitCounter.key))).all()
    assert not any(key.startswith("staff_override_booking:") for key in keys)


def test_the_email_limit_is_not_a_route_dependency() -> None:
    with pytest.raises(ValueError, match="sign-in"):
        rate_limit("auth_google_email")
    with pytest.raises(KeyError):
        rate_limit("no_such_limit")


# --- Which routes carry which limits ---------------------------------------------------------

# #30's table. Every route listed here must exist and carry exactly these limits (the self-cancel
# route #52 and the staff override route #56/#57 are all on main).
EXPECTED_LIMITS: dict[tuple[str, str], set[str]] = {
    ("POST", "/me/onboarding"): {"onboarding_upload"},
    ("POST", "/me/terms"): {"terms_accept"},
    ("POST", "/bookings"): {"booking_create"},
    ("POST", "/bookings/{booking_id}/cancel"): {"booking_cancel"},
    ("POST", "/admin/bookings/{booking_id}/override"): {"staff_override", "staff_override_booking"},
    ("POST", "/admin/bookings/manual"): {"staff_manual_booking"},
}
NEVER_LIMITED = {"/slots", "/admin/bookings/today", "/admin/home", "/me", "/sports"}


def _routes(router: Any) -> Iterator[APIRoute]:
    for route in router.routes:
        if hasattr(route, "original_router"):  # an included router
            yield from _routes(route.original_router)
        elif isinstance(route, APIRoute):
            yield route


def _limited_routes() -> dict[tuple[str, str], set[str]]:
    found: dict[tuple[str, str], set[str]] = {}
    for route in _routes(api_router):
        names = limits_of(route.dependant)
        if names:
            for method in route.methods or ():
                found[(method, route.path)] = names
    return found


def test_every_listed_route_carries_its_limits_and_no_other_route_is_limited() -> None:
    existing = {(m, r.path) for r in _routes(api_router) for m in r.methods or ()}
    expected = {key: names for key, names in EXPECTED_LIMITS.items() if key in existing}

    assert expected == EXPECTED_LIMITS  # every route in the table exists
    assert _limited_routes() == expected


def test_polling_endpoints_are_never_app_limited() -> None:
    limited_paths = {path for _, path in _limited_routes()}
    assert not limited_paths & NEVER_LIMITED


def test_the_limits_follow_issue_30s_table() -> None:
    table = {name: (limit.max_requests, limit.window_seconds) for name, limit in LIMITS.items()}
    assert table == {
        "auth_google_ip": (300, 5 * 60),
        "auth_google_email": (10, 10 * 60),
        "onboarding_upload": (10, 60 * 60),
        "terms_accept": (10, 60 * 60),
        "booking_create": (10, 60),
        "booking_cancel": (10, 60),
        "staff_override": (60, 60),
        "staff_override_booking": (10, 60),
        "staff_manual_booking": (60, 60),
        "invite_preview": (120, 60),
    }


# --- Clock edges, races, cleanup, storage failure -------------------------------------------


async def test_the_last_moment_of_a_window_says_one_second_and_the_next_moment_is_fresh(
    db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    clock = frozen_time("2026-12-14T10:00:59.999+05:30")
    config = make_test_config(RATE_LIMIT_ENABLED=True)
    for _ in range(10):
        await enforce(db_session, config, "booking_create", "edge", key_type="user")
    with pytest.raises(RateLimitedError) as caught:
        await enforce(db_session, config, "booking_create", "edge", key_type="user")
    assert caught.value.retry_after == 1

    clock.shift(timedelta(milliseconds=1))

    await enforce(db_session, config, "booking_create", "edge", key_type="user")


async def test_old_windows_are_deleted_and_current_ones_kept(
    db_session: AsyncSession, frozen_time: FreezeTime, monkeypatch: pytest.MonkeyPatch
) -> None:
    frozen_time(NOW)
    config = make_test_config(RATE_LIMIT_ENABLED=True)
    now = now_utc()
    for key, age in (("old", timedelta(hours=3)), ("recent", timedelta(minutes=50))):
        await db_session.execute(
            insert(RateLimitCounter).values(key=key, window_start=now - age, count=1)
        )
    monkeypatch.setattr(random, "randrange", lambda _n: 0)

    await enforce(db_session, config, "booking_create", "u", key_type="user")

    keys = set((await db_session.scalars(select(RateLimitCounter.key))).all())
    assert keys == {"recent", "booking_create:u"}


async def test_a_counter_that_cannot_be_written_fails_closed_with_the_plain_500(
    db_session: AsyncSession, test_app: FastAPI, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    # Documented in security.md: the counter lives in the same PostgreSQL as the bookings, so
    # a request that cannot count is refused rather than let through unlimited.
    frozen_time(NOW)
    venue_id, start, end = await _bookable_court(db_session)
    student = await make_student(db_session)
    await db_session.execute(text("ALTER TABLE rate_limit_counters RENAME TO rate_limit_gone"))
    await db_session.commit()
    signed_in = client_as(student)
    raw = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=test_app, raise_app_exceptions=False),
        base_url=TEST_BASE_URL,
        headers=dict(signed_in.headers),
        cookies=signed_in.cookies,
    )
    async with raw:
        response = await raw.post(
            "/api/v1/bookings",
            json={"venue_id": venue_id, "start_time": start, "end_time": end, "companions": 0},
        )

    assert response.status_code == 500
    body = response.json()
    assert body["error_code"] == "SERVER_ERROR"
    assert set(body) == {"error_code", "message", "request_id"}
    assert "rate_limit" not in response.text
    await db_session.rollback()
    assert await db_session.scalar(select(func.count()).select_from(Booking)) == 0


@pytest.mark.slow
async def test_counts_are_shared_between_instances_on_one_database(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    config = make_test_config(RATE_LIMIT_ENABLED=True)
    for _ in range(6):  # "instance" A
        async with committed_db.session() as session:
            await enforce(session, config, "auth_google_email", "k", key_type="email")
    with pytest.raises(RateLimitedError) as caught:
        for _ in range(5):  # "instance" B, its own connection
            async with committed_db.session() as session:
                await enforce(session, config, "auth_google_email", "k", key_type="email")
    assert caught.value.retry_after == 570
    async with committed_db.session() as session:
        stored = await session.scalar(text("SELECT key FROM rate_limit_counters"))
    assert stored == "auth_google_email:k"


@pytest.mark.slow
async def test_a_concurrent_burst_admits_exactly_the_limit(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    config = make_test_config(RATE_LIMIT_ENABLED=True)
    burst = 25

    async def hit() -> None:
        async with committed_db.session() as session:
            await enforce(session, config, "booking_create", "burst", key_type="user")

    outcomes = await run_concurrently(*(hit() for _ in range(burst)))

    refused = [o for o in outcomes if isinstance(o, RateLimitedError)]
    assert [o for o in outcomes if isinstance(o, BaseException) and o not in refused] == []
    assert len(refused) == burst - LIMITS["booking_create"].max_requests
    async with committed_db.session() as session:
        assert await session.scalar(text("SELECT count FROM rate_limit_counters")) == burst
