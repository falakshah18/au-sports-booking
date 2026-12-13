"""Block preemption: a block takes the whole court, so every overlapping booking is cancelled (#58).

Block create/edit (#64) calls ``lock_venues``, writes the block rows, then ``preempt``, all in its
own transaction; this module never commits. ``preempt`` cancels every ``CONFIRMED`` booking that
overlaps the block and has not ended (all spots, every student; a game in progress is included),
and queues one ``BOOKING_CANCELLED_BY_ADMIN`` email per student listing all of that student's
cancelled bookings. Quota is restored implicitly: only ``CONFIRMED`` and ``NO_SHOW`` use it.
``find_affected_bookings`` without ``lock`` is the read-only preview (#65).

Lock order (booking-engine.md §4; every writer takes locks in this order so none can deadlock):

- bookings (``book_spot``): ``users`` -> ``sports`` -> ``venues``
- undo no-show: ``users`` -> ``sports`` -> ``venues`` -> booking
- closing a sport or court: ``sports`` -> ``venues`` (id ascending) -> bookings
- blocks: ``venues`` (id ascending) -> bookings (id ascending); never ``users`` or ``sports``
- student/staff cancel and no-show: only the booking row (status re-checked under the lock)

Limitation: a booking stores no link to the block that cancelled it, so
``students_notified_by_block`` matches on court, overlap and ``cancellation_reason``; editing a
block's reason later resets its count.
"""

import uuid
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from itertools import groupby

from sqlalchemy import and_, distinct, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.models.admin_block import AdminBlock
from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Venue
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

__all__ = [
    "Interval",
    "PreemptionResult",
    "find_affected_bookings",
    "lock_venues",
    "preempt",
    "students_notified_by_block",
]

Interval = tuple[datetime, datetime]
"""A half-open ``[start, end)`` range of timezone-aware datetimes."""


@dataclass(frozen=True)
class PreemptionResult:
    """What ``preempt`` did, for the caller's ``BLOCK_*`` audit entry and API response."""

    cancelled_booking_ids: list[uuid.UUID]
    affected_bookings_count: int
    affected_students_count: int
    affected_dates: list[date]  # IST dates, ascending


async def lock_venues(session: AsyncSession, venue_ids: Collection[int]) -> None:
    """Lock the courts ``FOR UPDATE`` in ascending id order (ADR-008)."""
    stmt = (
        select(Venue.id).where(Venue.id.in_(list(venue_ids))).order_by(Venue.id).with_for_update()
    )
    await session.execute(stmt)


async def find_affected_bookings(
    session: AsyncSession,
    venue_ids: Collection[int],
    intervals: Sequence[Interval],
    now: datetime,
    *,
    lock: bool = False,
) -> list[Booking]:
    """``CONFIRMED`` bookings on the courts overlapping any interval that end after ``now``.

    Ordered by id, with ``user``, ``venue`` and ``sport`` loaded. ``lock=True`` takes
    ``FOR UPDATE`` on the booking rows only and re-reads their status under the lock.
    """
    for value in (now, *(point for interval in intervals for point in interval)):
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Intervals and now must be timezone-aware datetimes.")
    if any(start >= end for start, end in intervals):
        raise ValueError("Each interval must start before it ends.")
    if not intervals or not venue_ids:
        return []
    stmt = (
        select(Booking)
        .where(
            Booking.venue_id.in_(list(venue_ids)),
            Booking.status == BookingStatus.CONFIRMED,
            Booking.end_time > now,
            or_(
                *(
                    and_(Booking.start_time < end, Booking.end_time > start)
                    for start, end in intervals
                )
            ),
        )
        .order_by(Booking.id)
        .options(
            selectinload(Booking.user), selectinload(Booking.venue), selectinload(Booking.sport)
        )
        .execution_options(populate_existing=True)
    )
    if lock:
        stmt = stmt.with_for_update(of=Booking)
    return list((await session.scalars(stmt)).all())


async def preempt(
    session: AsyncSession,
    *,
    intervals: Sequence[Interval],
    venue_ids: Collection[int],
    reason: str,
    now: datetime,
) -> PreemptionResult:
    """Cancel every affected booking and queue one email per student; call after ``lock_venues``.

    Runs in the caller's transaction (no commit), so an error anywhere rolls the cancellations
    and the emails back together. Calling it again finds nothing and queues nothing.
    """
    bookings = await find_affected_bookings(session, venue_ids, intervals, now, lock=True)
    for booking in bookings:
        booking.status = BookingStatus.CANCELLED_BY_ADMIN
        booking.cancellation_reason = reason
    await session.flush()
    by_student = sorted(bookings, key=lambda b: b.user_id)
    for _, group in groupby(by_student, key=lambda b: b.user_id):
        student_bookings = list(group)
        await enqueue_booking_cancelled(
            session, student_bookings[0].user, student_bookings, reason, CancellationCause.BLOCK
        )
    return PreemptionResult(
        cancelled_booking_ids=[b.id for b in bookings],
        affected_bookings_count=len(bookings),
        affected_students_count=len({b.user_id for b in bookings}),
        affected_dates=sorted({b.booking_date for b in bookings}),
    )


async def students_notified_by_block(
    session: AsyncSession, block_ids: Collection[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """Distinct students per block with a ``CANCELLED_BY_ADMIN`` booking it explains (0 if none)."""
    counts = dict.fromkeys(block_ids, 0)
    if not counts:
        return counts
    stmt = (
        select(AdminBlock.id, func.count(distinct(Booking.user_id)))
        .join(
            Booking,
            and_(
                Booking.venue_id == AdminBlock.venue_id,
                Booking.status == BookingStatus.CANCELLED_BY_ADMIN,
                Booking.start_time < AdminBlock.end_time,
                Booking.end_time > AdminBlock.start_time,
                Booking.cancellation_reason == AdminBlock.reason,
            ),
        )
        .where(AdminBlock.id.in_(list(counts)))
        .group_by(AdminBlock.id)
    )
    counts.update({block_id: count for block_id, count in await session.execute(stmt)})
    return counts
