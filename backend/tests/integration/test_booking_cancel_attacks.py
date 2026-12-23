"""Attacks on ``POST /api/v1/bookings/{id}/cancel`` (#52): hostile bodies and ids, CSRF, check
order, IST edges, repeats, shared courts and what a cancel must never write.

Default settings: hours 08:00-20:00, 60-minute slots, walk-in cutoff 15, self-cancel cutoff 30.
The frozen day is Monday 14 Dec 2026 (IST).
"""

import json
import uuid
from datetime import datetime

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, User, Venue
from app.models.enums import BookingStatus
from tests.conftest import ClientAs, FreezeTime
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db


def at(h: int, m: int = 0, s: int = 0, *, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, s, tzinfo=IST)


def url(booking: Booking | uuid.UUID | str) -> str:
    key = booking.id if isinstance(booking, Booking) else booking
    return f"/api/v1/bookings/{key}/cancel"


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def court(session: AsyncSession, capacity: int = 1) -> Venue:
    return await make_venue(session, await make_sport(session), capacity=capacity)


def error(resp: httpx.Response, status: int, code: str) -> None:
    assert resp.status_code == status, resp.text
    assert resp.json()["error_code"] == code


async def _status(session: AsyncSession, booking: Booking) -> tuple[BookingStatus, str | None]:
    row = await session.get(Booking, booking.id, populate_existing=True)
    assert row is not None
    return row.status, row.cancellation_reason


async def _open_booking(session: AsyncSession, frozen_time: FreezeTime) -> tuple[Booking, User]:
    """A 17:00 booking made at 06:00 and its student; now is 07:00, well inside the cutoff."""
    frozen_time(at(7))
    venue = await court(session)
    student = await make_student(session)
    return await make_booking(session, student, venue, at(17), created_at=at(6)), student


# --- The reason: plain text, like every other reason the office reads (E2) -----------------


