"""Read-only aggregates for ``GET /admin/analytics`` (#73).

All counts are grouped in SQL by IST ``booking_date``. ``bookings`` means ``CONFIRMED`` +
``NO_SHOW``. The interval rows the utilisation needs (``CONFIRMED`` bookings and blocks, a few
columns each) are returned raw for ``app.services.analytics_utilization``.
"""

from dataclasses import dataclass
from datetime import date, datetime
from typing import Any

from sqlalchemy import Date, Integer, cast, distinct, extract, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.admin_block import AdminBlock
from app.models.audit_log import AuditLog
from app.models.booking import Booking
from app.models.enums import AuditAction, BookingStatus, Role
from app.models.sport import Sport, Venue
from app.models.user import User

_USES_QUOTA = (BookingStatus.CONFIRMED, BookingStatus.NO_SHOW)
_CANCELLED = (BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN)


@dataclass(frozen=True, slots=True)
class MonthCounts:
    month: str
    bookings: int
    played: int
    cancellations: int
    no_shows: int
    active_users: int


def _month(column: Any) -> Any:
    return func.to_char(column, "YYYY-MM")


async def month_counts(
    session: AsyncSession, first: date, last: date, now: datetime
) -> list[MonthCounts]:
    stmt = (
        select(
            _month(Booking.booking_date).label("month"),
            func.count().filter(Booking.status.in_(_USES_QUOTA)),
            func.count().filter(Booking.status == BookingStatus.CONFIRMED, Booking.end_time <= now),
            func.count().filter(Booking.status.in_(_CANCELLED)),
            func.count().filter(Booking.status == BookingStatus.NO_SHOW),
            func.count(distinct(Booking.user_id)).filter(Booking.status.in_(_USES_QUOTA)),
        )
        .where(Booking.booking_date.between(first, last))
        .group_by("month")
        .order_by("month")
    )
    return [MonthCounts(*row) for row in (await session.execute(stmt)).all()]


async def period_active_users(session: AsyncSession, first: date, last: date) -> int:
    stmt = select(func.count(distinct(Booking.user_id))).where(
        Booking.booking_date.between(first, last), Booking.status.in_(_USES_QUOTA)
    )
    return (await session.execute(stmt)).scalar_one()


async def new_users_by_month(session: AsyncSession, first: date, last: date) -> dict[str, int]:
    """Students created on an IST date in the range, per month."""
    created = func.timezone(IST.key, User.created_at)
    stmt = (
        select(_month(created).label("month"), func.count())
        .where(
            User.role == Role.STUDENT,
            cast(created, Date).between(first, last),
        )
        .group_by("month")
    )
    return {month: count for month, count in (await session.execute(stmt)).all()}


async def bookings_by_hour(session: AsyncSession, first: date, last: date) -> dict[int, int]:
    hour = cast(extract("hour", func.timezone(IST.key, Booking.start_time)), Integer)
    stmt = (
        select(hour.label("h"), func.count())
        .where(Booking.booking_date.between(first, last), Booking.status.in_(_USES_QUOTA))
        .group_by("h")
    )
    return {h: n for h, n in (await session.execute(stmt)).all()}


async def bookings_by_weekday(session: AsyncSession, first: date, last: date) -> dict[int, int]:
    """Monday = 0."""
    weekday = cast(extract("isodow", Booking.booking_date), Integer) - 1
    stmt = (
        select(weekday.label("d"), func.count())
        .where(Booking.booking_date.between(first, last), Booking.status.in_(_USES_QUOTA))
        .group_by("d")
    )
    return {d: n for d, n in (await session.execute(stmt)).all()}


async def bookings_by_venue(session: AsyncSession, first: date, last: date) -> dict[int, int]:
    stmt = (
        select(Booking.venue_id, func.count())
        .where(Booking.booking_date.between(first, last), Booking.status.in_(_USES_QUOTA))
        .group_by(Booking.venue_id)
    )
    return {v: n for v, n in (await session.execute(stmt)).all()}


async def courts(session: AsyncSession) -> list[tuple[Venue, Sport]]:
    stmt = (
        select(Venue, Sport)
        .join(Sport, Sport.id == Venue.sport_id)
        .order_by(Sport.name, Venue.name, Venue.id)
    )
    return [(v, s) for v, s in (await session.execute(stmt)).all()]


async def confirmed_intervals(
    session: AsyncSession, first: date, last: date
) -> list[tuple[int, datetime, datetime]]:
    stmt = select(Booking.venue_id, Booking.start_time, Booking.end_time).where(
        Booking.booking_date.between(first, last), Booking.status == BookingStatus.CONFIRMED
    )
    return [(v, s, e) for v, s, e in (await session.execute(stmt)).all()]


async def block_intervals(
    session: AsyncSession, first: date, last: date
) -> list[tuple[int, datetime, datetime]]:
    stmt = select(AdminBlock.venue_id, AdminBlock.start_time, AdminBlock.end_time).where(
        AdminBlock.block_date.between(first, last)
    )
    return [(v, s, e) for v, s, e in (await session.execute(stmt)).all()]


async def schedule_audit_details(session: AsyncSession) -> list[tuple[datetime, dict[str, Any]]]:
    """``(created_at, details)`` of every ``SETTINGS_UPDATED`` row that carries ``effective_at``
    (a schedule change), oldest first."""
    stmt = (
        select(AuditLog.created_at, AuditLog.details)
        .where(
            AuditLog.action_type == AuditAction.SETTINGS_UPDATED.value,
            AuditLog.details.has_key("effective_at"),
        )
        .order_by(AuditLog.created_at, AuditLog.id)
    )
    return [(c, d) for c, d in (await session.execute(stmt)).all()]


__all__ = [
    "MonthCounts",
    "block_intervals",
    "bookings_by_hour",
    "bookings_by_venue",
    "bookings_by_weekday",
    "confirmed_intervals",
    "courts",
    "month_counts",
    "new_users_by_month",
    "period_active_users",
    "schedule_audit_details",
]
