"""Queries on ``sports`` and ``venues``: reads only, no business rules, no commits.

Plain reads take no row locks. The booking transaction (#51) locks ``users`` -> ``sports`` ->
``venues`` in that order with ``lock_sport_shared`` and ``lock_venue``
(booking-engine.md section 3).
"""

from collections.abc import Collection, Sequence
from datetime import datetime
from typing import Final, NamedTuple

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue
from app.models.user import User
from app.repositories.staff_bookings import booked_by_staff

SPORT_NAMES_LOCK_KEY: Final = 0x53504F52
"""``pg_advisory_xact_lock`` key that serialises sport creation and renames ("SPOR" in hex).

``uq_sports_name`` compares names exactly; the case-insensitive check is a read of every sport,
so two writes must not run it at the same time. Take it before any row lock. Courts need no name
lock of their own: an existing sport's courts are only made or retired under its ``FOR UPDATE``
lock (``lock_sport_for_update``), so two plans for one sport never run together, and a new
sport's courts are made in the transaction that creates it.
"""

SPORT_GATE_LOCK_CLASS: Final = 0x53474154
"""First key of the advisory lock taken before a sport's row lock ("SGAT"; second key: sport id).

PostgreSQL lets a new ``FOR SHARE`` join the holders of a row even while a ``FOR UPDATE`` waits,
so steady bookings kept a sport edit waiting until ``statement_timeout``. Advisory locks are
granted in turn: a booking that arrives while an edit waits queues behind it.
"""


async def get_active_sport(session: AsyncSession, sport_id: int) -> Sport | None:
    """The sport with this id if it is active, else ``None`` (unknown and inactive look alike)."""
    stmt = select(Sport).where(Sport.id == sport_id, Sport.is_active.is_(True))
    return (await session.execute(stmt)).scalar_one_or_none()


async def list_active_venues(session: AsyncSession, sport_id: int) -> list[Venue]:
    """Active courts of one sport, ordered by name, then id."""
    stmt = (
        select(Venue)
        .where(Venue.sport_id == sport_id, Venue.is_active.is_(True))
        .order_by(Venue.name, Venue.id)
    )
    return list((await session.scalars(stmt)).all())


async def list_active_sports_with_venues(
    session: AsyncSession,
) -> list[tuple[Sport, list[Venue]]]:
    """Active sports ordered by name, each with its active courts (ordered by name, then id).

    One query; a sport with no active court is still listed, with an empty list.
    """
    stmt = (
        select(Sport, Venue)
        .outerjoin(Venue, (Venue.sport_id == Sport.id) & Venue.is_active.is_(True))
        .where(Sport.is_active.is_(True))
        .order_by(Sport.name, Sport.id, Venue.name, Venue.id)
    )
    grouped: dict[int, tuple[Sport, list[Venue]]] = {}
    for sport, venue in await session.execute(stmt):
        entry = grouped.setdefault(sport.id, (sport, []))
        if venue is not None:
            entry[1].append(venue)
    return list(grouped.values())


async def get_venue(session: AsyncSession, venue_id: int) -> Venue | None:
    """The court with this id, active or not, without locking it; ``None`` if unknown."""
    return await session.get(Venue, venue_id, populate_existing=True)