@pytest.mark.parametrize(
    ("sent", "stored"),
    [
        ("a\x00b", "ab"),  # PostgreSQL text cannot hold NUL: removed, never a 500
        ("  \x07Bell\x1b  ", "Bell"),  # other control characters are removed too
        ("Sick\n\ntoday\tsorry", "Sick today sorry"),  # line breaks and tabs become one space
        ("‮evil‬ reason", "evil reason"),  # direction overrides are removed
        ("​​Can't come​", "Can't come"),  # invisible ends are trimmed
        ("ક્‍ષ", "ક્‍ષ"),  # a joiner inside is kept
        ("​‍⁠", None),  # nothing visible: stored as null, like a blank reason
        ("\t\n ", None),
    ],
)
async def test_reason_is_cleaned_like_staff_reasons(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    sent: str,
    stored: str | None,
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    resp = await client_as(student).post(url(booking), json={"reason": sent})
    assert resp.status_code == 200, resp.text
    assert resp.json()["cancellation_reason"] == stored
    assert await _status(db_session, booking) == (BookingStatus.CANCELLED_BY_USER, stored)


async def test_a_lone_surrogate_is_a_validation_error_not_a_500(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    resp = await client_as(student).post(
        url(booking),
        content=b'{"reason": "ok \\ud800 then"}',
        headers={"Content-Type": "application/json"},
    )
    error(resp, 422, "VALIDATION_ERROR")
    assert await _status(db_session, booking) == (BookingStatus.CONFIRMED, None)


async def test_reason_length_is_counted_after_cleaning(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    client = client_as(student)
    error(await client.post(url(booking), json={"reason": "x" * 201}), 422, "VALIDATION_ERROR")
    error(await client.post(url(booking), json={"reason": "y" * 10**6}), 422, "VALIDATION_ERROR")
    padded = "  ​" + "z" * 200 + "\n‮  "
    resp = await client.post(url(booking), json={"reason": padded})
    assert resp.status_code == 200, resp.text
    assert resp.json()["cancellation_reason"] == "z" * 200


@pytest.mark.parametrize(
    "body",
    [
        {"reason": 5},
        {"reason": True},
        {"reason": ["Sick"]},
        {"reason": {"text": "Sick"}},
        {"reason": "Sick", "status": "CONFIRMED"},  # no other field, ever
        {"user_id": str(uuid.uuid4())},
        [],
        "Sick",
        7,
    ],
)
async def test_bad_bodies_are_422_and_change_nothing(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, body: object
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    error(await client_as(student).post(url(booking), json=body), 422, "VALIDATION_ERROR")
    assert await _status(db_session, booking) == (BookingStatus.CONFIRMED, None)


@pytest.mark.parametrize(
    "kwargs",
    [
        {},  # no body at all (the SPA sends {})
        {"json": {}},
        {"json": None},  # JSON null
        {"json": {"reason": None}},
        {"content": b"", "headers": {"Content-Type": "application/json"}},
    ],
)
async def test_bodies_without_a_reason_cancel(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    kwargs: dict[str, object],
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    resp = await client_as(student).post(url(booking), **kwargs)  # type: ignore[arg-type]
    assert resp.status_code == 200, resp.text
    assert resp.json()["cancellation_reason"] is None


async def test_malformed_json_is_422(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    resp = await client_as(student).post(
        url(booking), content=b'{"reason": ', headers={"Content-Type": "application/json"}
    )
    error(resp, 422, "VALIDATION_ERROR")
    assert await _status(db_session, booking) == (BookingStatus.CONFIRMED, None)


# --- Ids --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "key", ["not-a-uuid", "1", "00000000-0000-0000-0000-00000000000g", "%00", "' OR 1=1 --"]
)
async def test_malformed_ids_are_422(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, key: str
) -> None:
    _, student = await _open_booking(db_session, frozen_time)
    error(await client_as(student).post(url(key)), 422, "VALIDATION_ERROR")


async def test_the_nil_uuid_is_404(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    _, student = await _open_booking(db_session, frozen_time)
    error(await client_as(student).post(url(uuid.UUID(int=0))), 404, "NOT_FOUND")


async def test_an_upper_case_id_is_the_same_booking(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    resp = await client_as(student).post(url(str(booking.id).upper()))
    assert resp.status_code == 200, resp.text
    assert resp.json()["id"] == str(booking.id)


# --- Order of checks, CSRF, signed out ----------------------------------------------------------


async def test_feature_flag_is_checked_before_the_row_so_ids_cannot_be_probed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, _ = await _open_booking(db_session, frozen_time)
    await make_settings(db_session, enable_self_cancellation=False)
    intruder = await make_student(db_session)
    # Someone else's booking and a missing one answer the same while cancelling is off.
    error(await client_as(intruder).post(url(booking)), 403, "FEATURE_DISABLED")
    error(await client_as(intruder).post(url(uuid.uuid4())), 403, "FEATURE_DISABLED")
    assert await _status(db_session, booking) == (BookingStatus.CONFIRMED, None)


async def test_without_the_csrf_header_nothing_changes(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    client = client_as(student)
    del client.headers["X-CSRF-Token"]
    error(await client.post(url(booking)), 403, "CSRF_FAILED")
    client.headers["X-CSRF-Token"] = "forged.token"
    error(await client.post(url(booking)), 403, "CSRF_FAILED")
    assert await _status(db_session, booking) == (BookingStatus.CONFIRMED, None)


async def test_signed_out_is_401_and_a_foreign_origin_403(
    db_session: AsyncSession,
    client: httpx.AsyncClient,
    frozen_time: FreezeTime,
    test_config: AppConfig,
) -> None:
    booking, _ = await _open_booking(db_session, frozen_time)
    error(await client.post(url(booking)), 403, "CSRF_FAILED")  # no Origin at all
    origin = {"Origin": test_config.CORS_ORIGINS[0]}
    error(await client.post(url(booking), headers=origin), 401, "UNAUTHENTICATED")
    evil = {"Origin": "https://evil.example"}
    error(await client.post(url(booking), headers=evil), 403, "CSRF_FAILED")
    assert await _status(db_session, booking) == (BookingStatus.CONFIRMED, None)


# --- Repeats and what a cancel writes ---------------------------------------------------------


async def test_a_second_cancel_succeeds_but_keeps_the_first_reason(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """The repeat is the first cancel's success again: a new reason in it changes nothing."""
    booking, student = await _open_booking(db_session, frozen_time)
    client = client_as(student)
    assert (await client.post(url(booking), json={"reason": "First"})).status_code == 200
    again = await client.post(url(booking), json={"reason": "Second"})
    assert again.status_code == 200, again.text
    assert again.json()["cancellation_reason"] == "First"
    assert await _status(db_session, booking) == (BookingStatus.CANCELLED_BY_USER, "First")


async def test_a_double_tap_storm_cancels_once_and_never_moves_the_stamp(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    client = client_as(student)
    first = await client.post(url(booking), json={"reason": "First"})
    assert first.status_code == 200, first.text
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None
    stamp = row.cancelled_at
    frozen_time(at(7, 1))
    for body in ({}, {"reason": "Again"}, {"reason": None}, {"reason": "x" * 200}):
        resp = await client.post(url(booking), json=body)
        assert resp.status_code == 200, resp.text
        assert resp.json() == first.json()
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None
    assert (row.status, row.cancellation_reason, row.cancelled_at) == (
        BookingStatus.CANCELLED_BY_USER,
        "First",
        stamp,
    )


async def test_a_staff_members_second_self_cancel_writes_no_second_audit_row(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Staff cancel their own bookings here too (ADR-017): the repeat succeeds and audits
    nothing."""
    frozen_time(at(7))
    venue = await court(db_session)
    staff = await make_staff(db_session)
    booking = await make_booking(db_session, staff, venue, at(17), created_at=at(6))
    client = client_as(staff)
    assert (await client.post(url(booking))).status_code == 200
    assert (await client.post(url(booking))).status_code == 200
    audits = await db_session.scalar(select(func.count()).select_from(AuditLog))
    assert audits == 1


async def test_a_repeat_still_validates_its_body_first(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A hostile body is refused even when the booking is already cancelled: the success is
    not a way around validation."""
    booking, student = await _open_booking(db_session, frozen_time)
    client = client_as(student)
    assert (await client.post(url(booking), json={"reason": "First"})).status_code == 200
    error(await client.post(url(booking), json={"reason": "x" * 201}), 422, "VALIDATION_ERROR")
    error(await client.post(url(booking), json={"other": 1}), 422, "VALIDATION_ERROR")
    assert await _status(db_session, booking) == (BookingStatus.CANCELLED_BY_USER, "First")


async def test_a_repeat_never_turns_a_staff_cancel_into_the_students(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Staff cancelled it before the student's tap landed: 409, and the staff reason stays (the
    student never sees a success for a cancel that was not theirs)."""
    booking, student = await _open_booking(db_session, frozen_time)
    staff = await make_staff(db_session)
    override = await client_as(staff).post(
        f"/api/v1/admin/bookings/{booking.id}/override",
        json={"action": "CANCEL", "reason": "Court lights not working"},
    )
    assert override.status_code == 200, override.text
    client = client_as(student)
    for body in ({}, {"reason": "Mine"}):
        error(await client.post(url(booking), json=body), 409, "BOOKING_ALREADY_CANCELLED")
    assert await _status(db_session, booking) == (
        BookingStatus.CANCELLED_BY_ADMIN,
        "Court lights not working",
    )
    # Only the staff cancel wrote: one audit row, one email to the student.
    assert await db_session.scalar(select(func.count()).select_from(AuditLog)) == 1
    assert await db_session.scalar(select(func.count()).select_from(EmailOutbox)) == 1


@pytest.mark.parametrize(
    "status", [BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN]
)
async def test_already_cancelled_never_leaks_through_someone_elses_or_a_random_id(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    status: BookingStatus,
) -> None:
    """A cancelled booking of another student answers exactly like a missing id: 404."""
    frozen_time(at(7))
    venue = await court(db_session)
    owner = await make_student(db_session)
    booking = await make_booking(db_session, owner, venue, at(17), status=status, created_at=at(6))
    intruder = client_as(await make_student(db_session))
    theirs = await intruder.post(url(booking))
    missing = await intruder.post(url(uuid.uuid4()))
    error(theirs, 404, "NOT_FOUND")
    error(missing, 404, "NOT_FOUND")
    assert theirs.json() == missing.json()


async def test_cancelling_off_hides_already_cancelled_too(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    client = client_as(student)
    assert (await client.post(url(booking))).status_code == 200
    await make_settings(db_session, enable_self_cancellation=False)
    error(await client.post(url(booking)), 403, "FEATURE_DISABLED")


async def test_a_cancel_writes_no_audit_row_and_no_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    booking, student = await _open_booking(db_session, frozen_time)
    resp = await client_as(student).post(url(booking), json={"reason": "Exam"})
    assert resp.status_code == 200, resp.text
    assert resp.headers["Cache-Control"] == "no-store"
    assert await db_session.scalar(select(func.count()).select_from(AuditLog)) == 0
    assert await db_session.scalar(select(func.count()).select_from(EmailOutbox)) == 0


# --- Shared courts (capacity > 1) and bookings kept from older hours -------------------------


async def test_on_a_shared_court_only_that_spot_is_freed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(at(7))
    venue = await court(db_session, capacity=3)
    students = [await make_student(db_session) for _ in range(3)]
    bookings = [
        await make_booking(db_session, s, venue, at(17), created_at=at(6)) for s in students
    ]
    resp = await client_as(students[1]).post(url(bookings[1]))
    assert resp.status_code == 200, resp.text
    assert resp.json()["booked_count"] == 2
    assert resp.json()["capacity"] == 3
    assert [(await _status(db_session, b))[0] for b in bookings] == [
        BookingStatus.CONFIRMED,
        BookingStatus.CANCELLED_BY_USER,
        BookingStatus.CONFIRMED,
    ]


async def test_a_booking_kept_from_older_hours_can_still_be_cancelled(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Hours changed mid-day (#190): a 17:30-18:30 booking no longer matches a slot."""
    frozen_time(at(7))
    venue = await court(db_session, capacity=2)
    student = await make_student(db_session)
    kept = await make_booking(
        db_session, student, venue, at(17, 30), end=at(18, 30), created_at=at(6)
    )
    await make_booking(db_session, await make_student(db_session), venue, at(18), created_at=at(6))
    resp = await client_as(student).post(url(kept))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["cancel_until"] == "2026-12-14T17:00:00+05:30"
    assert body["booked_count"] == 1  # the 18:00 booking still overlaps the kept time


# --- IST edges ------------------------------------------------------------------------------------


async def test_a_cutoff_that_crosses_midnight_uses_ist(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """08:00 on the 15th with a 600-minute cutoff closes at 22:00 IST on the 14th (16:30 UTC)."""
    await make_settings(db_session, self_cancel_cutoff_mins=600)
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(8, day=15), created_at=at(6))
    client = client_as(student)
    frozen_time(at(22, 0, 1))
    resp = await client.post(url(booking))
    error(resp, 400, "CANCELLATION_WINDOW_CLOSED")
    frozen_time(at(22))
    resp = await client.post(url(booking))
    assert resp.status_code == 200, resp.text
    assert resp.json()["cancel_until"] == "2026-12-14T22:00:00+05:30"


async def test_just_after_ist_midnight_a_morning_booking_can_be_cancelled(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """00:30 IST on the 15th is still the 14th in UTC; the cutoff is compared as instants."""
    frozen_time(at(23))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(8, day=15), created_at=at(23))
    frozen_time(datetime.fromisoformat("2026-12-14T19:00:00+00:00"))
    resp = await client_as(student).post(url(booking))
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["cancel_until"] == "2026-12-15T07:30:00+05:30"
    assert body["undo_until"] == "2026-12-14T23:03:00+05:30"
    assert body["booking_date"] == "2026-12-15"


async def test_the_largest_cutoff_leaves_only_the_grace_window(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session, self_cancel_cutoff_mins=1440)
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(7))
    client = client_as(student)
    frozen_time(at(7, 3, 1))
    error(await client.post(url(booking)), 400, "CANCELLATION_WINDOW_CLOSED")
    frozen_time(at(7, 3))
    resp = await client.post(url(booking))
    assert resp.status_code == 200, resp.text
    assert resp.json()["cancel_until"] == "2026-12-13T17:00:00+05:30"


async def test_exactly_at_the_end_the_grace_window_is_closed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A slot is over at its end, even with walk-in cut-off 0 (#212)."""
    await make_settings(db_session, walk_in_cutoff_mins=0)
    frozen_time(at(17, 59))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(17, 59))
    frozen_time(at(18))
    error(await client_as(student).post(url(booking)), 400, "CANCELLATION_WINDOW_CLOSED")


def test_json_reason_round_trips() -> None:
    """Sanity check for the hand-written lone-surrogate body above."""
    assert json.loads('{"reason": "ok \\ud800 then"}')["reason"] == "ok \ud800 then"
