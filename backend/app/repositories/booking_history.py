"""Reads behind booking History (#70): queries only, no commits.

Staff-only data (names and emails): never handed to a student-facing endpoint and never
logged. The list, the totals and the exports share one filter, so a CSV always has as many rows
as the JSON ``total``.
"""

import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass
from datetime import date, datetime
from typing import Any, NamedTuple

from sqlalchemy import ColumnElement, Select, and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue
from app.models.user import User
from app.repositories.staff_bookings import booked_by_staff
from app.repositories.users import LIKE_ESCAPE, escape_like
from app.schemas.history import HistoryOutcome, HistoryStatus

CANCELLED = (BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN)
STREAM_BATCH = 500


def statuses_for(values: list[HistoryStatus]) -> frozenset[BookingStatus]:
    """The booking statuses a ``status`` filter names: any of them; ``CANCELLED`` is both."""
    out: set[BookingStatus] = set()
    for value in values:
        out.update(CANCELLED if value is HistoryStatus.CANCELLED else {BookingStatus(value.value)})
    return frozenset(out)


@dataclass(frozen=True, slots=True)
class HistoryFilters:
    """Filters of History; ``None`` means "any". ``now`` splits played from upcoming."""

    now: datetime
    user_id: uuid.UUID | None = None
    sport_id: int | None = None
    venue_id: int | None = None
    statuses: frozenset[BookingStatus] | None = None
    outcome: HistoryOutcome | None = None
    from_date: date | None = None
    to_date: date | None = None
    q: str | None = None


class HistoryRecord(NamedTuple):
    booking_id: uuid.UUID
    booking_date: date
    start_time: datetime
    end_time: datetime
    sport_id: int
    sport_name: str
    venue_id: int
    venue_name: str
    user_id: uuid.UUID
    full_name: str | None
    email: str
    spot_no: int
    player_count: int | None
    status: BookingStatus
    cancellation_reason: str | None
    created_at: datetime
    # A staff member's own booking (``app.repositories.staff_bookings``, ADR-017).
    booked_by_staff: bool


class SummaryCounts(NamedTuple):
    bookings: int
    played: int
    cancellations: int


def _conditions(f: HistoryFilters) -> list[ColumnElement[bool]]:
    played = and_(Booking.status == BookingStatus.CONFIRMED, Booking.end_time <= f.now)
    upcoming = and_(Booking.status == BookingStatus.CONFIRMED, Booking.end_time > f.now)
    conditions: list[ColumnElement[bool]] = []
    if f.user_id is not None:
        conditions.append(Booking.user_id == f.user_id)
    if f.sport_id is not None:
        conditions.append(Booking.sport_id == f.sport_id)
    if f.venue_id is not None:
        conditions.append(Booking.venue_id == f.venue_id)
    if f.statuses is not None:
        conditions.append(Booking.status.in_(sorted(f.statuses)))
    if f.outcome is HistoryOutcome.PLAYED:
        conditions.append(played)
    elif f.outcome is HistoryOutcome.UPCOMING:
        conditions.append(upcoming)
    elif f.outcome is HistoryOutcome.CANCELLED:
        conditions.append(Booking.status.in_(CANCELLED))
    if f.from_date is not None:
        conditions.append(Booking.booking_date >= f.from_date)
    if f.to_date is not None:
        conditions.append(Booking.booking_date <= f.to_date)
    if f.q:
        # Bound parameter, matched literally (% and _ escaped).
        pattern = f"%{escape_like(f.q)}%"
        conditions.append(
            or_(
                User.full_name.ilike(pattern, escape=LIKE_ESCAPE),
                User.email.ilike(pattern, escape=LIKE_ESCAPE),
            )
        )
    return conditions


def _base(columns: list[Any]) -> Select[Any]:
    return (
        select(*columns)
        .select_from(Booking)
        .join(User, User.id == Booking.user_id)
        .join(Sport, Sport.id == Booking.sport_id)
        .join(Venue, Venue.id == Booking.venue_id)
    )


def _rows_statement(f: HistoryFilters) -> Select[Any]:
    stmt = _base(
        [
            Booking.id,
            Booking.booking_date,
            Booking.start_time,
            Booking.end_time,
            Sport.id,
            Sport.name,
            Venue.id,
            Venue.name,
            User.id,
            User.full_name,
            User.email,
            Booking.spot_no,
            Booking.player_count,
            Booking.status,
            Booking.cancellation_reason,
            Booking.created_at,
            booked_by_staff(),
        ]
    )
    return stmt.where(*_conditions(f)).order_by(
        Booking.start_time.desc(), Booking.created_at.desc(), Booking.id.desc()
    )


async def count_rows(session: AsyncSession, f: HistoryFilters) -> int:
    """How many bookings match."""
    stmt = _base([func.count()]).where(*_conditions(f))
    return int((await session.execute(stmt)).scalar_one())


async def list_page(
    session: AsyncSession, f: HistoryFilters, *, page: int, page_size: int
) -> list[HistoryRecord]:
    """One page, newest start first."""
    stmt = _rows_statement(f).limit(page_size).offset((page - 1) * page_size)
    return [HistoryRecord._make(row) for row in (await session.execute(stmt)).all()]


async def stream_rows(
    session: AsyncSession, f: HistoryFilters
) -> AsyncGenerator[list[HistoryRecord]]:
    """Every matching row through a server-side cursor, in batches of up to ``STREAM_BATCH``."""
    result = await session.stream(_rows_statement(f).execution_options(yield_per=STREAM_BATCH))
    try:
        async for partition in result.partitions():
            yield [HistoryRecord._make(row) for row in partition]
    finally:
        await result.close()


async def summarize(session: AsyncSession, f: HistoryFilters) -> SummaryCounts:
    """Bookings, played and cancellations over the same filters."""
    played = func.count().filter(
        and_(Booking.status == BookingStatus.CONFIRMED, Booking.end_time <= f.now)
    )
    cancelled = func.count().filter(Booking.status.in_(CANCELLED))
    stmt = _base([func.count(), played, cancelled]).where(*_conditions(f))
    row = (await session.execute(stmt)).one()
    bookings, played_count, cancelled_count = (int(value) for value in row)
    return SummaryCounts(bookings, played_count, cancelled_count)
