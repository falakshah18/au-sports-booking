"""Reads behind the staff roster and the Today board (#55, #63): queries only, no commits.

Staff-only data: these rows carry players' names and emails, so they are never handed to a
student-facing endpoint and never logged. Plain reads, no row locks.
"""

import uuid
from collections.abc import Collection
from datetime import date, datetime
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue
from app.models.user import User


class RosterCourt(NamedTuple):
    """A court, active or not, with the sport fields the roster and slot generator need."""

    venue_id: int
    venue_name: str
    capacity: int
    sport_id: int
    sport_name: str
    slot_duration_override: int | None


class RosterBooking(NamedTuple):
    """One ``CONFIRMED`` booking with its player's name and email."""

    booking_id: uuid.UUID
    venue_id: int
    user_id: uuid.UUID
    start_time: datetime
    end_time: datetime
    spot_no: int
    created_at: datetime
    full_name: str | None
    email: str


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


async def list_roster_bookings(
    session: AsyncSession, venue_ids: Collection[int], booking_date: date
) -> list[RosterBooking]:
    """``CONFIRMED`` bookings on the courts for one IST date, in one query.

    Cancelled bookings are only in History. Joined with the player (name and email). Uses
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
            Booking.created_at,
            User.full_name,
            User.email,
        )
        .join(User, User.id == Booking.user_id)
        .where(
            Booking.venue_id.in_(list(venue_ids)),
            Booking.booking_date == booking_date,
            Booking.status == BookingStatus.CONFIRMED,
        )
        .order_by(Booking.venue_id, Booking.start_time, Booking.id)
    )
    # _make: a 9-column select is past the arity SQLAlchemy's Row types spell out.
    return [RosterBooking._make(row) for row in await session.execute(stmt)]
