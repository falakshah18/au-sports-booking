"""Block preemption (#58): a block cancels every overlapping booking, one email per student."""

from datetime import datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import Booking, EmailOutbox
from app.models.enums import BookingStatus
from app.services.blocks_preemption import (
    PreemptionResult,
    find_affected_bookings,
    lock_venues,
    preempt,
    students_notified_by_block,
)
from tests.factories import make_block, make_booking, make_settings, make_student, make_venue

pytestmark = pytest.mark.db

REASON = "Inter-college practice"


def at(hhmm: str, day: int = 14) -> datetime:
    hours, minutes = (int(part) for part in hhmm.split(":"))
    return datetime(2026, 12, day, hours, minutes, tzinfo=IST)


NOW = at("08:00")


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def _run(
    db: AsyncSession, court_ids: list[int], start: datetime, end: datetime, now: datetime = NOW
) -> PreemptionResult:
    await lock_venues(db, court_ids)
    return await preempt(db, intervals=[(start, end)], venue_ids=court_ids, reason=REASON, now=now)


async def _emails(db: AsyncSession) -> list[EmailOutbox]:
    return list((await db.scalars(select(EmailOutbox))).all())


async def test_shared_court_cancels_every_spot_with_one_email_per_student(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session, capacity=4)
    students = [await make_student(db_session) for _ in range(3)]
    bookings = [await make_booking(db_session, s, court, at("16:00")) for s in students]

    result = await _run(db_session, [court.id], at("16:00"), at("17:00"))

    assert result.affected_bookings_count == 3
    assert result.affected_students_count == 3
    assert result.affected_dates == [at("16:00").date()]
    assert sorted(result.cancelled_booking_ids) == sorted(b.id for b in bookings)
    for booking in bookings:
        await db_session.refresh(booking)
        assert booking.status is BookingStatus.CANCELLED_BY_ADMIN
        assert booking.cancellation_reason == REASON
    emails = await _emails(db_session)
    assert sorted(e.to_email for e in emails) == sorted(s.email for s in students)
    assert all(e.payload["reason"] == REASON and e.payload["cause"] == "BLOCK" for e in emails)


async def test_student_with_two_bookings_gets_one_email_listing_both(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, court, at("16:00", 14))
    await make_booking(db_session, student, court, at("16:00", 15))

    result = await _run(db_session, [court.id], at("15:00", 14), at("18:00", 15))

    assert result.affected_bookings_count == 2
    assert result.affected_students_count == 1
    assert len(result.affected_dates) == 2
    (email,) = await _emails(db_session)
    assert len(email.payload["bookings"]) == 2


async def test_in_progress_and_partial_overlap_are_cancelled_ended_is_not(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    running, inside, ended = [await make_student(db_session) for _ in range(3)]
    b_running = await make_booking(db_session, running, court, at("16:00"))
    b_inside = await make_booking(db_session, inside, court, at("18:00"))
    b_ended = await make_booking(db_session, ended, court, at("14:00"))

    result = await _run(db_session, [court.id], at("14:00"), at("19:00"), now=at("16:20"))
    assert set(result.cancelled_booking_ids) == {b_running.id, b_inside.id}
    await db_session.refresh(b_ended)
    assert b_ended.status is BookingStatus.CONFIRMED

    # Block 16:15-16:45 inside a 16:00-17:00 booking.
    other = await make_student(db_session)
    court2 = await make_venue(db_session)
    partial = await make_booking(db_session, other, court2, at("16:00", 16))
    result = await _run(db_session, [court2.id], at("16:15", 16), at("16:45", 16))
    assert result.cancelled_booking_ids == [partial.id]


async def test_touching_ranges_do_not_overlap(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, court, at("16:00"))
    result = await _run(db_session, [court.id], at("17:00"), at("18:00"))
    assert result.affected_bookings_count == 0
    assert await _emails(db_session) == []


async def test_other_statuses_and_courts_are_untouched(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    other_court = await make_venue(db_session)
    students = [await make_student(db_session) for _ in range(4)]
    no_show = await make_booking(
        db_session, students[0], court, at("16:00"), status=BookingStatus.NO_SHOW
    )
    by_user = await make_booking(
        db_session,
        students[1],
        court,
        at("16:00"),
        status=BookingStatus.CANCELLED_BY_USER,
    )
    elsewhere = await make_booking(db_session, students[2], other_court, at("16:00"))

    result = await _run(db_session, [court.id], at("16:00"), at("17:00"))

    assert result.affected_bookings_count == 0
    assert await _emails(db_session) == []
    for booking, expected in (
        (no_show, BookingStatus.NO_SHOW),
        (by_user, BookingStatus.CANCELLED_BY_USER),
        (elsewhere, BookingStatus.CONFIRMED),
    ):
        await db_session.refresh(booking)
        assert booking.status is expected


async def test_second_run_is_a_no_op(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, court, at("16:00"))
    await _run(db_session, [court.id], at("16:00"), at("17:00"))

    again = await _run(db_session, [court.id], at("16:00"), at("17:00"))

    assert again.cancelled_booking_ids == []
    assert len(await _emails(db_session)) == 1


async def test_quota_is_restored(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, court, at("16:00"))
    await _run(db_session, [court.id], at("16:00"), at("17:00"))
    rows = await db_session.scalars(
        select(Booking.id).where(
            Booking.user_id == student.id,
            Booking.status.in_((BookingStatus.CONFIRMED, BookingStatus.NO_SHOW)),
        )
    )
    assert booking.id not in rows.all()


async def test_preview_reads_without_changing_anything(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, court, at("16:00"))

    found = await find_affected_bookings(
        db_session, [court.id], [(at("16:30"), at("17:30"))], at("16:20")
    )

    assert [b.id for b in found] == [booking.id]
    assert found[0].user.email == student.email
    await db_session.refresh(booking)
    assert booking.status is BookingStatus.CONFIRMED
    assert await _emails(db_session) == []


async def test_find_rejects_naive_or_empty_intervals(db_session: AsyncSession) -> None:
    with pytest.raises(ValueError, match="timezone-aware"):
        await find_affected_bookings(
            db_session,
            [1],
            [(datetime(2026, 12, 14, 9), at("10:00"))],  # noqa: DTZ001
            NOW,
        )
    with pytest.raises(ValueError, match="before"):
        await find_affected_bookings(db_session, [1], [(at("10:00"), at("10:00"))], NOW)


async def test_students_notified_by_block(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    s1, s2 = await make_student(db_session), await make_student(db_session)
    await make_booking(db_session, s1, court, at("16:00", 14))
    await make_booking(db_session, s1, court, at("17:00", 14))
    await make_booking(db_session, s2, court, at("17:00", 14))
    block = await make_block(db_session, court, at("16:00"), at("18:00"), reason=REASON)
    untouched = await make_block(db_session, court, at("16:00", 20), at("18:00", 20))
    await _run(db_session, [court.id], at("16:00"), at("18:00"))

    counts = await students_notified_by_block(db_session, [block.id, untouched.id])

    assert counts == {block.id: 2, untouched.id: 0}
    assert await students_notified_by_block(db_session, []) == {}


async def test_failure_after_preempt_rolls_everything_back(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, court, at("16:00"))
    await db_session.commit()
    booking_id = booking.id

    await _run(db_session, [court.id], at("16:00"), at("17:00"))
    await db_session.rollback()  # the caller's later step failed

    row = await db_session.get(Booking, booking_id, populate_existing=True)
    assert row is not None and row.status is BookingStatus.CONFIRMED
    assert await _emails(db_session) == []