async def lock_sport_shared(session: AsyncSession, sport_id: int) -> Sport | None:
    """Lock and re-read a sport ``FOR SHARE`` until the transaction ends, or ``None``.

    The second lock of a booking: bookings on other courts of the sport still run in parallel,
    while every sport ``PATCH`` and court creation (``FOR UPDATE``) wait. Never upgrade it.
    Passes the sport's gate first, so a waiting edit goes before later bookings.
    """
    await session.execute(
        select(func.pg_advisory_xact_lock_shared(SPORT_GATE_LOCK_CLASS, sport_id))
    )
    stmt = (
        select(Sport)
        .where(Sport.id == sport_id)
        .with_for_update(read=True)
        .execution_options(populate_existing=True)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def lock_venue(session: AsyncSession, venue_id: int) -> Venue | None:
    """Lock and re-read a court ``FOR UPDATE`` until the transaction ends, or ``None``.

    The third lock of a booking: all bookings, block saves and deactivations of one court run
    one at a time.
    """
    stmt = (
        select(Venue)
        .where(Venue.id == venue_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def list_all_sports(session: AsyncSession) -> list[Sport]:
    """Every sport, active or not, ordered by name then id (a short list)."""
    stmt = select(Sport).order_by(Sport.name, Sport.id).execution_options(populate_existing=True)
    return list((await session.scalars(stmt)).all())


async def list_all_venues(session: AsyncSession, sport_id: int | None = None) -> list[Venue]:
    """Every court, active or not, ordered by name then id; of one sport when given."""
    stmt = select(Venue).order_by(Venue.name, Venue.id).execution_options(populate_existing=True)
    if sport_id is not None:
        stmt = stmt.where(Venue.sport_id == sport_id)
    return list((await session.scalars(stmt)).all())


async def get_sport(session: AsyncSession, sport_id: int) -> Sport | None:
    """The sport with this id, active or not, without locking it; ``None`` if unknown."""
    return await session.get(Sport, sport_id, populate_existing=True)


async def lock_sport_names(session: AsyncSession) -> None:
    """Hold the sport-name advisory lock until the transaction ends (take it first)."""
    await session.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": SPORT_NAMES_LOCK_KEY})


async def lock_sport_for_update(session: AsyncSession, sport_id: int) -> Sport | None:
    """Lock and re-read a sport ``FOR UPDATE`` until the transaction ends, or ``None``.

    Waits for every booking in flight (they hold the sport ``FOR SHARE``), and only for those:
    closing the sport's gate first makes later bookings queue behind this transaction.
    """
    await session.execute(select(func.pg_advisory_xact_lock(SPORT_GATE_LOCK_CLASS, sport_id)))
    stmt = (
        select(Sport)
        .where(Sport.id == sport_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return (await session.execute(stmt)).scalar_one_or_none()


async def lock_venues_of_sport(session: AsyncSession, sport_id: int) -> list[Venue]:
    """Lock every court of a sport ``FOR UPDATE`` in ascending ``id`` order and re-read them."""
    stmt = (
        select(Venue)
        .where(Venue.sport_id == sport_id)
        .order_by(Venue.id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list((await session.scalars(stmt)).all())


async def add_sport(
    session: AsyncSession,
    *,
    name: str,
    daily_quota_override: int | None,
    slot_duration_override: int | None,
    is_active: bool,
) -> Sport:
    """Insert a sport and flush it (``uq_sports_name`` may raise ``IntegrityError``)."""
    sport = Sport(
        name=name,
        daily_quota_override=daily_quota_override,
        slot_duration_override=slot_duration_override,
        is_active=is_active,
    )
    session.add(sport)
    await session.flush()
    return sport


class SportRow(NamedTuple):
    """One sport with its open courts and the bookings still to come on it."""

    sport: Sport
    court_count: int
    upcoming_bookings_count: int


async def list_sports_with_counts(session: AsyncSession, now: datetime) -> list[SportRow]:
    """Every sport, open or closed, by name: its open courts and its upcoming bookings.

    Two queries however many sports there are: one grouped join for the courts, one grouped
    count of ``CONFIRMED`` bookings with ``end_time > now`` per sport.
    """
    courts = (
        select(Sport, func.count(Venue.id).filter(Venue.is_active.is_(True)))
        .outerjoin(Venue, Venue.sport_id == Sport.id)
        .group_by(Sport.id)
        .order_by(Sport.name, Sport.id)
        .execution_options(populate_existing=True)
    )
    upcoming = (
        select(Booking.sport_id, func.count())
        .where(Booking.status == BookingStatus.CONFIRMED, Booking.end_time > now)
        .group_by(Booking.sport_id)
    )
    counts = {sport_id: count for sport_id, count in await session.execute(upcoming)}
    return [
        SportRow(sport, court_count, counts.get(sport.id, 0))
        for sport, court_count in await session.execute(courts)
    ]


async def count_open_courts(session: AsyncSession, sport_id: int) -> int:
    """Open (``is_active``) courts of one sport."""
    stmt = select(func.count()).where(Venue.sport_id == sport_id, Venue.is_active.is_(True))
    return (await session.execute(stmt)).scalar_one()


async def count_upcoming_bookings(session: AsyncSession, sport_id: int, now: datetime) -> int:
    """``CONFIRMED`` bookings with ``end_time > now`` on any court of one sport."""
    stmt = select(func.count()).where(
        Booking.sport_id == sport_id,
        Booking.status == BookingStatus.CONFIRMED,
        Booking.end_time > now,
    )
    return (await session.execute(stmt)).scalar_one()


async def add_venues(session: AsyncSession, *, sport_id: int, names: Sequence[str]) -> list[Venue]:
    """Insert whole courts (``capacity`` 1, open) with these names in one batch and flush.

    ``uq_venues_sport_id_name`` may raise ``IntegrityError`` (the caller holds the sport lock, so
    only a name the plan did not see can trigger it).
    """
    venues = [Venue(sport_id=sport_id, name=name, capacity=1, is_active=True) for name in names]
    session.add_all(venues)
    await session.flush()
    return venues


class ClosureImpact(NamedTuple):
    """Bookings a closure would cancel: per court, in all, and the students they belong to."""

    per_venue: dict[int, int]
    bookings: int
    students: int


async def closure_impact(
    session: AsyncSession, venue_ids: Collection[int], now: datetime
) -> ClosureImpact:
    """Count the ``CONFIRMED`` bookings with ``end_time > now`` on these courts (no rows loaded).

    The preview of retiring courts or closing a sport: two grouped queries, so a sport with
    thousands of future bookings costs the same as one with none.
    """
    if not venue_ids:
        return ClosureImpact({}, 0, 0)
    where = (
        Booking.venue_id.in_(list(venue_ids)),
        Booking.status == BookingStatus.CONFIRMED,
        Booking.end_time > now,
    )
    per_venue = {
        venue_id: count
        for venue_id, count in await session.execute(
            select(Booking.venue_id, func.count()).where(*where).group_by(Booking.venue_id)
        )
    }
    students = (
        await session.execute(select(func.count(func.distinct(Booking.user_id))).where(*where))
    ).scalar_one()
    return ClosureImpact(per_venue, sum(per_venue.values()), students)


class SampleBooking(NamedTuple):
    booking_id: object
    student_name: str
    venue_name: str
    start_time: datetime
    end_time: datetime
    booked_by_staff: bool  # a staff member's own booking (ADR-017)


async def sample_closure_bookings(
    session: AsyncSession, venue_ids: Collection[int], now: datetime, *, limit: int
) -> list[SampleBooking]:
    """The first ``limit`` bookings a closure would cancel, by start time, with names."""
    if not venue_ids:
        return []
    stmt = (
        select(
            Booking.id,
            func.coalesce(User.full_name, User.email),
            Venue.name,
            Booking.start_time,
            Booking.end_time,
            booked_by_staff(),
        )
        .join(User, User.id == Booking.user_id)
        .join(Venue, Venue.id == Booking.venue_id)
        .where(
            Booking.venue_id.in_(list(venue_ids)),
            Booking.status == BookingStatus.CONFIRMED,
            Booking.end_time > now,
        )
        .order_by(Booking.start_time, Venue.name, Booking.id)
        .limit(limit)
    )
    return [SampleBooking(*row) for row in await session.execute(stmt)]
