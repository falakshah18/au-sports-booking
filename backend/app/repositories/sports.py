"""Queries on ``sports`` and ``venues``: reads only, no business rules, no commits.

Plain reads take no row locks. The booking transaction (#51) locks ``users`` -> ``sports`` ->
``venues`` in that order with ``lock_sport_shared`` and ``lock_venue``
(booking-engine.md section 3).
"""

from collections.abc import Sequence
from datetime import date, datetime
from typing import Final

from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue

SPORT_NAMES_LOCK_KEY: Final = 0x53504F52
"""``pg_advisory_xact_lock`` key that serialises sport creation and renames ("SPOR" in hex).

``uq_sports_name`` compares names exactly; the case-insensitive check is a read of every sport,
so two writes must not run it at the same time. Take it before any row lock.
"""
VENUE_NAMES_LOCK_NAMESPACE: Final = 0x56454E55
"""First key of the per-sport advisory lock that serialises court creation and renames ("VENU")."""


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
    """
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


async def lock_venue_names(session: AsyncSession, sport_id: int) -> None:
    """Hold the court-name advisory lock of one sport until the transaction ends."""
    await session.execute(
        text("SELECT pg_advisory_xact_lock(:ns, :sport_id)"),
        {"ns": VENUE_NAMES_LOCK_NAMESPACE, "sport_id": sport_id},
    )


async def lock_sport_for_update(session: AsyncSession, sport_id: int) -> Sport | None:
    """Lock and re-read a sport ``FOR UPDATE`` until the transaction ends, or ``None``.

    Waits for every booking in flight (they hold the sport ``FOR SHARE``).
    """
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


async def add_venue(
    session: AsyncSession, *, sport_id: int, name: str, capacity: int, is_active: bool
) -> Venue:
    """Insert a court and flush it (``uq_venues_sport_id_name`` may raise ``IntegrityError``)."""
    venue = Venue(sport_id=sport_id, name=name, capacity=capacity, is_active=is_active)
    session.add(venue)
    await session.flush()
    return venue


async def upcoming_booking_counts(
    session: AsyncSession, now: datetime, venue_ids: Sequence[int] | None = None
) -> dict[int, int]:
    """``CONFIRMED`` bookings with ``end_time > now`` per court: ``{venue_id: count}``.

    Courts with none are absent (read them as ``0``). ``venue_ids`` limits the courts counted.
    """
    stmt = (
        select(Booking.venue_id, func.count())
        .where(Booking.status == BookingStatus.CONFIRMED, Booking.end_time > now)
        .group_by(Booking.venue_id)
    )
    if venue_ids is not None:
        stmt = stmt.where(Booking.venue_id.in_(venue_ids))
    return {venue_id: count for venue_id, count in await session.execute(stmt)}


async def count_slots_over_capacity(
    session: AsyncSession, venue_id: int, capacity: int, now: datetime, last_date: date
) -> int:
    """Slots on the court (same start and end) with more ``CONFIRMED`` bookings than ``capacity``.

    Only bookings that have not ended and are dated up to ``last_date`` (the end of the booking
    window) count.
    """
    per_slot = (
        select(Booking.start_time)
        .where(
            Booking.venue_id == venue_id,
            Booking.status == BookingStatus.CONFIRMED,
            Booking.end_time > now,
            Booking.booking_date <= last_date,
        )
        .group_by(Booking.start_time, Booking.end_time)
        .having(func.count() > capacity)
        .subquery()
    )
    return (await session.execute(select(func.count()).select_from(per_slot))).scalar_one()
