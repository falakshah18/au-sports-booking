"""Attacks on block preemption (#58): edges of time, input shape and size, and the email.

Each test is a way someone could break ``preempt``/``find_affected_bookings`` (IST midnight, UTC
inputs, touching ends, duplicates, a long series, other cancellations under the block, many
bookings for one student), kept as a regression test.
"""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AdminBlock, Booking, EmailOutbox
from app.models.enums import BookingStatus, EmailTemplate, Role
from app.models.sport import Venue
from app.services.blocks_preemption import (
    Interval,
    PreemptionResult,
    find_affected_bookings,
    lock_venues,
    preempt,
    students_notified_by_block,
)
from app.services.email.render import render
from app.services.email.templates import MAX_LISTED_BOOKINGS
from tests.factories import (
    make_block,
    make_booking,
    make_settings,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

REASON = "Inter-college practice"


def at(hhmm: str, day: int = 14) -> datetime:
    hours, minutes = (int(part) for part in hhmm.split(":"))
    return datetime(2026, 12, day, hours, minutes, tzinfo=IST)


NOW = at("08:00")


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def _save(
    db: AsyncSession,
    courts: Sequence[Venue],
    intervals: Sequence[Interval],
    now: datetime = NOW,
    *,
    venue_ids: Sequence[int] | None = None,
    call_intervals: Sequence[Interval] | None = None,
) -> tuple[list[AdminBlock], PreemptionResult]:
    """Lock, write one row per court and interval, preempt (optionally with other arguments)."""
    ids = sorted({c.id for c in courts}) if venue_ids is None else list(venue_ids)
    admin = await make_staff(db, role=Role.RECEPTION_ADMIN)  # A5: Reception admins block too
    await lock_venues(db, ids)
    blocks = [
        await make_block(db, court, start, end, reason=REASON, created_by=admin)
        for court in courts
        for start, end in intervals
    ]
    result = await preempt(
        db,
        intervals=list(intervals) if call_intervals is None else list(call_intervals),
        venue_ids=ids,
        reason=REASON,
        now=now,
    )
    return blocks, result


async def _emails(db: AsyncSession) -> list[EmailOutbox]:
    return list((await db.scalars(select(EmailOutbox))).all())


async def test_a_block_ending_at_midnight_ist_takes_the_last_slot_not_the_next_day(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    late = await make_booking(db_session, await make_student(db_session), court, at("23:00"))
    early = await make_booking(db_session, await make_student(db_session), court, at("00:00", 15))

    _, result = await _save(db_session, [court], [(at("23:00"), at("00:00", 15))])

    assert result.cancelled_booking_ids == [late.id]
    assert result.affected_dates == [at("23:00").date()]
    await db_session.refresh(early)
    assert early.status is BookingStatus.CONFIRMED


async def test_utc_inputs_mean_the_same_instants_and_dates_stay_ist(
    db_session: AsyncSession,
) -> None:
    """00:30 IST on the 15th is 19:00 UTC on the 14th: the affected date is still the 15th."""
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("00:30", 15))
    start, end = at("00:00", 15).astimezone(UTC), at("02:00", 15).astimezone(UTC)

    _, result = await _save(db_session, [court], [(start, end)], now=NOW.astimezone(UTC))

    assert result.cancelled_booking_ids == [booking.id]
    assert [d.day for d in result.affected_dates] == [15]


async def test_a_booking_ending_exactly_now_is_over_one_starting_now_is_cancelled(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    ended = await make_booking(db_session, await make_student(db_session), court, at("15:00"))
    starting = await make_booking(db_session, await make_student(db_session), court, at("16:00"))

    _, result = await _save(db_session, [court], [(at("15:00"), at("17:00"))], now=at("16:00"))

    assert result.cancelled_booking_ids == [starting.id]
    await db_session.refresh(ended)
    assert ended.status is BookingStatus.CONFIRMED


async def test_duplicate_courts_and_intervals_cancel_and_email_once(
    db_session: AsyncSession,
) -> None:
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    interval = (at("16:00"), at("17:00"))

    _, result = await _save(
        db_session,
        [court],
        [interval],
        venue_ids=[court.id, court.id, court.id],
        call_intervals=[interval, interval, (at("16:30"), at("17:00"))],
    )

    assert result.cancelled_booking_ids == [booking.id]
    assert result.affected_students_count == 1
    assert len(await _emails(db_session)) == 1


async def test_no_courts_or_no_intervals_change_nothing(db_session: AsyncSession) -> None:
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    await make_block(db_session, court, at("16:00"), at("17:00"), reason=REASON)
    empty = PreemptionResult([], 0, 0, [])

    for venue_ids, intervals in (([], [(at("16:00"), at("17:00"))]), ([court.id], [])):
        result = await preempt(
            db_session, intervals=intervals, venue_ids=venue_ids, reason=REASON, now=NOW
        )
        assert result == empty

    await db_session.refresh(booking)
    assert booking.status is BookingStatus.CONFIRMED
    assert await _emails(db_session) == []


async def test_unknown_courts_are_ignored(db_session: AsyncSession) -> None:
    result = await preempt(
        db_session,
        intervals=[(at("16:00"), at("17:00"))],
        venue_ids=[2_147_483_647],
        reason=REASON,
        now=NOW,
    )
    assert result == PreemptionResult([], 0, 0, [])


@pytest.mark.parametrize(
    ("intervals", "now", "message"),
    [
        ([(datetime(2026, 12, 14, 16), at("17:00"))], NOW, "timezone-aware"),  # noqa: DTZ001
        ([(at("16:00"), at("17:00"))], datetime(2026, 12, 14, 8), "timezone-aware"),  # noqa: DTZ001
        ([(at("17:00"), at("16:00"))], NOW, "before"),
        ([(at("16:00"), at("16:00"))], NOW, "before"),
    ],
    ids=["naive-interval", "naive-now", "reversed", "empty"],
)
async def test_bad_times_are_refused_before_anything_changes(
    db_session: AsyncSession, intervals: list[Interval], now: datetime, message: str
) -> None:
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    await make_block(db_session, court, at("16:00"), at("17:00"), reason=REASON)

    with pytest.raises(ValueError, match=message):
        await preempt(db_session, intervals=intervals, venue_ids=[court.id], reason=REASON, now=now)

    await db_session.refresh(booking)
    assert booking.status is BookingStatus.CONFIRMED
    assert await _emails(db_session) == []


@pytest.mark.parametrize("reason", ["\t\n", "　", " " + "x" * 120])
async def test_odd_blank_or_padded_long_reasons_are_refused(
    db_session: AsyncSession, reason: str
) -> None:
    """``str.strip`` treats every Unicode space as blank; the API strips before the 120 check,
    so a padded reason reaching ``preempt`` is a caller bug."""
    with pytest.raises(ValueError, match="reason"):
        await preempt(
            db_session,
            intervals=[(at("16:00"), at("17:00"))],
            venue_ids=[1],
            reason=reason,
            now=NOW,
        )


async def test_other_cancellations_under_the_block_keep_their_reason_and_no_link(
    db_session: AsyncSession,
) -> None:
    """An earlier staff cancel or a student's own cancel under the new block is not re-cited."""
    court = await make_venue(db_session)
    by_staff = await make_booking(
        db_session,
        await make_student(db_session),
        court,
        at("16:00"),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="Racket rule",
    )
    by_student = await make_booking(
        db_session,
        await make_student(db_session),
        court,
        at("16:00"),
        status=BookingStatus.CANCELLED_BY_USER,
    )

    (block,), result = await _save(db_session, [court], [(at("16:00"), at("17:00"))])

    assert result.affected_bookings_count == 0
    for row in (by_staff, by_student):
        await db_session.refresh(row)
        assert row.cancelled_by_block_id is None
    assert by_staff.cancellation_reason == "Racket rule"
    assert await students_notified_by_block(db_session, [block.id]) == {block.id: 0}


async def test_one_student_on_two_courts_of_one_save_gets_one_email(
    db_session: AsyncSession,
) -> None:
    court_a, court_b = await make_venue(db_session), await make_venue(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, court_a, at("16:00"))
    await make_booking(db_session, student, court_b, at("17:00"))

    blocks, result = await _save(db_session, [court_a, court_b], [(at("16:00"), at("18:00"))])

    assert (result.affected_bookings_count, result.affected_students_count) == (2, 1)
    (email,) = await _emails(db_session)
    assert [b["venue_name"] for b in email.payload["bookings"]] == [court_a.name, court_b.name]
    assert await students_notified_by_block(db_session, [b.id for b in blocks]) == {
        blocks[0].id: 1,
        blocks[1].id: 1,
    }


async def test_a_long_series_with_many_bookings_for_one_student_is_one_email(
    db_session: AsyncSession,
) -> None:
    """A weekly series over ~6 months is ~26 rows; a student booked on every date gets one email
    that lists the first 20 and says how many more."""
    court = await make_venue(db_session)
    student = await make_student(db_session)
    first = at("18:00", 1).replace(month=1, year=2027)
    days = [first + timedelta(weeks=n) for n in range(26)]
    for start in days:
        await make_booking(db_session, student, court, start)

    blocks, result = await _save(
        db_session, [court], [(start, start + timedelta(hours=1)) for start in days]
    )

    assert result.affected_bookings_count == 26
    assert len(result.affected_dates) == 26
    (email,) = await _emails(db_session)
    assert email.template == EmailTemplate.BOOKING_CANCELLED_BY_ADMIN
    assert len(email.payload["bookings"]) == 26
    rendered = render(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, email.payload)
    assert f"and {26 - MAX_LISTED_BOOKINGS} more" in rendered.text
    cited = (await db_session.scalars(select(Booking.cancelled_by_block_id))).all()
    assert set(cited) == {b.id for b in blocks}
    assert len(cited) == len(blocks)


async def test_hundreds_of_intervals_and_courts_in_one_call(db_session: AsyncSession) -> None:
    """Bigger than any allowed save (max_block_series_days 183 x a few courts) still works."""
    courts = [await make_venue(db_session) for _ in range(3)]
    base = at("06:00", 1).replace(month=1, year=2027)
    intervals = [(base + timedelta(days=n), base + timedelta(days=n, hours=1)) for n in range(200)]
    target = await make_booking(
        db_session, await make_student(db_session), courts[2], intervals[-1][0]
    )

    _, result = await _save(db_session, courts, intervals)

    assert result.cancelled_booking_ids == [target.id]


async def test_the_preview_counts_what_a_create_then_cancels(db_session: AsyncSession) -> None:
    """For a create (every court on every date) the read-only preview and the save agree."""
    courts = [await make_venue(db_session, capacity=3) for _ in range(2)]
    intervals = [(at("16:00", day), at("18:00", day)) for day in (14, 15, 16)]
    for court in courts:
        for day in (14, 16):
            for _ in range(2):
                await make_booking(
                    db_session, await make_student(db_session), court, at("17:00", day)
                )
    await make_booking(db_session, await make_student(db_session), courts[0], at("19:00"))

    preview = await find_affected_bookings(db_session, [c.id for c in courts], intervals, NOW)
    _, result = await _save(db_session, courts, intervals)

    assert sorted(b.id for b in preview) == sorted(result.cancelled_booking_ids)
    assert result.affected_bookings_count == 8
