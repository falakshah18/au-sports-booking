"""Reads behind the staff roster and the Today board (#55, #63): queries only, no commits.

Staff-only data: these rows carry players' names and emails, so they are never handed to a
student-facing endpoint and never logged. Plain reads, no row locks.
"""

import uuid
from collections.abc import Collection
from datetime import date, datetime
from typing import NamedTuple

from sqlalchemy import and_, exists, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue
from app.models.user import User
from app.repositories.staff_bookings import booked_by_staff


class RosterCourt(NamedTuple):
    """A court, active or not, with the sport fields the roster and slot generator need."""

    venue_id: int
    venue_name: str
    capacity: int
    sport_id: int
    sport_name: str
    slot_duration_override: int | None


class BoardCourt(NamedTuple):
    """A court on the Today board: ``is_active`` is false when the court or its sport is closed."""

    court: RosterCourt
    is_active: bool


class RosterBooking(NamedTuple):
    """One ``CONFIRMED`` booking with its player's name and email."""

    booking_id: uuid.UUID
    venue_id: int
    user_id: uuid.UUID
    start_time: datetime
    end_time: datetime
    spot_no: int
    player_count: int | None
    created_at: datetime
    full_name: str | None
    email: str
    # A staff member's own booking (``app.repositories.staff_bookings``).
    booked_by_staff: bool


async def list_courts(session: AsyncSession, venue_ids: Collection[int]) -> list[RosterCourt]:
    """The courts with these ids, active or not, with their sport; one query, ordered by id.

    Unknown ids are left out.
    """
    stmt = (
        select(
            Venue.id,
            Venue.name,
            Venue.capacity,
            Sport.id,
            Sport.name,
            Sport.slot_duration_override,
        )
        .join(Sport, Sport.id == Venue.sport_id)
        .where(Venue.id.in_(list(venue_ids)))
        .order_by(Venue.id)
    )
    return [RosterCourt(*row) for row in await session.execute(stmt)]


async def list_board_courts(
    session: AsyncSession, board_date: date, *, sport_id: int | None = None
) -> list[BoardCourt] | None:
    """The courts of the Today board for one IST date, in one query.

    Every open court of an open sport, plus any other court (closed itself, or under a closed
    sport) that has a ``CONFIRMED`` booking on ``board_date``: closing a court cancels its later
    bookings, so what is left are the games that had ended before it closed. Ordered by sport name,
    then court name (ids break ties).

    With ``sport_id``, only that sport's courts, and ``None`` when no sport has that id (open or
    closed). The sport check shares the query: the sport is the outer side of a left join, so a
    known sport with no court on the board gives one row without a court, and ``[]``.
    """
    open_court = and_(Venue.is_active.is_(True), Sport.is_active.is_(True))
    has_games = exists().where(
        Booking.venue_id == Venue.id,
        Booking.booking_date == board_date,
        Booking.status == BookingStatus.CONFIRMED,
    )
    on_board = and_(Venue.sport_id == Sport.id, or_(open_court, has_games))
    stmt = select(
        Venue.id,
        Venue.name,
        Venue.capacity,
        Sport.id,
        Sport.name,
        Sport.slot_duration_override,
        Venue.is_active,
        Sport.is_active,
    ).order_by(Sport.name, Sport.id, Venue.name, Venue.id)
    if sport_id is None:
        stmt = stmt.select_from(Sport).join(Venue, on_board)
    else:
        stmt = stmt.select_from(Sport).outerjoin(Venue, on_board).where(Sport.id == sport_id)
    rows = (await session.execute(stmt)).all()
    if sport_id is not None and not rows:
        return None
    courts: list[BoardCourt] = []
    for venue_id, name, capacity, court_sport_id, sport_name, override, open_, sport_open in rows:
        if venue_id is None:  # the left-joined row of a sport with no court on the board
            continue
        court = RosterCourt(venue_id, name, capacity, court_sport_id, sport_name, override)
        courts.append(BoardCourt(court, open_ and sport_open))
    return courts


async def list_roster_bookings(
    session: AsyncSession, venue_ids: Collection[int], booking_date: date
) -> list[RosterBooking]:
    """``CONFIRMED`` bookings on the courts for one IST date, in one query.

    Cancelled bookings are only in History. Joined with the player (name and email) and whether
    it is a staff member's own booking (ADR-017). Uses
    ``idx_bookings_venue_date``. Ordered by court, start time, then booking id.
    """
    stmt = (
        select(
            Booking.id,
            Booking.venue_id,
            Booking.user_id,
            Booking.start_time,
            Booking.end_time,
            Booking.spot_no,
            Booking.player_count,
            Booking.created_at,
            User.full_name,
            User.email,
            booked_by_staff(),
        )
        .join(User, User.id == Booking.user_id)
        .where(
            Booking.venue_id.in_(list(venue_ids)),
            Booking.booking_date == booking_date,
            Booking.status == BookingStatus.CONFIRMED,
        )
        .order_by(Booking.venue_id, Booking.start_time, Booking.id)
    )
    # _make: an 11-column select is past the arity SQLAlchemy's Row types spell out.
    return [RosterBooking._make(row) for row in await session.execute(stmt)]
