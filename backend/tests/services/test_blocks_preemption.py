"""Block preemption (#58): a block cancels every overlapping booking, one email per student."""

from collections.abc import Sequence
from datetime import datetime

import pytest
from sqlalchemy import delete, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.db.errors import constraint_name
from app.models import AdminBlock, Booking, EmailOutbox
from app.models.enums import BookingStatus
from app.models.sport import Venue
from app.services.blocks_preemption import (
    Interval,
    PreemptionResult,
    find_affected_bookings,
    lock_venues,
    preempt,
    students_notified_by_block,
    students_notified_by_block_groups,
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


async def _preempt(
    db: AsyncSession,
    court_ids: Sequence[int],
    intervals: Sequence[Interval],
    now: datetime = NOW,
    reason: str = REASON,
) -> PreemptionResult:
    await lock_venues(db, court_ids)
    return await preempt(db, intervals=intervals, venue_ids=court_ids, reason=reason, now=now)


async def _save_blocks(
    db: AsyncSession,
    courts: Sequence[Venue],
    intervals: Sequence[Interval],
    now: datetime = NOW,
    reason: str = REASON,
) -> tuple[list[AdminBlock], PreemptionResult]:
    """What block create (#64) does: lock the courts, write one row per court and interval,
    then preempt, all in one transaction."""
    court_ids = sorted(c.id for c in courts)
    await lock_venues(db, court_ids)
    blocks = [
        await make_block(db, court, start, end, reason=reason)
        for court in courts
        for start, end in intervals
    ]
    result = await preempt(db, intervals=intervals, venue_ids=court_ids, reason=reason, now=now)
    return blocks, result


async def _run(
    db: AsyncSession, court_ids: list[int], start: datetime, end: datetime, now: datetime = NOW
) -> PreemptionResult:
    courts = [await db.get_one(Venue, court_id) for court_id in court_ids]
    _, result = await _save_blocks(db, courts, [(start, end)], now)
    return result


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

    _, result = await _save_blocks(
        db_session,
        [court],
        [(at("15:00", 14), at("18:00", 14)), (at("15:00", 15), at("18:00", 15))],
    )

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

    again = await _preempt(db_session, [court.id], [(at("16:00"), at("17:00"))])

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
    untouched = await make_block(db_session, court, at("16:00", 20), at("18:00", 20))
    (block,), _ = await _save_blocks(db_session, [court], [(at("16:00"), at("18:00"))])

    counts = await students_notified_by_block(db_session, [block.id, untouched.id])

    assert counts == {block.id: 2, untouched.id: 0}
    assert await students_notified_by_block(db_session, []) == {}


async def test_students_notified_by_block_groups_counts_each_student_once(
    db_session: AsyncSession,
) -> None:
    """The staff Home shows a block saved on several courts as one item: a student cancelled on
    two of its courts is one student told."""
    court_a, court_b, court_c = [await make_venue(db_session) for _ in range(3)]
    both, only_b = await make_student(db_session), await make_student(db_session)
    await make_booking(db_session, both, court_a, at("16:00"))
    await make_booking(db_session, both, court_b, at("17:00"))
    await make_booking(db_session, only_b, court_b, at("16:00"))
    (row_a, row_b), _ = await _save_blocks(
        db_session, [court_a, court_b], [(at("16:00"), at("18:00"))]
    )
    quiet = await make_block(db_session, court_c, at("16:00"), at("18:00"))

    counts = await students_notified_by_block_groups(
        db_session, [[row_a.id, row_b.id], [row_b.id], [quiet.id], []]
    )

    assert counts == [2, 2, 0, 0]
    assert await students_notified_by_block_groups(db_session, []) == []


# --- G39: each booking stores the block that cancelled it ----------------------------------


async def test_each_cancelled_booking_stores_the_block_that_cancelled_it(
    db_session: AsyncSession,
) -> None:
    """A save on two courts and two dates writes four rows; each booking points at the row on
    its own court and date."""
    court_a, court_b = await make_venue(db_session), await make_venue(db_session)
    students = [await make_student(db_session) for _ in range(4)]
    placed = {
        (court_a.id, 14): await make_booking(db_session, students[0], court_a, at("16:00", 14)),
        (court_a.id, 15): await make_booking(db_session, students[1], court_a, at("16:00", 15)),
        (court_b.id, 14): await make_booking(db_session, students[2], court_b, at("16:00", 14)),
        (court_b.id, 15): await make_booking(db_session, students[3], court_b, at("16:00", 15)),
    }

    blocks, result = await _save_blocks(
        db_session,
        [court_a, court_b],
        [(at("16:00", 14), at("17:00", 14)), (at("16:00", 15), at("17:00", 15))],
    )

    assert result.affected_bookings_count == 4
    by_court_day = {(b.venue_id, b.block_date.day): b.id for b in blocks}
    for key, booking in placed.items():
        await db_session.refresh(booking)
        assert booking.status is BookingStatus.CANCELLED_BY_ADMIN
        assert booking.cancelled_by_block_id == by_court_day[key]


async def test_editing_the_block_reason_keeps_the_students_told_count(
    db_session: AsyncSession,
) -> None:
    """The reason of #58's original matching no longer matters: the stored link does."""
    court = await make_venue(db_session)
    for start in ("16:00", "17:00"):
        await make_booking(db_session, await make_student(db_session), court, at(start))
    (block,), _ = await _save_blocks(db_session, [court], [(at("16:00"), at("18:00"))])

    await db_session.execute(
        update(AdminBlock).where(AdminBlock.id == block.id).values(reason="Renamed practice")
    )

    assert await students_notified_by_block(db_session, [block.id]) == {block.id: 2}


async def test_staff_cancellations_with_the_block_reason_are_not_counted(
    db_session: AsyncSession,
) -> None:
    """A booking a staff member cancelled with the same words was not cancelled by the block."""
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("18:00"), reason=REASON)
    await make_booking(
        db_session,
        await make_student(db_session),
        court,
        at("16:00"),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason=REASON,
    )

    assert await students_notified_by_block(db_session, [block.id]) == {block.id: 0}


