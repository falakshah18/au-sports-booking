"""Booking queries for the booking engine (M4): queries only, no business rules, no commits.

Capacity is counted over ``CONFIRMED`` bookings that overlap the requested ``[start, end)``
(half-open: ``start_time < end AND end_time > start``). When slots line up this equals "same
``start_time``"; it also catches bookings kept from before a mid-day change of opening hours or
slot length (ADR-008). Callers hold the venue row lock while they count and pick a spot.
"""

import uuid
from collections.abc import Collection
from datetime import date, datetime, timedelta
from typing import NamedTuple

from sqlalchemy import ColumnElement, and_, distinct, func, not_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased, selectinload

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue

# No booking is longer than this (ck_bookings_at_most_a_day), so one that overlaps a moment
# started less than this long before it. Without the bound an overlap check reads the court's
# whole history.
MAX_BOOKING_SPAN = timedelta(hours=24)


def _confirmed_overlapping(venue_id: int, start: datetime, end: datetime) -> ColumnElement[bool]:
    """``CONFIRMED`` bookings on ``venue_id`` overlapping ``[start, end)``.

    Aware datetimes and ``start < end`` only: an empty range overlaps nothing, but the plain
    comparison would match every booking around that instant.
    """
    for value in (start, end):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("start and end must be timezone-aware datetimes.")
    if start >= end:
        raise ValueError("start must be before end.")
    return and_(
        Booking.venue_id == venue_id,
        Booking.status == BookingStatus.CONFIRMED,
        Booking.start_time < end,
        Booking.start_time > start - MAX_BOOKING_SPAN,
        Booking.end_time > start,
    )


async def count_confirmed_overlapping(
    session: AsyncSession, venue_id: int, start: datetime, end: datetime
) -> int:
    """Number of ``CONFIRMED`` bookings (spots taken) on the court overlapping ``[start, end)``."""
    stmt = (
        select(func.count())
        .select_from(Booking)
        .where(_confirmed_overlapping(venue_id, start, end))
    )
    return (await session.execute(stmt)).scalar_one()


async def taken_spot_numbers(
    session: AsyncSession, venue_id: int, start: datetime, end: datetime
) -> set[int]:
    """``spot_no`` of each ``CONFIRMED`` booking on the court overlapping ``[start, end)``."""
    stmt = select(Booking.spot_no).where(_confirmed_overlapping(venue_id, start, end))
    return set((await session.scalars(stmt)).all())


async def user_has_confirmed_overlapping(
    session: AsyncSession, user_id: uuid.UUID, venue_id: int, start: datetime, end: datetime
) -> bool:
    """Whether the user has a ``CONFIRMED`` spot on the court overlapping ``[start, end)``."""
    stmt = select(
        select(Booking.id)
        .where(_confirmed_overlapping(venue_id, start, end), Booking.user_id == user_id)
        .exists()
    )
    return bool((await session.execute(stmt)).scalar_one())


async def count_confirmed_not_ended_by_date(
    session: AsyncSession, now: datetime, sport_id: int | None = None
) -> dict[date, int]:
    """``CONFIRMED`` bookings on every court whose ``end_time`` is after ``now``, per IST date.

    For the Booking rules warning that bookings keep their times when the hours change (#69).
    Dates with none are left out, so ``{}`` means no booking is still to come or running.
    ``sport_id`` limits the count to one sport (#66).
    """
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("now must be a timezone-aware datetime.")
    stmt = (
        select(Booking.booking_date, func.count())
        .where(Booking.status == BookingStatus.CONFIRMED, Booking.end_time > now)
        .group_by(Booking.booking_date)
    )
    if sport_id is not None:
        stmt = stmt.where(Booking.sport_id == sport_id)
    return {booking_date: count for booking_date, count in await session.execute(stmt)}


