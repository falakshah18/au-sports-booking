"""Terms and conditions (ADR-014, as amended by the sports office decision of 18 Dec 2026).

A student reads the version from ``GET /terms`` and accepts it with ``POST /me/terms`` before they
send ID photos (every time) and before they can book; an approval does not clear the acceptance.
``GET /me`` ``terms`` says whether they still have to. Clock: Monday 2026-12-14 07:00 IST, so the
09:00 slot is bookable.
"""

from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST, now_utc, today_ist
from app.models import AuditLog, Booking, EmailOutbox, User, Venue
from app.models.enums import Role, VerificationStatus
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T07:00:00+05:30"
VERSION = "2026-12-21"  # the built-in version (app/services/terms.py), written by hand
ACCEPT = "/api/v1/me/terms"
ME = "/api/v1/me"
BOOKINGS = "/api/v1/bookings"
ACCEPT_BODY = {"terms_accepted": True, "terms_version": VERSION, "privacy_version": "built-in"}
TERMS_CHANGED = "The terms and conditions have changed. Please read them again and tick the box."
TERMS_FIRST = "Please accept the current terms and conditions before you book."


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
            "companions": 0,
        },
    )


async def _bookings(db: AsyncSession, user: User) -> int:
    stmt = select(func.count()).select_from(Booking).where(Booking.user_id == user.id)
    return (await db.scalar(stmt)) or 0


async def _stored(db: AsyncSession, user: User) -> tuple[datetime | None, str | None]:
    stmt = select(User.terms_accepted_at, User.terms_version).where(User.id == user.id)
    row = (await db.execute(stmt)).one()
    return row[0], row[1]


