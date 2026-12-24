"""Differential test: the SQL utilisation (#272) gives exactly what #266's Python gave (#73).

``python_by_court`` below is the utilisation part of ``get_analytics`` as merged in #266
(87d4cf3), kept verbatim as the oracle: it loads every ``CONFIRMED`` booking and every block of
the range and runs ``analytics_utilization.court_minutes`` per court. ``get_analytics`` now does
that arithmetic in one SQL statement. Over many seeded-random datasets (bookings of every status
and several spots, overlapping and touching blocks, blocks across opening/closing and midnight,
schedule changes mid-day and at IST midnight from audit rows, including malformed ones, current
capacities, closed courts and sports with and without bookings) and many ranges (1 day, month and
year edges, empty, 366 days) ``by_court`` and ``utilization_pct`` must be identical after the
documented rounding, and the unrounded minutes must agree to float noise.
"""

import itertools
import random
from datetime import UTC, date, datetime, time, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST, to_ist
from app.models import AdminBlock, Booking
from app.models.audit_log import AuditLog
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.models.sport import Venue
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import analytics as repo
from app.schemas.analytics import AnalyticsCourtOut
from app.services.analytics import build_timeline, get_analytics
from app.services.analytics_utilization import (
    CourtMinutes,
    Interval,
    court_minutes,
    days_between,
    utilization_pct,
)
from tests.factories import (
    make_block,
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 16, 12, 0, tzinfo=IST)
HOURS = [
    (time(0, 0), time(23, 59)),
    (time(6, 0), time(22, 0)),
    (time(5, 30), time(21, 45)),
    (time(8, 0), time(20, 0)),
    (time(8, 0), time(21, 0)),  # the default since #275
    (time(9, 15), time(17, 40)),
    (time(14, 0), time(23, 30)),
]
ANCHORS = [date(2026, 3, 10), date(2026, 10, 25), date(2026, 12, 20), date(2024, 2, 20)]
STATUSES = (
    [BookingStatus.CONFIRMED] * 6
    + [BookingStatus.CANCELLED_BY_USER] * 2
    + [BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN]
)
LENGTHS = (15, 30, 45, 60, 90, 120)


# --- the oracle: #266's utilisation code (services/analytics.py at 87d4cf3) -------------------


async def python_by_court(
    session: AsyncSession, settings: SystemSettings, first: date, last: date
) -> tuple[list[AnalyticsCourtOut], float, dict[int, CourtMinutes]]:
    timeline = build_timeline(settings, await repo.schedule_audit_details(session))
    days = days_between(first, last)
    per_venue = await repo.bookings_by_venue(session, first, last)
    booking_ivs: dict[int, list[Interval]] = {}
    confirmed = select(Booking.venue_id, Booking.start_time, Booking.end_time).where(
        Booking.booking_date.between(first, last), Booking.status == BookingStatus.CONFIRMED
    )
    for venue_id, start, end in (await session.execute(confirmed)).all():
        booking_ivs.setdefault(venue_id, []).append((to_ist(start), to_ist(end)))
    block_ivs: dict[int, list[Interval]] = {}
    blocks = select(AdminBlock.venue_id, AdminBlock.start_time, AdminBlock.end_time).where(
        AdminBlock.block_date.between(first, last)
    )
    for venue_id, start, end in (await session.execute(blocks)).all():
        block_ivs.setdefault(venue_id, []).append((to_ist(start), to_ist(end)))

    by_court: list[AnalyticsCourtOut] = []
    raw: dict[int, CourtMinutes] = {}
    total_booked = 0.0
    total_available = 0.0
    for venue, sport in await repo.courts(session):
        if not (venue.is_active and sport.is_active) and venue.id not in per_venue:
            continue
        result = court_minutes(
            days=days,
            capacity=venue.capacity,
            timeline=timeline,
            bookings=booking_ivs.get(venue.id, ()),
            blocks=block_ivs.get(venue.id, ()),
        )
        raw[venue.id] = result
        total_booked += result.booked
        total_available += result.available
        usage = per_venue.get(venue.id, repo.UsageCounts(0, 0, 0))
        by_court.append(
            AnalyticsCourtOut(
                venue_id=venue.id,
                venue_name=venue.name,
                sport_name=sport.name,
                capacity=venue.capacity,
                bookings=usage.bookings,
                total_players=usage.total_players,
                avg_party_size=(
                    round(usage.total_players / usage.reported_bookings, 1)
                    if usage.reported_bookings > 0
                    else None
                ),
                booked_minutes=round(result.booked),
                available_minutes=round(result.available),
                utilization_pct=result.utilization_pct,
            )
        )
    return by_court, utilization_pct(total_booked, total_available), raw