async def add_booking(
    session: AsyncSession,
    *,
    user_id: uuid.UUID,
    venue_id: int,
    sport_id: int,
    booking_date: date,
    start: datetime,
    end: datetime,
    spot_no: int,
    created_at: datetime,
    player_count: int | None = None,
) -> Booking:
    """Insert a ``CONFIRMED`` booking and flush; never commits.

    A flush that hits ``uq_bookings_venue_start_user`` or ``uq_bookings_venue_start_spot`` raises
    ``IntegrityError`` for the service to map (``app.db.errors.map_integrity_error``).
    """
    booking = Booking(
        user_id=user_id,
        venue_id=venue_id,
        sport_id=sport_id,
        booking_date=booking_date,
        start_time=start,
        end_time=end,
        spot_no=spot_no,
        player_count=player_count,
        status=BookingStatus.CONFIRMED,
        created_at=created_at,
    )
    session.add(booking)
    await session.flush()
    return booking


def lowest_free_spot(taken: set[int], capacity: int) -> int | None:
    """Lowest spot number in ``1..capacity`` not in ``taken``; ``None`` when every spot is taken.

    Numbers above ``capacity`` (kept after a capacity cut) are ignored.
    """
    return next((spot for spot in range(1, capacity + 1) if spot not in taken), None)


class DayBooking(NamedTuple):
    """The few columns the slot grid reads from a booking; never a user's profile."""

    id: uuid.UUID
    user_id: uuid.UUID
    venue_id: int
    sport_id: int
    start_time: datetime
    end_time: datetime
    status: BookingStatus


async def list_confirmed_for_venues_on_day(
    session: AsyncSession, venue_ids: Collection[int], booking_date: date
) -> list[DayBooking]:
    """``CONFIRMED`` bookings on the courts for one IST date (``idx_bookings_venue_date``).

    Ordered by start time, then id. For counting spots and finding the caller's own booking.
    """
    stmt = (
        select(
            Booking.id,
            Booking.user_id,
            Booking.venue_id,
            Booking.sport_id,
            Booking.start_time,
            Booking.end_time,
            Booking.status,
        )
        .where(
            Booking.venue_id.in_(list(venue_ids)),
            Booking.booking_date == booking_date,
            Booking.status == BookingStatus.CONFIRMED,
        )
        .order_by(Booking.start_time, Booking.id)
    )
    return [DayBooking(*row) for row in await session.execute(stmt)]


async def list_quota_bookings_for_user_on_day(
    session: AsyncSession, user_id: uuid.UUID, booking_date: date
) -> list[DayBooking]:
    """The user's ``CONFIRMED`` bookings (the ones that use quota) on one date.

    Uses ``idx_bookings_user_date_sport``. Cancelled bookings are not returned.
    """
    stmt = (
        select(
            Booking.id,
            Booking.user_id,
            Booking.venue_id,
            Booking.sport_id,
            Booking.start_time,
            Booking.end_time,
            Booking.status,
        )
        .where(
            Booking.user_id == user_id,
            Booking.booking_date == booking_date,
            Booking.status == BookingStatus.CONFIRMED,
        )
        .order_by(Booking.start_time, Booking.id)
    )
    return [DayBooking(*row) for row in await session.execute(stmt)]


async def lock_confirmed_for_user_ending_after(
    session: AsyncSession,
    user_id: uuid.UUID,
    after: datetime,
    *,
    dated_after: date | None = None,
) -> list[Booking]:
    """The user's ``CONFIRMED`` bookings with ``end_time > after``, locked ``FOR UPDATE``.

    With ``dated_after`` only those whose ``booking_date`` is later than it (a shortened
    ``verified_until``, #42).

    In ascending ``id`` order (booking-engine.md §4 lock order), with the court and sport loaded
    for the cancellation email. The status is re-read under the lock (``populate_existing``), so a
    booking a concurrent self-cancel or staff action just changed is not returned.
    """
    stmt = (
        select(Booking)
        .where(
            Booking.user_id == user_id,
            Booking.status == BookingStatus.CONFIRMED,
            Booking.end_time > after,
        )
        .order_by(Booking.id)
        .with_for_update()
        .options(selectinload(Booking.venue), selectinload(Booking.sport))
        .execution_options(populate_existing=True)
    )
    if dated_after is not None:
        stmt = stmt.where(Booking.booking_date > dated_after)
    return list((await session.scalars(stmt)).all())


