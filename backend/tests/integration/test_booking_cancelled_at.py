"""``bookings.cancelled_at`` (migration 0026): every cancel path stamps it, students see the day.

My bookings signs an office cancellation "Sports office, 18 Dec" (au-native SPEC §4.8), so each
way a booking gets cancelled records when: the student's own cancel, a staff cancel, a block, a
sport closure and the shared ``cancel_student_bookings`` (revocation, staff removal, ID photos
deleted, shortened or expired verification). A ``CONFIRMED`` booking, and one cancelled before
0026, has ``null``. The student's response carries the time only, never who cancelled.

Clock: Monday 2026-12-14 07:00 IST; the bookings are on Tuesday 15 December at 10:00.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.db.errors import constraint_name
from app.models import Booking
from app.models.enums import BookingStatus, Role
from app.services.bookings import cancel_student_bookings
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

NOW = datetime(2026, 12, 14, 7, tzinfo=IST)
NOW_JSON = "2026-12-14T07:00:00+05:30"
TUESDAY_10 = datetime(2026, 12, 15, 10, tzinfo=IST)
ME = "/api/v1/me/bookings"
CHECK = "ck_bookings_cancelled_at_only_when_cancelled"

# Exactly BookingOut: nothing names the staff member, block or job that cancelled it.
BOOKING_KEYS = {
    "id",
    "user_id",
    "venue_id",
    "venue_name",
    "sport_id",
    "sport_name",
    "booking_date",
    "start_time",
    "end_time",
    "status",
    "spot_no",
    "player_count",
    "cancellation_reason",
    "cancelled_at",
    "created_at",
    "capacity",
    "booked_count",
    "cancel_until",
    "undo_until",
    "can_cancel",
}


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _mine(client_as: ClientAs, student: Any) -> dict[str, dict[str, Any]]:
    """The student's own bookings from ``GET /me/bookings``, by id."""
    resp = await client_as(student).get(ME)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return {item["id"]: item for item in body["upcoming"] + body["past"]}


async def _stamp(db: AsyncSession, booking: Booking) -> datetime | None:
    await db.refresh(booking)
    return booking.cancelled_at