async def _me(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get(ME)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


async def _owing(db: AsyncSession, **fields: Any) -> User:
    """An approved student who has not accepted the current version (e.g. new rules)."""
    return await make_student(db, terms_accepted_at=None, **fields)


# --- GET /me ---------------------------------------------------------------------------------


async def test_settings_no_longer_carry_the_terms_text(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await _owing(db_session)

    assert "terms_text" not in (await _me(client_as(student)))["settings"]


@pytest.mark.parametrize(
    ("status", "accepted", "expected"),
    [
        (S.APPROVED, False, True),
        (S.APPROVED, True, False),
        (S.PENDING, False, True),
        (S.PENDING, True, False),
        # A rejected or expired student accepts again before sending new photos, even for the
        # version they accepted before their last upload (every upload, every renewal).
        (S.REVOKED, False, True),
        (S.REVOKED, True, True),
        (S.EXPIRED, False, True),
        (S.EXPIRED, True, True),
    ],
)
async def test_must_accept_until_the_current_version_is_accepted_for_the_next_upload(
    db_session: AsyncSession,
    client_as: ClientAs,
    status: VerificationStatus,
    accepted: bool,
    expected: bool,
) -> None:
    student = await make_student(
        db_session,
        status=status,
        terms_accepted_at=now_utc() - timedelta(minutes=5) if accepted else None,
        terms_version=VERSION if accepted else None,
    )

    body = await _me(client_as(student))

    assert body["terms"]["must_accept"] is expected
    assert "must_accept_terms" not in body


@pytest.mark.parametrize(
    ("accepted_at", "expected"),
    [
        (None, True),
        (now_utc() - timedelta(days=60), True),  # the previous period
    ],
)
async def test_an_approval_past_its_date_reads_expired_and_asks_again_for_the_renewal(
    db_session: AsyncSession, client_as: ClientAs, accepted_at: datetime | None, expected: bool
) -> None:
    student = await make_student(
        db_session, verified_until=today_ist() - timedelta(days=1), terms_accepted_at=accepted_at
    )

    body = await _me(client_as(student))

    assert (body["verification_status"], body["terms"]["must_accept"]) == ("EXPIRED", expected)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_owe_the_rules_only_for_booking(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    """ADR-017: staff accept the current version before booking for themselves; nothing else."""
    staff = await make_staff(db_session, role=role)
    assert staff.terms_accepted_at is None

    body = await _me(client_as(staff))
    assert body["terms"]["must_accept"] is True
    assert body["can_book"] is True


# --- POST /me/terms ---------------------------------------------------------------------------


async def test_accepting_records_the_version_and_returns_the_me_body(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await _owing(db_session)
    client = client_as(student)
    before = await _me(client)
    assert before["terms"] == {
        "current_version": VERSION,
        "accepted_version": None,
        "accepted_at": None,
        "privacy_current_version": "built-in",
        "privacy_accepted_version": None,
        "privacy_accepted_at": None,
        "must_accept": True,
    }

    resp = await client.post(ACCEPT, json=ACCEPT_BODY)

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert body["terms"] == {
        "current_version": VERSION,
        "accepted_version": VERSION,
        "accepted_at": "2026-12-14T07:00:00+05:30",
        "privacy_current_version": "built-in",
        "privacy_accepted_version": "built-in",
        "privacy_accepted_at": "2026-12-14T07:00:00+05:30",
        "must_accept": False,
    }
    assert {**body, "terms": before["terms"]} == before
    accepted_at, version = await _stored(db_session, student)
    assert accepted_at is not None and version == VERSION
    assert (await _me(client))["terms"]["must_accept"] is False
    # One TERMS_ACCEPTED audit row with the student as the actor; no email.
    (audit,) = (await db_session.scalars(select(AuditLog))).all()
    assert (audit.action_type, audit.actor_id, audit.target_id) == (
        "TERMS_ACCEPTED",
        student.id,
        str(student.id),
    )
    assert audit.details["before"] == {"terms_version": None, "privacy_version": None}
    assert audit.details["after"] == {
        "terms_version": VERSION,
        "privacy_version": BUILT_IN_PRIVACY_VERSION,
    }
    assert (await db_session.scalar(select(func.count()).select_from(EmailOutbox))) == 0


async def test_accepting_twice_is_a_no_op_the_second_time(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A repeat (a double submit, a loop) writes nothing: the audit table is append-only, and the
    acceptance keeps the time it was made."""
    student = await _owing(db_session)
    client = client_as(student)

    first = await client.post(ACCEPT, json=ACCEPT_BODY)
    first_at, _ = await _stored(db_session, student)
    frozen_time("2026-12-14T09:30:00+05:30")
    second = await client.post(ACCEPT, json=ACCEPT_BODY)

    assert (first.status_code, second.status_code) == (200, 200)
    assert second.json() == first.json()
    assert second.json()["terms"]["must_accept"] is False
    assert await _stored(db_session, student) == (first_at, VERSION)
    audits = (await db_session.scalars(select(AuditLog.action_type))).all()
    assert list(audits) == ["TERMS_ACCEPTED"]


async def test_a_wrong_version_is_still_refused_when_nothing_is_owed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await _owing(db_session)
    client = client_as(student)
    assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200

    stale = await client.post(
        ACCEPT,
        json={"terms_accepted": True, "terms_version": "1999-01-01", "privacy_version": "built-in"},
    )

    assert (stale.status_code, stale.json()["error_code"]) == (400, "INVALID_ONBOARDING")
    assert len((await db_session.scalars(select(AuditLog.id))).all()) == 1


@pytest.mark.parametrize("status", [S.PENDING, S.REVOKED, S.EXPIRED])
async def test_a_student_who_is_not_approved_accepts_too_and_keeps_their_status(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    """The rules come before the photos, so a new, rejected or expired student accepts here."""
    student = await make_student(db_session, status=status)

    resp = await client_as(student).post(ACCEPT, json=ACCEPT_BODY)

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == status.value
    assert resp.json()["terms"]["must_accept"] is False
    accepted_at, version = await _stored(db_session, student)
    assert accepted_at is not None and version == VERSION


async def test_an_approval_past_its_date_accepts_for_the_renewal_and_stays_expired(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    # Stored APPROVED, effectively EXPIRED (the nightly sweep has not run yet).
    student = await _owing(db_session, verified_until=today_ist() - timedelta(days=1))

    resp = await client_as(student).post(ACCEPT, json=ACCEPT_BODY)

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "EXPIRED"
    assert resp.json()["terms"]["must_accept"] is False


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_accept_before_booking_for_themselves(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    """ADR-017 (19 Dec 2026): staff who book accept the same rules."""
    staff = await make_staff(db_session, role=role)

    resp = await client_as(staff).post(ACCEPT, json=ACCEPT_BODY)

    assert resp.status_code == 200, resp.text
    stored_at, stored_version = await _stored(db_session, staff)
    assert stored_at is not None
    assert stored_version == ACCEPT_BODY["terms_version"]


async def test_a_version_that_is_not_the_current_one_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await _owing(db_session)

    resp = await client_as(student).post(
        ACCEPT,
        json={"terms_accepted": True, "terms_version": "2026-01-01", "privacy_version": "built-in"},
    )

    assert resp.status_code == 400
    assert resp.json() == {"error_code": "INVALID_ONBOARDING", "message": TERMS_CHANGED}
    assert await _stored(db_session, student) == (None, None)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"terms_accepted": False, "terms_version": VERSION},
        {"terms_accepted": "true", "terms_version": VERSION},
        {"terms_accepted": 1, "terms_version": VERSION},
        {"terms_accepted": True},
        {"terms_accepted": True, "terms_version": "", "privacy_version": "built-in"},
        {"terms_accepted": True, "terms_version": "x" * 21},
        {"terms_accepted": True, "terms_version": 20261214, "privacy_version": "built-in"},
        {"terms_accepted": True, "terms_version": VERSION, "extra": 1},
        {"terms_accepted": True, "terms_version": VERSION, "user_id": "someone-else"},
    ],
    ids=repr,
)
async def test_a_bad_body_is_a_validation_error_and_records_nothing(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    student = await _owing(db_session)

    resp = await client_as(student).post(ACCEPT, json=body)

    assert resp.status_code == 422, resp.text
    assert await _stored(db_session, student) == (None, None)


async def test_accepting_needs_the_csrf_token_and_a_session(
    db_session: AsyncSession,
    client_as: ClientAs,
    client: httpx.AsyncClient,
    test_config: AppConfig,
) -> None:
    student = await _owing(db_session)
    no_token = client_as(student)
    no_token.headers.pop("X-CSRF-Token")
    wrong_token = client_as(student)
    wrong_token.headers["X-CSRF-Token"] = "forged"

    responses = [
        await no_token.post(ACCEPT, json=ACCEPT_BODY),
        await wrong_token.post(ACCEPT, json=ACCEPT_BODY),
        await client.post(
            ACCEPT, json=ACCEPT_BODY, headers={"Origin": test_config.CORS_ORIGINS[0]}
        ),
    ]

    assert [(r.status_code, r.json()["error_code"]) for r in responses] == [
        (403, "CSRF_FAILED"),
        (403, "CSRF_FAILED"),
        (401, "UNAUTHENTICATED"),
    ]
    assert await _stored(db_session, student) == (None, None)


async def test_a_body_cannot_backdate_or_target_another_student(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await _owing(db_session)
    other = await _owing(db_session)

    resp = await client_as(student).post(
        ACCEPT, json={**ACCEPT_BODY, "terms_accepted_at": "2020-01-01T00:00:00+05:30"}
    )

    assert resp.status_code == 422  # unknown keys are refused, so nothing can be smuggled in
    assert await _stored(db_session, student) == (None, None)
    assert await _stored(db_session, other) == (None, None)


@pytest.mark.parametrize("method", ["GET", "PUT", "PATCH", "DELETE"])
async def test_other_methods_are_not_allowed(
    db_session: AsyncSession, client_as: ClientAs, method: str
) -> None:
    student = await _owing(db_session)

    resp = await client_as(student).request(method, ACCEPT)

    assert resp.status_code == 405
    assert await _stored(db_session, student) == (None, None)


async def test_the_old_accept_route_is_gone(db_session: AsyncSession, client_as: ClientAs) -> None:
    student = await _owing(db_session)

    resp = await client_as(student).post("/api/v1/me/terms/accept")

    assert resp.status_code == 404
    assert await _stored(db_session, student) == (None, None)


# --- POST /bookings is gated -------------------------------------------------------------------


async def test_booking_before_accepting_is_403_terms_not_accepted(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await _owing(db_session)
    client = client_as(student)

    refused = await _book(client, venue)

    assert refused.status_code == 403
    assert refused.json() == {"error_code": "TERMS_NOT_ACCEPTED", "message": TERMS_FIRST}
    assert await _bookings(db_session, student) == 0

    assert (await client.post(ACCEPT, json=ACCEPT_BODY)).status_code == 200
    booked = await _book(client, venue)
    assert booked.status_code == 201, booked.text
    assert await _bookings(db_session, student) == 1


async def test_an_older_acceptance_does_not_count(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session, terms_version="2026-01-01")

    resp = await _book(client_as(student), venue)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert await _bookings(db_session, student) == 0


async def test_an_unverified_student_gets_account_unverified_not_the_terms_error(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await _book(client_as(student), venue)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "ACCOUNT_UNVERIFIED")


async def test_new_rules_published_mid_session_block_the_next_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session)
    client = client_as(student)
    assert (await _book(client, venue, 9)).status_code == 201

    # The rules change (a new version, as if another had been accepted before): the session
    # cookie is unchanged.
    await db_session.execute(
        text("UPDATE users SET terms_version = '2026-01-01' WHERE id = :id"), {"id": student.id}
    )
    other_court = await _court(db_session)

    resp = await _book(client, other_court, 10)
    assert (resp.status_code, resp.json()["error_code"]) == (403, "TERMS_NOT_ACCEPTED")
    assert await _bookings(db_session, student) == 1


async def test_an_approval_neither_asks_nor_clears_end_to_end(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)  # accepted before its photos
    student_client = client_as(student)
    url = f"/api/v1/admin/users/{student.id}/status"
    assert (await _me(student_client))["terms"]["must_accept"] is False
    accepted_before = (await _stored(db_session, student))[0]

    approve = await client_as(admin).patch(url, json={"status": "APPROVED"})
    assert approve.status_code == 200, approve.text
    # Approved: no rules page after the approval, and they book straight away.
    assert (await _me(student_client))["terms"]["must_accept"] is False
    assert (await _stored(db_session, student))[0] == accepted_before
    court = await _court(db_session)
    assert (await _book(student_client, court)).status_code == 201

    # Access stopped: sending new photos starts with the rules again.
    stop = await client_as(admin).patch(
        url, json={"status": "REVOKED", "reason": "Stopped for this test."}
    )
    assert stop.status_code == 200, stop.text
    assert (await _me(student_client))["terms"]["must_accept"] is True
    # Approved again by the office: no new acceptance needed (they accepted before the photos).
    again = await client_as(admin).patch(
        url, json={"status": "APPROVED", "expected_status": "REVOKED"}
    )
    assert again.status_code == 200, again.text
    assert (await _me(student_client))["terms"]["must_accept"] is False
    assert (await _stored(db_session, student))[0] == accepted_before