async def test_deleting_the_block_keeps_the_booking_cancelled_and_clears_the_link(
    db_session: AsyncSession,
) -> None:
    """ON DELETE SET NULL: deleting a block never restores the bookings it cancelled."""
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    (block,), _ = await _save_blocks(db_session, [court], [(at("16:00"), at("17:00"))])

    await db_session.execute(delete(AdminBlock).where(AdminBlock.id == block.id))

    await db_session.refresh(booking)
    assert booking.status is BookingStatus.CANCELLED_BY_ADMIN
    assert booking.cancellation_reason == REASON
    assert booking.cancelled_by_block_id is None
    assert await students_notified_by_block(db_session, [block.id]) == {block.id: 0}


async def test_a_court_this_save_did_not_block_is_untouched(db_session: AsyncSession) -> None:
    """``venue_ids`` x ``intervals`` may name a court and date the caller wrote no row for (a
    series edit after one row was deleted): only bookings under a written row are cancelled."""
    court_a, court_b = await make_venue(db_session), await make_venue(db_session)
    student_a, student_b = await make_student(db_session), await make_student(db_session)
    under_block = await make_booking(db_session, student_a, court_a, at("16:00"))
    no_block = await make_booking(db_session, student_b, court_b, at("16:00"))
    await lock_venues(db_session, [court_a.id, court_b.id])
    block = await make_block(db_session, court_a, at("16:00"), at("17:00"), reason=REASON)

    result = await preempt(
        db_session,
        intervals=[(at("16:00"), at("17:00"))],
        venue_ids=[court_a.id, court_b.id],
        reason=REASON,
        now=NOW,
    )

    assert result.cancelled_booking_ids == [under_block.id]
    await db_session.refresh(no_block)
    assert no_block.status is BookingStatus.CONFIRMED
    assert no_block.cancelled_by_block_id is None
    (email,) = await _emails(db_session)
    assert email.to_email == student_a.email
    assert await students_notified_by_block(db_session, [block.id]) == {block.id: 1}


async def test_without_a_written_block_row_nothing_is_cancelled(db_session: AsyncSession) -> None:
    """``preempt`` runs after the rows are written; called first, it finds no block to cite."""
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))

    result = await _preempt(db_session, [court.id], [(at("16:00"), at("17:00"))])

    assert result == PreemptionResult([], 0, 0, [])
    await db_session.refresh(booking)
    assert booking.status is BookingStatus.CONFIRMED
    assert await _emails(db_session) == []


async def test_a_booking_under_two_touching_blocks_is_cancelled_once_by_the_earlier(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, court, at("16:00"))

    (first, second), result = await _save_blocks(
        db_session, [court], [(at("16:30"), at("17:00")), (at("16:00"), at("16:30"))]
    )

    assert result.cancelled_booking_ids == [booking.id]
    await db_session.refresh(booking)
    assert booking.cancelled_by_block_id == second.id  # starts at 16:00
    assert len(await _emails(db_session)) == 1
    assert await students_notified_by_block(db_session, [first.id, second.id]) == {
        first.id: 0,
        second.id: 1,
    }


async def test_only_cancelled_by_admin_rows_may_cite_a_block(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    booking = await make_booking(db_session, await make_student(db_session), court, at("18:00"))

    with pytest.raises(IntegrityError) as excinfo:
        await db_session.execute(
            update(Booking).where(Booking.id == booking.id).values(cancelled_by_block_id=block.id)
        )

    assert constraint_name(excinfo.value) == "ck_bookings_block_cancel_is_admin_cancel"
    await db_session.rollback()


# --- H22: block reasons are at most 120 characters ----------------------------------------


@pytest.mark.parametrize("reason", ["", "   ", "x" * 121])
async def test_preempt_refuses_a_blank_or_overlong_reason(
    db_session: AsyncSession, reason: str
) -> None:
    court = await make_venue(db_session)
    await make_booking(db_session, await make_student(db_session), court, at("16:00"))

    with pytest.raises(ValueError, match="reason"):
        await _preempt(db_session, [court.id], [(at("16:00"), at("17:00"))], reason=reason)

    assert await _emails(db_session) == []


async def test_a_120_character_reason_is_accepted_and_copied_whole(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    reason = "é" * 120  # characters, not bytes

    await _save_blocks(db_session, [court], [(at("16:00"), at("17:00"))], reason=reason)

    await db_session.refresh(booking)
    assert booking.cancellation_reason == reason
    (email,) = await _emails(db_session)
    assert email.payload["reason"] == reason


async def test_the_database_refuses_a_block_reason_over_120_characters(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)

    with pytest.raises(IntegrityError) as excinfo:
        await make_block(db_session, court, at("16:00"), at("17:00"), reason="é" * 121)

    assert constraint_name(excinfo.value) == "ck_admin_blocks_reason_max_length"
    await db_session.rollback()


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
