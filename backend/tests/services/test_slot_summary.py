"""Unit tests for the free-slot count behind ``GET /slots/summary`` (no database).

The Book page's sport tiles show "N free" under each sport. The count is the slots of the day a
player could still take on that sport: the cells ``GET /slots`` marks ``open``, ``last`` or
``limit`` (``courtHoursFree`` in frontend/src/features/booking/bookingUtils.ts). ``limit`` is
counted on purpose: the court is free even when the caller's own daily limit is used.
"""

import random
import uuid
from collections.abc import Sequence
from datetime import date, datetime, time, timedelta

import pytest

from app.core.time import IST
from app.models.enums import BookingStatus
from app.models.sport import Venue
from app.repositories.bookings import DayBooking
from app.services.quota import QuotaBlocker
from app.services.slot_grid import FREE_STATES, build_venue_slots, count_free_slots
from app.services.slots import BlockSpan, Segment, SettingsSnapshot, build_day_segments

DAY = date(2026, 12, 14)
SETTINGS = SettingsSnapshot(time(8), time(21), 60, 15)  # 13 one-hour slots, cutoff 15
ME = uuid.uuid4()
OTHER = uuid.uuid4()
MORNING = datetime(2026, 12, 14, 7, tzinfo=IST)  # before opening: nothing is past


def at(h: int, m: int = 0) -> datetime:
    return datetime(2026, 12, 14, h, m, tzinfo=IST)


def booking(user_id: uuid.UUID, start: datetime, end: datetime | None = None) -> DayBooking:
    return DayBooking(
        uuid.uuid4(),
        user_id,
        1,
        1,
        start,
        end or start + timedelta(hours=1),
        BookingStatus.CONFIRMED,
    )


def block(start: datetime, end: datetime, reason: str = "Practice") -> BlockSpan:
    return BlockSpan(start, end, reason, at(0))


def day(*blocks: BlockSpan, override: int | None = None) -> list[Segment]:
    return build_day_segments(DAY, SETTINGS, override, list(blocks))


def free(
    segments: list[Segment],
    bookings: Sequence[DayBooking] = (),
    *,
    capacity: int = 1,
    now: datetime = MORNING,
) -> int:
    return count_free_slots(
        segments, bookings, capacity=capacity, caller_id=ME, now=now, settings=SETTINGS
    )


def test_the_tiles_count_open_last_and_limit_cells() -> None:
    assert frozenset({"open", "last", "limit"}) == FREE_STATES


def test_an_empty_court_has_every_slot_free() -> None:
    assert free(day()) == 13


def test_a_sport_slot_length_changes_the_count() -> None:
    assert free(day(override=90)) == 9  # 8:00-21:00 in 90-minute windows: 8 and a 60-min tail


def test_blocked_hours_are_not_free() -> None:
    assert free(day(block(at(8), at(10)))) == 11


def test_a_mid_slot_block_leaves_its_bookable_pieces_free() -> None:
    # 16:15-16:45 splits 16:00-17:00 into 16:00-16:15 (free), the block, 16:45-17:00 (free).
    segments = day(block(at(16, 15), at(16, 45)))

    assert len(segments) == 15
    assert free(segments) == 14


def test_a_court_closed_all_day_has_nothing_free() -> None:
    assert free(day(block(at(8), at(21), "Closed for maintenance"))) == 0


def test_past_slots_are_not_free_and_the_cutoff_is_exact() -> None:
    # 09:50: 10 min are left of 09:00-10:00 (past), 70 of 10:00-11:00 (free).
    assert free(day(), now=at(9, 50)) == 11
    # Exactly 15 minutes left is not past yet; 14:59 is.
    assert free(day(), now=at(9, 45)) == 12
    assert free(day(), now=at(9, 45) + timedelta(seconds=1)) == 11
    assert free(day(), now=at(21)) == 0


def test_a_whole_court_booked_by_someone_else_is_not_free() -> None:
    assert free(day(), [booking(OTHER, at(9)), booking(OTHER, at(10))]) == 11


def test_a_shared_court_is_free_until_its_last_spot_goes() -> None:
    three = [booking(OTHER, at(9)) for _ in range(3)]
    four = [*three, booking(OTHER, at(9))]

    assert free(day(), three, capacity=4) == 13  # one spot left: "last" still counts
    assert free(day(), four, capacity=4) == 12


def test_the_callers_own_slot_is_not_free_even_with_spots_left() -> None:
    assert free(day(), [booking(ME, at(9))], capacity=4) == 12


def test_a_booking_ending_when_a_slot_starts_does_not_take_it() -> None:
    assert free(day(), [booking(OTHER, at(8), at(9))]) == 12


def test_a_kept_two_hour_booking_takes_both_slots() -> None:
    assert free(day(), [booking(OTHER, at(9), at(11))]) == 11


def test_capacity_lowered_below_the_bookings_is_never_negative() -> None:
    assert free(day(), [booking(OTHER, at(9)) for _ in range(3)], capacity=2) == 12


def test_blocked_beats_everything_else() -> None:
    segments = day(block(at(9), at(10)))

    assert free(segments, [booking(ME, at(9))], capacity=4) == 12


@pytest.mark.parametrize("blocker", [None, "daily", "per_court", "max_courts"])
def test_agrees_with_the_grid_whatever_the_callers_limit(blocker: QuotaBlocker | None) -> None:
    """Randomised: the count equals the free cells of ``build_venue_slots`` (``GET /slots``)."""
    rng = random.Random(f"summary-{blocker}")  # noqa: S311 -- a seeded test, not security
    for _ in range(150):
        capacity = rng.choice([1, 1, 2, 4])
        blocks = []
        for _ in range(rng.randint(0, 3)):
            start = at(rng.randint(8, 19), rng.choice([0, 15, 30, 45]))
            blocks.append(block(start, start + timedelta(minutes=rng.choice([15, 30, 60, 120]))))
        segments = day(*blocks, override=rng.choice([None, None, 45, 90]))
        bookings = [
            booking(
                rng.choice([ME, OTHER, uuid.uuid4()]),
                start := at(rng.randint(8, 20)),
                start + timedelta(minutes=rng.choice([60, 60, 120])),
            )
            for _ in range(rng.randint(0, 12))
        ]
        now = at(rng.randint(6, 21), rng.randint(0, 59))
        venue = Venue(id=1, sport_id=1, name="Court 1", capacity=capacity)
        cells = build_venue_slots(
            venue,
            segments,
            bookings,
            caller_id=ME,
            now=now,
            settings=SETTINGS,
            quota_blocker=blocker,
        ).slots
        expected = sum(1 for cell in cells if cell.state in FREE_STATES)

        assert free(segments, bookings, capacity=capacity, now=now) == expected