async def assert_same(
    session: AsyncSession, settings: SystemSettings, first: date, last: date
) -> None:
    got = await get_analytics(session, settings=settings, first=first, last=last, now=NOW)
    want, want_pct, raw = await python_by_court(session, settings, first, last)
    assert got.by_court == want, (first, last)
    assert got.utilization_pct == want_pct, (first, last)
    # Unrounded: the SQL seconds equal the Python minutes x 60 up to float noise.
    timeline = build_timeline(settings, await repo.schedule_audit_details(session))
    secs = await repo.court_utilization(
        session, first, last, [(s, u, h.opening, h.closing) for s, u, h in timeline.periods()]
    )
    for venue_id, minutes in raw.items():
        court = secs.get(venue_id, repo.CourtSeconds(0.0, 0.0))
        assert court.booked == pytest.approx(minutes.booked * 60, rel=1e-12, abs=1e-6)
        assert court.available == pytest.approx(minutes.available * 60, rel=1e-12, abs=1e-6)


# --- random datasets ----------------------------------------------------------------------------


def at(day: date, minute_of_day: int) -> datetime:
    return datetime.combine(day, time(0), tzinfo=IST) + timedelta(minutes=minute_of_day)


def hhmm(t: time) -> str:
    return t.strftime("%H:%M")


async def add_schedule_changes(
    session: AsyncSession, rng: random.Random, staff: User, window: list[date]
) -> tuple[time, time]:
    """0-3 SETTINGS_UPDATED rows (some malformed) with effective_at inside the window; returns
    the hours in force at the end, which become the current settings."""
    current = rng.choice(HOURS)
    stamps = sorted(
        rng.choice(
            [
                at(rng.choice(window), 0),  # IST midnight
                at(rng.choice(window), rng.randrange(24 * 60))
                + timedelta(seconds=rng.randrange(60), microseconds=rng.randrange(10**6)),
                at(rng.choice(window), rng.randrange(24 * 60)),
            ]
        )
        for _ in range(rng.randint(0, 3))
    )
    for n, effective in enumerate(stamps):
        new = rng.choice(HOURS)
        details: dict[str, Any] = {
            "before": {"opening_time": hhmm(current[0]), "closing_time": hhmm(current[1])},
            "after": {"opening_time": hhmm(new[0]), "closing_time": hhmm(new[1])},
        }
        shape = rng.randrange(6)
        if shape == 0:  # naive: read as IST
            details["effective_at"] = effective.replace(tzinfo=None).isoformat()
        elif shape == 1:  # stored in UTC
            details["effective_at"] = effective.astimezone(UTC).isoformat()
        elif shape == 2:  # unreadable: created_at is used instead
            details["effective_at"] = "soon"
        else:
            details["effective_at"] = effective.isoformat()
        if rng.random() < 0.1:  # malformed after: the row is skipped
            details["after"] = {"opening_time": "20:00", "closing_time": "08:00"}
            new = current
        if n == 0 and rng.random() < 0.2:  # no usable before: current settings are the start
            details["before"] = {"opening_time": "x"}
        session.add(
            AuditLog(
                actor_id=staff.id,
                action_type=AuditAction.SETTINGS_UPDATED.value,
                target_type=AuditTarget.SYSTEM_SETTINGS.value,
                target_id="1",
                details=details,
                created_at=effective,
            )
        )
        current = new
    await session.flush()
    return current