async def count_confirmed_ending_after_by_user(
    session: AsyncSession, user_ids: Collection[uuid.UUID], after: datetime
) -> dict[uuid.UUID, int]:
    """``CONFIRMED`` bookings with ``end_time > after``, counted per user in ``user_ids``.

    The bookings ``cancel_student_bookings`` would cancel if the user lost access now (Staff &
    roles says how many before a removal). Users with none are left out.
    """
    if not user_ids:
        return {}
    stmt = (
        select(Booking.user_id, func.count())
        .where(
            Booking.user_id.in_(list(user_ids)),
            Booking.status == BookingStatus.CONFIRMED,
            Booking.end_time > after,
        )
        .group_by(Booking.user_id)
    )
    return {user_id: count for user_id, count in (await session.execute(stmt)).tuples()}


async def count_expiry_cancellations_after(
    session: AsyncSession, user_id: uuid.UUID, after: date
) -> int:
    """The user's bookings cancelled as ``VERIFICATION_EXPIRED`` and dated after ``after``."""
    stmt = select(func.count()).where(
        Booking.user_id == user_id,
        Booking.status == BookingStatus.CANCELLED_BY_ADMIN,
        Booking.cancellation_reason == "VERIFICATION_EXPIRED",
        Booking.booking_date > after,
    )
    return await session.scalar(stmt) or 0


async def lock_own_booking(
    session: AsyncSession, booking_id: uuid.UUID, user_id: uuid.UUID
) -> Booking | None:
    """The user's own booking locked ``FOR UPDATE`` with its court and sport, else ``None``.

    Filtering by ``user_id`` makes another student's id look missing (no probing). The row is
    re-read under the lock (``populate_existing``), so a status a concurrent transition just
    committed is seen.
    """
    stmt = (
        select(Booking)
        .where(Booking.id == booking_id, Booking.user_id == user_id)
        .with_for_update()
        .options(selectinload(Booking.venue), selectinload(Booking.sport))
        .execution_options(populate_existing=True)
    )
    return (await session.scalars(stmt)).one_or_none()


class HomeBookingCounts(NamedTuple):
    """The booking numbers of the staff Home ``today`` card (#62); counts only, never who."""

    bookings_today: int
    bookings_same_weekday_last_week: int
    courts_in_use_now: int
    cancellations_today: int
    players_today: int


_USES_QUOTA = (BookingStatus.CONFIRMED,)
_CANCELLED = (BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN)


async def home_booking_counts(
    session: AsyncSession, *, today: date, last_week: date, now: datetime
) -> HomeBookingCounts:
    """Every booking number of the staff Home in one aggregate query over two dates.

    By ``booking_date``: ``CONFIRMED`` on ``today`` and on ``last_week``, and
    ``CANCELLED_BY_USER`` + ``CANCELLED_BY_ADMIN`` on ``today``.
    In progress at ``now``: the number of distinct courts with a ``CONFIRMED`` booking where
    ``start_time <= now < end_time``. ``now`` must fall on ``today`` (IST): a booking never
    crosses midnight, so every booking in progress then is dated ``today``.
    """
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("now must be a timezone-aware datetime.")
    on_today = Booking.booking_date == today
    in_progress = and_(
        Booking.status == BookingStatus.CONFIRMED,
        Booking.start_time <= now,
        Booking.end_time > now,
    )
    stmt = select(
        func.count().filter(on_today, Booking.status.in_(_USES_QUOTA)),
        func.count().filter(Booking.booking_date == last_week, Booking.status.in_(_USES_QUOTA)),
        func.count(distinct(Booking.venue_id)).filter(in_progress),
        func.count().filter(on_today, Booking.status.in_(_CANCELLED)),
        func.coalesce(
            func.sum(Booking.player_count).filter(on_today, Booking.status.in_(_USES_QUOTA)), 0
        ),
    ).where(Booking.booking_date.in_((today, last_week)))
    return HomeBookingCounts(*(await session.execute(stmt)).one())


async def get_booking(session: AsyncSession, booking_id: uuid.UUID) -> Booking | None:
    """One booking by id, no lock (to find the rows to lock), or ``None``."""
    return await session.get(Booking, booking_id)


