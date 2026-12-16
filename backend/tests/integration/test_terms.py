"""Terms and conditions (sports office decision of 14 Dec 2026, migration 0014).

An approved student reads ``settings.terms_text`` from ``GET /me`` and accepts it once with
``POST /me/terms/accept`` before they can book; every approval clears the acceptance. Clock:
Monday 2026-12-14 07:00 IST, so the 09:00 slot is bookable.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.terms import DEFAULT_TERMS_TEXT
from app.core.time import IST, today_ist
from app.models import AuditLog, Booking, EmailOutbox, User, Venue
from app.models.enums import Role, VerificationStatus
from app.services.me import TERMS_NOT_APPROVED_MESSAGE
from app.services.verification import TERMS_NOT_ACCEPTED_MESSAGE
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T07:00:00+05:30"
ACCEPT = "/api/v1/me/terms/accept"
ME = "/api/v1/me"
BOOKINGS = "/api/v1/bookings"


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _court(db: AsyncSession) -> Venue:
    return await make_venue(db, await make_sport(db), capacity=1)


async def _book(client: httpx.AsyncClient, venue: Venue, hour: int = 9) -> httpx.Response:
    start = datetime(2026, 12, 14, hour, tzinfo=IST)
    return await client.post(
        BOOKINGS,
        json={
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
        },
    )


async def _bookings(db: AsyncSession, user: User) -> int:
    stmt = select(func.count()).select_from(Booking).where(Booking.user_id == user.id)
    return (await db.scalar(stmt)) or 0


async def _stored_acceptance(db: AsyncSession, user: User) -> datetime | None:
    stmt = select(User.terms_accepted_at).where(User.id == user.id)
    return (await db.execute(stmt)).scalar_one()


async def _me(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get(ME)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


# --- GET /me ---------------------------------------------------------------------------------


async def test_every_role_reads_the_terms_text(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    for user in (
        await make_student(db_session, status=S.PENDING, with_id_card=False),
        await make_staff(db_session, role=Role.ADMIN),
        await make_staff(db_session, role=Role.SUPER_ADMIN),
    ):
        assert (await _me(client_as(user)))["settings"]["terms_text"] == DEFAULT_TERMS_TEXT


async def test_new_terms_show_on_the_next_call_exactly_as_stored(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    client = client_as(await make_student(db_session, terms_accepted_at=None))
    terms = "1. <b>No</b> spikes.\n2. Leave the court on time.\n\n3. Ünïcødé 🏸"

    await make_settings(db_session, terms_text=terms)

    assert (await _me(client))["settings"]["terms_text"] == terms


@pytest.mark.parametrize(
    ("status", "accepted", "expected"),
    [
        (S.APPROVED, False, True),
        (S.APPROVED, True, False),
        (S.PENDING, False, False),
        (S.REVOKED, False, False),
        (S.EXPIRED, False, False),
    ],
)
async def test_must_accept_terms_only_for_an_approved_student_who_has_not(
    db_session: AsyncSession,
    client_as: ClientAs,
    status: VerificationStatus,
    accepted: bool,
    expected: bool,
) -> None:
    student = await make_student(
        db_session, status=status, terms_accepted_at=datetime.now(UTC) if accepted else None
    )

    assert (await _me(client_as(student)))["must_accept_terms"] is expected


async def test_an_approval_past_its_date_reads_expired_and_needs_no_acceptance(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session,
        verified_until=today_ist() - timedelta(days=1),
        terms_accepted_at=None,
    )

    body = await _me(client_as(student))

    assert (body["verification_status"], body["must_accept_terms"]) == ("EXPIRED", False)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_never_have_to_accept(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)
    assert staff.terms_accepted_at is None

    assert (await _me(client_as(staff)))["must_accept_terms"] is False


# --- POST /me/terms/accept --------------------------------------------------------------------


async def test_accepting_records_the_time_and_returns_the_me_body(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, terms_accepted_at=None)
    client = client_as(student)
    before = await _me(client)

    resp = await client.post(ACCEPT)

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["must_accept_terms"] is False
    assert {**body, "must_accept_terms": True} == before
    assert await _stored_acceptance(db_session, student) is not None
    assert (await _me(client))["must_accept_terms"] is False
    # A student's own action: no audit row and no email.
    assert (await db_session.scalar(select(func.count()).select_from(AuditLog))) == 0
    assert (await db_session.scalar(select(func.count()).select_from(EmailOutbox))) == 0


async def test_accepting_twice_keeps_the_first_time(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    student = await make_student(db_session, terms_accepted_at=None)
    client = client_as(student)

    first = await client.post(ACCEPT)
    stored = await _stored_acceptance(db_session, student)
    frozen_time("2026-12-14T09:30:00+05:30")
    second = await client.post(ACCEPT)

    assert (first.status_code, second.status_code) == (200, 200)
    assert await _stored_acceptance(db_session, student) == stored


@pytest.mark.parametrize("status", [S.PENDING, S.REVOKED, S.EXPIRED])
async def test_a_student_who_is_not_approved_cannot_accept(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    student = await make_student(db_session, status=status)

    resp = await client_as(student).post(ACCEPT)

    assert resp.status_code == 409
    assert resp.json() == {
        "error_code": "INVALID_STATUS_TRANSITION",
        "message": TERMS_NOT_APPROVED_MESSAGE,
    }
    assert await _stored_acceptance(db_session, student) is None


async def test_an_approval_past_its_date_cannot_accept_either(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    # Stored APPROVED, effectively EXPIRED (the nightly sweep has not run yet).
    student = await make_student(
        db_session, verified_until=today_ist() - timedelta(days=1), terms_accepted_at=None
    )

    resp = await client_as(student).post(ACCEPT)

    assert (resp.status_code, resp.json()["error_code"]) == (409, "INVALID_STATUS_TRANSITION")
    assert await _stored_acceptance(db_session, student) is None


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_cannot_accept(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)

    resp = await client_as(staff).post(ACCEPT)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert await _stored_acceptance(db_session, staff) is None


async def test_accepting_needs_the_csrf_token_and_a_session(
    db_session: AsyncSession,
    client_as: ClientAs,
    client: httpx.AsyncClient,
    test_config: AppConfig,
) -> None:
    student = await make_student(db_session, terms_accepted_at=None)
    no_token = client_as(student)
    no_token.headers.pop("X-CSRF-Token")
    wrong_token = client_as(student)
    wrong_token.headers["X-CSRF-Token"] = "forged"

    responses = [
        await no_token.post(ACCEPT),
        await wrong_token.post(ACCEPT),
        await client.post(ACCEPT, headers={"Origin": test_config.CORS_ORIGINS[0]}),
    ]

    assert [(r.status_code, r.json()["error_code"]) for r in responses] == [
        (403, "CSRF_FAILED"),
        (403, "CSRF_FAILED"),
        (401, "UNAUTHENTICATED"),
    ]
    assert await _stored_acceptance(db_session, student) is None


async def test_a_body_cannot_backdate_or_target_another_student(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, terms_accepted_at=None)
    other = await make_student(db_session, terms_accepted_at=None)

    resp = await client_as(student).post(
        ACCEPT,
        json={"user_id": str(other.id), "terms_accepted_at": "2020-01-01T00:00:00+05:30"},
    )

    assert resp.status_code == 200
    stored = await _stored_acceptance(db_session, student)
    assert stored is not None and stored.year == 2026
    assert await _stored_acceptance(db_session, other) is None


@pytest.mark.parametrize("method", ["GET", "PUT", "PATCH", "DELETE"])
async def test_other_methods_are_not_allowed(
    db_session: AsyncSession, client_as: ClientAs, method: str
) -> None:
    student = await make_student(db_session, terms_accepted_at=None)

    resp = await client_as(student).request(method, ACCEPT)

    assert resp.status_code == 405
    assert await _stored_acceptance(db_session, student) is None


# --- POST /bookings is gated -------------------------------------------------------------------


async def test_booking_before_accepting_is_403_terms_not_accepted(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session, terms_accepted_at=None)
    client = client_as(student)

    refused = await _book(client, venue)

    assert refused.status_code == 403
    assert refused.json() == {
        "error_code": "TERMS_NOT_ACCEPTED",
        "message": TERMS_NOT_ACCEPTED_MESSAGE,
    }
    assert await _bookings(db_session, student) == 0

    assert (await client.post(ACCEPT)).status_code == 200
    booked = await _book(client, venue)
    assert booked.status_code == 201, booked.text
    assert await _bookings(db_session, student) == 1


async def test_an_unverified_student_gets_account_unverified_not_the_terms_error(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await _book(client_as(student), venue)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "ACCOUNT_UNVERIFIED")


async def test_an_acceptance_cleared_mid_session_blocks_the_next_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session)
    client = client_as(student)
    assert (await _book(client, venue, 9)).status_code == 201

    # A renewal approval clears the acceptance; the session cookie is unchanged.
    await db_session.execute(
        text("UPDATE users SET terms_accepted_at = NULL WHERE id = :id"), {"id": student.id}
    )
    other_sport_court = await _court(db_session)

    resp = await _book(client, other_sport_court, 10)
    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert await _bookings(db_session, student) == 1


async def test_a_re_approval_asks_again_end_to_end(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)
    student_client = client_as(student)
    url = f"/api/v1/admin/users/{student.id}/status"

    approve = await client_as(admin).patch(url, json={"status": "APPROVED"})
    assert approve.status_code == 200, approve.text
    assert (await _me(student_client))["must_accept_terms"] is True
    assert (await student_client.post(ACCEPT)).status_code == 200
    assert (await _me(student_client))["must_accept_terms"] is False

    # Access revoked (only a waiting student can be rejected on the ID checks page), then the
    # student is approved again: the acceptance kept from before does not count.
    await db_session.execute(
        text(
            "UPDATE users SET verification_status = 'REVOKED', verified_until = NULL, "
            "rejection_code = 'PHOTO_UNCLEAR', rejected_at = now(), rejected_by = :admin "
            "WHERE id = :id"
        ),
        {"admin": admin.id, "id": student.id},
    )
    assert (await _me(student_client))["must_accept_terms"] is False  # not approved: no prompt
    again = await client_as(admin).patch(
        url, json={"status": "APPROVED", "expected_status": "REVOKED"}
    )
    assert again.status_code == 200, again.text

    assert (await _me(student_client))["must_accept_terms"] is True
    resp = await _book(student_client, await _court(db_session))
    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
