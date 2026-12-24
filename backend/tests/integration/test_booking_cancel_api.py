"""``POST /api/v1/bookings/{id}/cancel`` (#52) against PostgreSQL with a frozen clock.

Default settings: hours 08:00-20:00, 60-minute slots, walk-in cutoff 15, self-cancel cutoff 30,
quota 1 per sport. The staff-race acceptance test needs the override endpoint (#56/#57).
"""

import uuid
from datetime import datetime

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Venue
from app.models.enums import AuditAction, BookingStatus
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


def at(h: int, m: int = 0, s: int = 0) -> datetime:
    return datetime(2026, 12, 14, h, m, s, tzinfo=IST)


def url(booking: Booking) -> str:
    return f"/api/v1/bookings/{booking.id}/cancel"


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    # Freeze early in the day before any client is made: a session token issued at the real
    # time would otherwise be "issued in the future" once a test moves the clock back to 16:44.
    frozen_time(at(6))
    await make_settings(db_session)


async def court(session: AsyncSession, capacity: int = 1) -> Venue:
    return await make_venue(session, await make_sport(session), capacity=capacity)


def error(resp: httpx.Response, status: int, code: str) -> None:
    assert resp.status_code == status, resp.text
    assert resp.json()["error_code"] == code


async def test_grace_window_is_inclusive_of_three_minutes(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    # Booked 16:41:00 for 17:00: the cutoff (16:30) is long gone, only the grace applies.
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(16, 41))
    client = client_as(student)

    frozen_time(at(16, 44, 1))
    error(await client.post(url(booking)), 400, "CANCELLATION_WINDOW_CLOSED")
    frozen_time(at(16, 44))
    resp = await client.post(url(booking), json={"reason": "  Can't make it  "})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "CANCELLED_BY_USER"
    assert body["cancellation_reason"] == "Can't make it"
    assert body["can_cancel"] is False
    assert body["booked_count"] == 0
    assert body["undo_until"] == "2026-12-14T16:44:00+05:30"
    assert body["cancel_until"] == "2026-12-14T16:30:00+05:30"


async def test_cutoff_boundary(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(10))
    client = client_as(student)
    frozen_time(at(16, 30, 1))
    error(await client.post(url(booking)), 400, "CANCELLATION_WINDOW_CLOSED")
    frozen_time(at(16, 30))
    assert (await client.post(url(booking))).status_code == 200


async def test_cutoff_zero_means_strictly_before_start(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session, self_cancel_cutoff_mins=0)
    venue = await court(db_session, capacity=2)
    student = await make_student(db_session)
    other = await make_student(db_session)
    early = await make_booking(db_session, student, venue, at(17), created_at=at(10))
    late = await make_booking(db_session, other, venue, at(17), created_at=at(10))
    frozen_time(at(16, 59))
    assert (await client_as(student).post(url(early))).status_code == 200
    frozen_time(at(17))
    error(await client_as(other).post(url(late)), 400, "CANCELLATION_WINDOW_CLOSED")


async def test_walk_in_undo_frees_spot_and_restores_quota(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(17, 5))
    client = client_as(student)
    frozen_time(at(17, 8, 1))
    error(await client.post(url(booking)), 400, "CANCELLATION_WINDOW_CLOSED")
    frozen_time(at(17, 7))
    assert (await client.post(url(booking))).status_code == 200

    # The spot is free (walk-in cutoff 15 -> bookable until 17:45) and the quota is back.
    slots = await client.get(
        "/api/v1/slots", params={"sport_id": venue.sport_id, "date": "2026-12-14"}
    )
    slot = next(
        s for s in slots.json()["venues"][0]["slots"] if s["start"].startswith("2026-12-14T17")
    )
    assert slot["spots_left"] == 1
    assert slot["state"] == "open"
    again = await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(17).isoformat(),
            "end_time": at(18).isoformat(),
            "companions": 0,
        },
    )
    assert again.status_code == 201, again.text
    assert again.json()["spot_no"] == 1


async def test_undo_until_is_clamped_to_end_time(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session, walk_in_cutoff_mins=0)
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(17, 58, 30))
    frozen_time(at(17, 59))
    resp = await client_as(student).post(url(booking))
    assert resp.status_code == 200, resp.text
    assert resp.json()["undo_until"] == "2026-12-14T18:00:00+05:30"


async def test_feature_disabled_even_inside_grace(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session, enable_self_cancellation=False)
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(16, 59))
    frozen_time(at(17, 0, 30))
    error(await client_as(student).post(url(booking)), 403, "FEATURE_DISABLED")
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None and row.status is BookingStatus.CONFIRMED


async def test_cancel_window_fields_in_booking_response(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    resp = await client_as(student).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(9).isoformat(),
            "end_time": at(10).isoformat(),
            "companions": 0,
        },
    )
    body = resp.json()
    assert body["cancel_until"] == "2026-12-14T08:30:00+05:30"
    assert body["undo_until"] == "2026-12-14T07:03:00+05:30"
    assert body["can_cancel"] is True

    await make_settings(db_session, enable_self_cancellation=False)
    other = await make_student(db_session)
    resp = await client_as(other).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(11).isoformat(),
            "end_time": at(12).isoformat(),
            "companions": 0,
        },
    )
    body = resp.json()
    assert (body["cancel_until"], body["undo_until"], body["can_cancel"]) == (None, None, False)