async def test_confirmed_and_older_cancellations_have_no_cancelled_at(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    court = await make_venue(db_session)
    confirmed = await make_booking(db_session, student, court, TUESDAY_10)
    # Cancelled before migration 0026: nothing recorded when.
    older = await make_booking(
        db_session,
        student,
        court,
        TUESDAY_10 - timedelta(days=3),
        status=BookingStatus.CANCELLED_BY_ADMIN,
    )

    mine = await _mine(client_as, student)

    assert set(mine[str(confirmed.id)]) == BOOKING_KEYS
    assert mine[str(confirmed.id)]["cancelled_at"] is None
    assert mine[str(older.id)]["status"] == "CANCELLED_BY_ADMIN"
    assert mine[str(older.id)]["cancelled_at"] is None


async def test_the_students_own_cancel_stamps_the_time(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, await make_venue(db_session), TUESDAY_10)

    resp = await client_as(student).post(f"/api/v1/bookings/{booking.id}/cancel")

    assert resp.status_code == 200, resp.text
    assert resp.json()["cancelled_at"] == NOW_JSON
    assert await _stamp(db_session, booking) == NOW
    assert (await _mine(client_as, student))[str(booking.id)]["cancelled_at"] == NOW_JSON


async def test_a_staff_cancel_stamps_the_time_and_the_student_sees_only_that(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    admin = await make_staff(db_session, role=Role.ADMIN, full_name="Pooja Desk")
    booking = await make_booking(db_session, student, await make_venue(db_session), TUESDAY_10)

    resp = await client_as(admin).post(
        f"/api/v1/admin/bookings/{booking.id}/override",
        json={"action": "CANCEL", "reason": "Court lights not working"},
    )

    assert resp.status_code == 200, resp.text
    assert await _stamp(db_session, booking) == NOW
    raw = (await client_as(student).get(ME)).text
    item = (await _mine(client_as, student))[str(booking.id)]
    assert set(item) == BOOKING_KEYS
    assert item["status"] == "CANCELLED_BY_ADMIN"
    assert item["cancelled_at"] == NOW_JSON
    # Who cancelled it stays with the office: no staff id, name or email reaches the student.
    for secret in (str(admin.id), "Pooja", admin.email):
        assert secret not in raw


async def test_a_block_stamps_the_bookings_it_cancels(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    court = await make_venue(db_session)
    booking = await make_booking(db_session, student, court, TUESDAY_10)
    admin = await make_staff(db_session, role=Role.ADMIN)

    resp = await client_as(admin).post(
        "/api/v1/admin/blocks",
        json={
            "venue_ids": [court.id],
            "start_time": "10:00",
            "end_time": "11:00",
            "reason": "Team training",
            "dates": ["2026-12-15"],
        },
    )

    assert resp.status_code == 201, resp.text
    assert await _stamp(db_session, booking) == NOW
    item = (await _mine(client_as, student))[str(booking.id)]
    assert set(item) == BOOKING_KEYS  # no cancelled_by_block_id
    assert (item["cancellation_reason"], item["cancelled_at"]) == ("Team training", NOW_JSON)


async def test_closing_a_sport_stamps_its_bookings(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    court = await make_venue(db_session, sport, name="Court 1", capacity=1)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, court, TUESDAY_10)
    super_admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(super_admin).patch(
        f"/api/v1/admin/sports/{sport.id}", json={"is_active": False}
    )

    assert resp.status_code == 200, resp.text
    assert await _stamp(db_session, booking) == NOW
    assert (await _mine(client_as, student))[str(booking.id)]["cancelled_at"] == NOW_JSON


async def test_the_shared_access_loss_cancel_stamps_the_time(db_session: AsyncSession) -> None:
    """Revocation, staff removal, ID-photo deletion and verification expiry all use it."""
    student = await make_student(db_session)
    court = await make_venue(db_session)
    later = await make_booking(db_session, student, court, TUESDAY_10)
    ended = await make_booking(db_session, student, court, NOW - timedelta(hours=2))

    cancelled = await cancel_student_bookings(
        db_session, student, after=NOW, reason="Your access was stopped by the sports office."
    )

    assert [b.id for b in cancelled] == [later.id]
    assert await _stamp(db_session, later) == NOW
    assert await _stamp(db_session, ended) is None  # not cancelled: left alone


async def test_a_confirmed_booking_cannot_carry_a_cancellation_time(
    db_session: AsyncSession,
) -> None:
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, await make_venue(db_session), TUESDAY_10)

    with pytest.raises(IntegrityError) as excinfo:
        async with db_session.begin_nested():
            await db_session.execute(
                update(Booking)
                .where(Booking.id == booking.id)
                .values(cancelled_at=datetime(2026, 12, 14, 1, tzinfo=UTC))
            )

    assert constraint_name(excinfo.value) == CHECK


async def test_the_time_is_given_in_ist_so_the_sign_off_names_the_ist_day(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """My bookings signs it "Sports Office, <day>" from ``cancelled_at``: a cancellation at 01:30
    IST on 15 Dec is still 14 Dec in UTC, and must read as 15 Dec."""
    student = await make_student(db_session)
    admin = await make_staff(db_session, role=Role.ADMIN)
    booking = await make_booking(db_session, student, await make_venue(db_session), TUESDAY_10)
    frozen_time("2026-12-14T20:00:00+00:00")

    resp = await client_as(admin).post(
        f"/api/v1/admin/bookings/{booking.id}/override",
        json={"action": "CANCEL", "reason": "Court lights not working"},
    )

    assert resp.status_code == 200, resp.text
    item = (await _mine(client_as, student))[str(booking.id)]
    assert item["cancelled_at"] == "2026-12-15T01:30:00+05:30"


async def test_a_second_cancel_never_moves_the_first_stamp(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """A repeated cancel (double tap, retry after a lost response) is the same success: it
    answers with the first time and never stamps a second one."""
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, await make_venue(db_session), TUESDAY_10)
    client = client_as(student)
    first = await client.post(f"/api/v1/bookings/{booking.id}/cancel")
    assert first.status_code == 200, first.text
    clock = frozen_time(NOW + timedelta(minutes=5))

    again = await client.post(f"/api/v1/bookings/{booking.id}/cancel")

    clock.stop()
    assert again.status_code == 200, again.text
    assert again.json()["cancelled_at"] == first.json()["cancelled_at"]
    assert await _stamp(db_session, booking) == NOW