async def add_blocks(
    session: AsyncSession, rng: random.Random, venue: Venue, window: list[date], staff: User
) -> None:
    """Disjoint (often touching) blocks: across opening and closing, all-day, past midnight."""
    cursor = at(window[0], 0)
    for day in window:
        if rng.random() < 0.45:
            continue
        if rng.random() < 0.1:  # all day, ending at the next IST midnight
            start, end = at(day, 0), at(day + timedelta(days=1), 0)
            if start >= cursor:
                await make_block(session, venue, start, end, created_by=staff)
                cursor = end
            continue
        cuts = sorted(rng.sample(range(0, 24 * 60, 15), rng.randint(2, 5)))
        for lo, hi in itertools.pairwise(cuts):
            if rng.random() < 0.3:
                continue  # a gap; otherwise the next block touches this one
            start, end = at(day, lo), at(day, hi)
            if start >= cursor:
                await make_block(session, venue, start, end, created_by=staff)
                cursor = end
        if rng.random() < 0.15:  # 23:30 -> 00:30, dated by its start
            start = at(day, 23 * 60 + 30)
            if start >= cursor:
                end = start + timedelta(hours=1)
                await make_block(session, venue, start, end, created_by=staff)
                cursor = end


async def add_bookings(
    session: AsyncSession,
    rng: random.Random,
    venue: Venue,
    window: list[date],
    students: list[User],
) -> None:
    spots: dict[datetime, int] = {}
    for day in window:
        for _ in range(rng.randint(0, 7)):
            minute = rng.choice([0, 23 * 60, 23 * 60 + 30, *range(0, 24 * 60, 15)])
            start = at(day, minute)
            if rng.random() < 0.3 and spots:  # another spot on an existing slot
                start = rng.choice(sorted(spots))
            end = start + timedelta(minutes=rng.choice(LENGTHS))
            status = rng.choice(STATUSES)
            if status is BookingStatus.CONFIRMED:
                spot = spots.get(start, 0) + 1
                if spot > len(students):
                    continue
                spots[start] = spot
                user = students[spot - 1]  # one student per spot of a slot
            else:
                spot, user = 1, rng.choice(students)
            await make_booking(session, user, venue, start, end=end, status=status, spot_no=spot)


async def build_dataset(session: AsyncSession, seed: int) -> tuple[SystemSettings, list[date]]:
    rng = random.Random(seed)  # noqa: S311 - test data, not security
    anchor = rng.choice(ANCHORS)
    window = days_between(anchor - timedelta(days=rng.randint(0, 12)), anchor)
    window = days_between(window[0], anchor + timedelta(days=rng.randint(0, 12)))
    staff = await make_staff(session)
    opening, closing = await add_schedule_changes(session, rng, staff, window)
    settings = await make_settings(session, opening_time=opening, closing_time=closing)
    students = [await make_student(session) for _ in range(5)]
    sports = [await make_sport(session), await make_sport(session, is_active=rng.random() > 0.3)]
    for n in range(rng.randint(1, 4)):
        venue = await make_venue(
            session,
            sports[n % 2],
            capacity=rng.randint(1, 4),
            is_active=rng.random() > 0.25,
        )
        if rng.random() < 0.85:
            await add_bookings(session, rng, venue, window, students)
        await add_blocks(session, rng, venue, window, staff)
    return settings, window


def ranges(rng: random.Random, window: list[date]) -> list[tuple[date, date]]:
    first, last = window[0], window[-1]
    a, b = sorted(rng.sample(window, 2)) if len(window) > 1 else (first, last)
    month_end = date(last.year, last.month, 1) - timedelta(days=1)
    return [
        (first, last),
        (a, b),
        (a, a),  # one day
        (last, last),
        (month_end, month_end + timedelta(days=1)),  # month edge
        (first - timedelta(days=200), first + timedelta(days=165)),  # 366 days
        (first - timedelta(days=60), first - timedelta(days=30)),  # nothing booked or blocked
        (last + timedelta(days=1), last + timedelta(days=1)),
    ]


@pytest.mark.parametrize("seed", range(40))
async def test_sql_utilisation_equals_the_python_it_replaced(
    db_session: AsyncSession, seed: int
) -> None:
    settings, window = await build_dataset(db_session, seed)
    for first, last in ranges(random.Random(seed + 1000), window):  # noqa: S311
        await assert_same(db_session, settings, first, last)