async def test_other_students_booking_is_404_and_unchanged(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(at(7))
    venue = await court(db_session)
    owner = await make_student(db_session)
    intruder = await make_student(db_session)
    booking = await make_booking(db_session, owner, venue, at(17), created_at=at(6))
    error(await client_as(intruder).post(url(booking)), 404, "NOT_FOUND")
    error(
        await client_as(intruder).post(f"/api/v1/bookings/{uuid.uuid4()}/cancel"),
        404,
        "NOT_FOUND",
    )
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None and row.status is BookingStatus.CONFIRMED


async def test_staff_cannot_cancel_a_students_booking_here(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Staff may cancel only their own bookings here (ADR-017); a student's booking is someone
    else's: ``404``, as for another student. Staff cancel it with a reason on Today instead."""
    frozen_time(at(7))
    venue = await court(db_session)
    owner = await make_student(db_session)
    booking = await make_booking(db_session, owner, venue, at(17), created_at=at(6))
    staff = await make_staff(db_session)
    error(await client_as(staff).post(url(booking)), 404, "NOT_FOUND")
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None and row.status is BookingStatus.CONFIRMED


ALREADY_CANCELLED = "This booking is already cancelled."


async def test_a_booking_staff_cancelled_is_409_already_cancelled(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Not "too late to cancel" (a stale second tab): staff cancelled it, so the student did not,
    and it stays as staff left it."""
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(
        db_session,
        student,
        venue,
        at(17),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        created_at=at(6),
    )
    before = await db_session.get(Booking, booking.id, populate_existing=True)
    assert before is not None
    reason, cancelled_at = before.cancellation_reason, before.cancelled_at

    resp = await client_as(student).post(url(booking), json={"reason": "Second tab"})

    error(resp, 409, "BOOKING_ALREADY_CANCELLED")
    assert resp.json()["message"] == ALREADY_CANCELLED
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None
    assert (row.status, row.cancellation_reason, row.cancelled_at) == (
        BookingStatus.CANCELLED_BY_ADMIN,
        reason,
        cancelled_at,
    )


async def test_a_booking_the_student_already_cancelled_is_200_and_unchanged(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A retry after a lost response, or a second tab: they already cancelled it themselves, so
    the answer is the same success, and the first reason and time stay as they were."""
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(
        db_session,
        student,
        venue,
        at(17),
        status=BookingStatus.CANCELLED_BY_USER,
        created_at=at(6),
    )
    before = await db_session.get(Booking, booking.id, populate_existing=True)
    assert before is not None
    reason, cancelled_at = before.cancellation_reason, before.cancelled_at

    resp = await client_as(student).post(url(booking), json={"reason": "Second tab"})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["id"] == str(booking.id)
    assert body["status"] == "CANCELLED_BY_USER"
    assert body["cancellation_reason"] == reason
    assert body["can_cancel"] is False
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None
    assert (row.status, row.cancellation_reason, row.cancelled_at) == (
        BookingStatus.CANCELLED_BY_USER,
        reason,
        cancelled_at,
    )


async def test_cancelling_twice_gives_the_same_200_both_times(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """The retry of a cancel whose response was lost reads as the success it was."""
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(6))
    client = client_as(student)

    first = await client.post(url(booking), json={"reason": "Can't make it"})
    second = await client.post(url(booking), json={"reason": "Can't make it"})

    assert first.status_code == 200, first.text
    assert second.status_code == 200, second.text
    assert second.json() == first.json()
    assert second.headers["Cache-Control"] == first.headers["Cache-Control"]
    assert first.json()["status"] == "CANCELLED_BY_USER"
    assert first.json()["cancellation_reason"] == "Can't make it"


async def test_a_repeated_cancel_writes_no_audit_row_or_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A student's own cancel audits and emails nothing (Rules 6 and 7); the retry neither."""
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(6))
    client = client_as(student)

    for _ in range(3):
        assert (await client.post(url(booking))).status_code == 200

    assert await db_session.scalar(select(func.count()).select_from(AuditLog)) == 0
    assert await db_session.scalar(select(func.count()).select_from(EmailOutbox)) == 0


async def test_a_staff_members_repeated_self_cancel_writes_one_audit_row(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Staff cancel their own bookings here too (ADR-017): one ``BOOKING_STAFF_SELF_CANCELLED``
    row for the cancel, none for its retries, and no email."""
    frozen_time(at(7))
    venue = await court(db_session)
    staff = await make_staff(db_session)
    booking = await make_booking(db_session, staff, venue, at(17), created_at=at(6))
    client = client_as(staff)

    first = await client.post(url(booking))
    retries = [await client.post(url(booking)) for _ in range(2)]

    assert first.status_code == 200, first.text
    assert [r.status_code for r in retries] == [200, 200]
    assert all(r.json() == first.json() for r in retries)
    actions = (await db_session.scalars(select(AuditLog.action_type))).all()
    assert actions == [AuditAction.BOOKING_STAFF_SELF_CANCELLED]
    assert await db_session.scalar(select(func.count()).select_from(EmailOutbox)) == 0


async def test_a_booking_staff_cancelled_is_409_for_the_student(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(6))
    staff = await make_staff(db_session)
    override = await client_as(staff).post(
        f"/api/v1/admin/bookings/{booking.id}/override",
        json={"action": "CANCEL", "reason": "Court lights not working"},
    )
    assert override.status_code == 200, override.text

    resp = await client_as(student).post(url(booking))

    error(resp, 409, "BOOKING_ALREADY_CANCELLED")
    assert resp.json()["message"] == ALREADY_CANCELLED
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None and row.status is BookingStatus.CANCELLED_BY_ADMIN
    assert row.cancellation_reason == "Court lights not working"


async def test_a_confirmed_booking_past_its_cutoff_is_still_400_closed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(10))
    frozen_time(at(16, 45))

    resp = await client_as(student).post(url(booking))

    error(resp, 400, "CANCELLATION_WINDOW_CLOSED")
    assert resp.json()["message"] == "This spot can't be cancelled any more."


async def test_a_staff_cancelled_booking_past_its_cutoff_is_409_not_closed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """The status is checked before the window: "already cancelled" is the true answer."""
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(
        db_session,
        student,
        venue,
        at(17),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        created_at=at(10),
    )
    frozen_time(at(18, 30))  # the game is over too
    error(await client_as(student).post(url(booking)), 409, "BOOKING_ALREADY_CANCELLED")


async def test_a_self_cancelled_booking_past_its_cutoff_is_still_200_not_closed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A retry that arrives after the cutoff (or the game) is still the cancel that worked."""
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(
        db_session,
        student,
        venue,
        at(17),
        status=BookingStatus.CANCELLED_BY_USER,
        created_at=at(10),
    )
    frozen_time(at(18, 30))  # the game is over too
    resp = await client_as(student).post(url(booking))
    assert resp.status_code == 200, resp.text
    assert (resp.json()["status"], resp.json()["can_cancel"]) == ("CANCELLED_BY_USER", False)


@pytest.mark.parametrize(
    "status",
    [BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN],
)
async def test_someone_elses_cancelled_booking_is_still_404(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    status: BookingStatus,
) -> None:
    """The 409 must not tell another student that the id exists or how it ended."""
    frozen_time(at(7))
    venue = await court(db_session)
    owner = await make_student(db_session)
    intruder = await make_student(db_session)
    booking = await make_booking(db_session, owner, venue, at(17), status=status, created_at=at(6))
    resp = await client_as(intruder).post(url(booking))
    error(resp, 404, "NOT_FOUND")
    assert "cancelled" not in resp.json()["message"].lower()


async def test_feature_disabled_is_403_before_already_cancelled(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session, enable_self_cancellation=False)
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(
        db_session,
        student,
        venue,
        at(17),
        status=BookingStatus.CANCELLED_BY_USER,
        created_at=at(6),
    )
    error(await client_as(student).post(url(booking)), 403, "FEATURE_DISABLED")


async def test_a_repeat_after_another_student_took_the_spot_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """The retry must not free the spot again: the student who took it keeps it."""
    frozen_time(at(7))
    venue = await court(db_session, capacity=1)
    first = await make_student(db_session)
    second = await make_student(db_session)
    booking = await make_booking(db_session, first, venue, at(17), created_at=at(6))
    assert (await client_as(first).post(url(booking))).status_code == 200
    taken = await client_as(second).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(17).isoformat(),
            "end_time": at(18).isoformat(),
            "companions": 0,
        },
    )
    assert taken.status_code == 201, taken.text

    again = await client_as(first).post(url(booking))

    assert again.status_code == 200, again.text
    assert again.json()["booked_count"] == 1  # the slot as it is now: the spot is theirs
    row = await db_session.get(Booking, uuid.UUID(taken.json()["id"]), populate_existing=True)
    assert row is not None and row.status is BookingStatus.CONFIRMED


async def test_reason_validation_and_blank_reason(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(at(7))
    venue = await court(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, venue, at(17), created_at=at(6))
    client = client_as(student)
    error(await client.post(url(booking), json={"reason": "x" * 201}), 422, "VALIDATION_ERROR")
    error(await client.post(url(booking), json={"other": 1}), 422, "VALIDATION_ERROR")
    resp = await client.post(url(booking), json={"reason": "   "})
    assert resp.status_code == 200
    assert resp.json()["cancellation_reason"] is None


async def test_freed_spot_number_goes_to_another_student(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(at(7))
    venue = await court(db_session, capacity=2)
    first = await make_student(db_session)
    second = await make_student(db_session)
    third = await make_student(db_session)
    booking = await make_booking(db_session, first, venue, at(17), created_at=at(6))
    await make_booking(db_session, second, venue, at(17), created_at=at(6))
    assert (await client_as(first).post(url(booking))).status_code == 200
    resp = await client_as(third).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(17).isoformat(),
            "end_time": at(18).isoformat(),
            "companions": 0,
        },
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["spot_no"] == booking.spot_no