async def lock_booking(session: AsyncSession, booking_id: uuid.UUID) -> Booking | None:
    """Lock and re-read one booking ``FOR UPDATE``, or ``None``; its student, court and sport
    are loaded for the response, the audit row and the cancellation email.

    The status is re-read under the lock (``populate_existing``), so a concurrent self-cancel or
    staff action that just committed is seen (booking-engine.md §4).
    """
    stmt = (
        select(Booking)
        .where(Booking.id == booking_id)
        .with_for_update(of=Booking)
        .options(
            selectinload(Booking.user), selectinload(Booking.venue), selectinload(Booking.sport)
        )
        .execution_options(populate_existing=True)
    )
    return (await session.scalars(stmt)).one_or_none()


async def list_confirmed_for_venues_ending_after(
    session: AsyncSession, venue_ids: Collection[int], after: datetime, *, lock: bool
) -> list[Booking]:
    """``CONFIRMED`` bookings on the courts with ``end_time > after``, in ascending ``id`` order.

    The closure query (#66): every spot, in-progress games included, with the student, court and
    sport loaded for the cancellation email. ``lock=True`` takes them ``FOR UPDATE`` and re-reads
    the status under the lock, so a concurrent self-cancel is never overwritten; ``lock=False`` is
    the read-only preview. No court ids returns ``[]``.
    """
    if not venue_ids:
        return []
    stmt = (
        select(Booking)
        .where(
            Booking.venue_id.in_(list(venue_ids)),
            Booking.status == BookingStatus.CONFIRMED,
            Booking.end_time > after,
        )
        .order_by(Booking.id)
        .options(
            selectinload(Booking.user),
            selectinload(Booking.venue),
            selectinload(Booking.sport),
        )
        .execution_options(populate_existing=True)
    )
    if lock:
        # of=Booking: the eager loads are separate queries, but be explicit.
        stmt = stmt.with_for_update(of=Booking)
    return list((await session.scalars(stmt)).all())


class MyBookingRow(NamedTuple):
    """One of the caller's own bookings with its court, sport and the slot's spot count."""

    booking: Booking
    venue_name: str
    sport_name: str
    capacity: int
    booked_count: int


async def list_my_bookings(
    session: AsyncSession, user_id: uuid.UUID, now: datetime, *, past_limit: int
) -> tuple[list[MyBookingRow], list[MyBookingRow]]:
    """The user's own bookings as ``(upcoming, past)``; never anyone else's.

    Upcoming = ``CONFIRMED`` with ``end_time > now``, soonest first. Past = every other booking
    of the user, newest first, at most ``past_limit``. ``booked_count`` is the number of
    ``CONFIRMED`` bookings on the court overlapping the booking's window now (the caller
    included), computed in the same query; counts only, no other user's column is selected.
    """
    if now.tzinfo is None or now.utcoffset() is None:
        raise ValueError("now must be a timezone-aware datetime.")
    other = aliased(Booking)
    booked = (
        select(func.count())
        .where(
            other.venue_id == Booking.venue_id,
            other.status == BookingStatus.CONFIRMED,
            other.start_time < Booking.end_time,
            other.start_time > Booking.start_time - MAX_BOOKING_SPAN,
            other.end_time > Booking.start_time,
        )
        .correlate(Booking)
        .scalar_subquery()
    )
    base = (
        select(Booking, Venue.name, Sport.name, Venue.capacity, booked)
        .join(Venue, Venue.id == Booking.venue_id)
        .join(Sport, Sport.id == Booking.sport_id)
        .where(Booking.user_id == user_id)
    )
    is_upcoming = and_(Booking.status == BookingStatus.CONFIRMED, Booking.end_time > now)
    upcoming = base.where(is_upcoming).order_by(Booking.start_time, Booking.id)
    past = (
        base.where(not_(is_upcoming))
        .order_by(Booking.start_time.desc(), Booking.id.desc())
        .limit(past_limit)
    )
    return (
        [MyBookingRow(*row) for row in await session.execute(upcoming)],
        [MyBookingRow(*row) for row in await session.execute(past)],
    )