async def test_calendar_extremes_match(db_session: AsyncSession) -> None:
    settings, _ = await build_dataset(db_session, 7)
    for first, last in [
        (date.min, date.min),
        (date.min, date.min + timedelta(days=365)),
        (date.max, date.max),
        (date.max - timedelta(days=365), date.max),
    ]:
        await assert_same(db_session, settings, first, last)


async def test_no_courts_at_all(db_session: AsyncSession) -> None:
    settings = await make_settings(db_session)
    await assert_same(db_session, settings, date(2026, 11, 1), date(2026, 11, 30))


async def test_capacity_and_closures_use_todays_rows(db_session: AsyncSession) -> None:
    """Capacity raised after the bookings, a closed court with bookings (listed), a closed court
    and a closed sport without (left out): both sides read the current rows the same way."""
    settings = await make_settings(db_session, opening_time=time(8), closing_time=time(20))
    student = await make_student(db_session)
    sport = await make_sport(db_session)
    closed_sport = await make_sport(db_session, is_active=False)
    shared = await make_venue(db_session, sport, capacity=1)
    closed_used = await make_venue(db_session, sport, is_active=False)
    await make_venue(db_session, sport, is_active=False)
    await make_venue(db_session, closed_sport)
    day = date(2026, 11, 2)
    await make_booking(db_session, student, shared, at(day, 9 * 60))
    await make_booking(db_session, student, closed_used, at(day, 10 * 60))
    shared.capacity = 4
    await db_session.flush()
    await assert_same(db_session, settings, day, day + timedelta(days=6))
    got = await get_analytics(db_session, settings=settings, first=day, last=day, now=NOW)
    assert [c.venue_id for c in got.by_court] == [shared.id, closed_used.id]
    assert got.by_court[0].available_minutes == 4 * 12 * 60


@pytest.mark.parametrize(
    ("before", "after", "effective_at"),
    [
        # Times with a UTC offset: Python ignores it (combine(..., tzinfo=IST)), PostgreSQL's
        # time cast drops it too.
        (
            ("06:00:00+05:30", "20:00+05:30"),
            ("07:00+00:00", "21:00+00:00"),
            "2026-11-03T20:30:10.25+05:30",
        ),
        # Fractional-second hours and an offset with seconds (what isoformat gives for LMT).
        (("06:00:00.500000", "20:00"), ("08:00", "21:00"), "2026-11-03T20:30:10+05:53:28"),
        # A change long before the range: the new hours hold for all of it.
        (("08:00", "20:00"), ("09:00", "21:00"), "0001-01-01T00:00:00"),
        # A change at the very end of time: the old hours hold for all of it.
        (("08:00", "20:00"), ("09:00", "21:00"), "9999-12-31T23:59:59.999999+00:00"),
    ],
)
async def test_odd_schedule_audit_rows_match(
    db_session: AsyncSession,
    before: tuple[str, str],
    after: tuple[str, str],
    effective_at: str,
) -> None:
    settings = await make_settings(db_session, opening_time=time(9), closing_time=time(21))
    staff = await make_staff(db_session)
    student = await make_student(db_session)
    venue = await make_venue(db_session, capacity=2)
    db_session.add(
        AuditLog(
            actor_id=staff.id,
            action_type=AuditAction.SETTINGS_UPDATED.value,
            target_type=AuditTarget.SYSTEM_SETTINGS.value,
            target_id="1",
            details={
                "before": {"opening_time": before[0], "closing_time": before[1]},
                "after": {"opening_time": after[0], "closing_time": after[1]},
                "effective_at": effective_at,
            },
            created_at=datetime(2026, 11, 3, 12, tzinfo=IST),
        )
    )
    day = date(2026, 11, 3)
    await make_booking(db_session, student, venue, at(day, 20 * 60 + 30))
    await make_block(db_session, venue, at(day, 6 * 60), at(day, 7 * 60 + 30), created_by=staff)
    await db_session.flush()
    for first, last in [(day, day), (day - timedelta(days=3), day + timedelta(days=3))]:
        await assert_same(db_session, settings, first, last)
