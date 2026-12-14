"""Block preemption: a block takes the whole court, so every overlapping booking is cancelled (#58).

Block create/edit (#64) calls ``lock_venues``, writes the block rows, then ``preempt``, all in its
own transaction; this module never commits. ``preempt`` cancels every ``CONFIRMED`` booking that
overlaps one of the block rows just written and has not ended (all spots, every student; a game
in progress is included), stores that block row on the booking (``cancelled_by_block_id``,
decision G39), and queues one ``BOOKING_CANCELLED_BY_ADMIN`` email (cause ``BLOCK``) per student
listing all of that student's cancelled bookings. Quota is restored implicitly: only
``CONFIRMED`` and ``NO_SHOW`` use it.

The clash preview (#65) asks the same question without writing: ``find_affected_bookings``
without ``lock``, then ``bookings_under_blocks`` with the rows as they would be after the save
(``blocks_overlapping`` minus the rows an edit moves, plus the planned rows), so the preview lists
exactly the bookings the save would cancel when nothing changes in between.

Which rows count as "just written": the ``admin_blocks`` rows on ``venue_ids`` that overlap one
of ``intervals``. Blocks on one court never overlap (``ex_admin_blocks_no_overlap``), so on each
court those are the rows this save wrote. A booking is cancelled only when such a row on its own
court covers it: a court and interval pair the caller wrote no row for (``venue_ids`` x
``intervals`` is wider than the rows after a series lost a row) is left alone. A booking under
two touching rows cites the one that starts first.

Lock order (booking-engine.md §4; the global order is users -> sports -> venues -> bookings, and
every writer takes a prefix or a tail of it, so none can deadlock):

- bookings (``book_spot``): ``users`` -> ``sports`` -> ``venues``
- undo no-show: ``users`` -> ``sports`` -> ``venues`` -> booking
- closing a sport or court: ``sports`` -> ``venues`` (id ascending) -> bookings
- blocks: ``venues`` (id ascending) -> bookings (id ascending); never ``users`` or ``sports``
- student/staff cancel and no-show: only the booking row (status re-checked under the lock)

``students_notified_by_block`` and ``students_notified_by_block_groups`` count distinct students
through the stored link, so editing a block's reason (or moving it) keeps the count; deleting a
block clears the link (``ON DELETE SET NULL``) and its bookings stay cancelled.
"""

import uuid
from collections import defaultdict
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from itertools import groupby

from sqlalchemy import ColumnElement, and_, distinct, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute, selectinload

from app.models.admin_block import BLOCK_REASON_MAX_LENGTH, AdminBlock
from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.sport import Venue
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

__all__ = [
    "BlockSpan",
    "Interval",
    "PreemptionResult",
    "blocks_overlapping",
    "bookings_under_blocks",
    "find_affected_bookings",
    "lock_venues",
    "preempt",
    "students_notified_by_block",
    "students_notified_by_block_groups",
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


@dataclass(frozen=True, slots=True)
class BlockSpan:
    """One block row's court and ``[start_time, end_time)``; ``id`` is ``None`` for a row the
    preview plans but has not written."""

    id: uuid.UUID | None
    venue_id: int
    start_time: datetime
    end_time: datetime


def _check_reason(reason: str) -> None:
    """The reason is copied into each booking and the email: never blank, at most 120 (H22)."""
    if not reason.strip():
        raise ValueError("A block reason can't be blank.")
    if len(reason) > BLOCK_REASON_MAX_LENGTH:
        raise ValueError(
            f"A block reason is at most {BLOCK_REASON_MAX_LENGTH} characters, got {len(reason)}."
        )


def _overlaps_any(
    start_col: InstrumentedAttribute[datetime],
    end_col: InstrumentedAttribute[datetime],
    intervals: Sequence[Interval],
) -> ColumnElement[bool]:
    """``[start_col, end_col)`` overlaps at least one interval (half-open: touching is not)."""
    return or_(*(and_(start_col < end, end_col > start) for start, end in intervals))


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
            _overlaps_any(Booking.start_time, Booking.end_time, intervals),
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


async def blocks_overlapping(
    session: AsyncSession,
    venue_ids: Collection[int],
    intervals: Sequence[Interval],
    *,
    exclude_ids: Collection[uuid.UUID] = (),
) -> list[BlockSpan]:
    """The block rows on ``venue_ids`` overlapping any interval, earliest start first.

    Called by ``preempt`` after the save wrote its rows, these are the rows of this save (blocks
    on one court never overlap). The preview passes ``exclude_ids`` (the rows an edit moves).
    """
    if not intervals or not venue_ids:
        return []
    stmt = (
        select(AdminBlock.id, AdminBlock.venue_id, AdminBlock.start_time, AdminBlock.end_time)
        .where(
            AdminBlock.venue_id.in_(list(venue_ids)),
            _overlaps_any(AdminBlock.start_time, AdminBlock.end_time, intervals),
        )
        .order_by(AdminBlock.start_time, AdminBlock.id)
    )
    if exclude_ids:
        stmt = stmt.where(AdminBlock.id.not_in(list(exclude_ids)))
    return [BlockSpan(*row) for row in await session.execute(stmt)]


def bookings_under_blocks(
    candidates: Sequence[Booking], blocks: Sequence[BlockSpan]
) -> list[tuple[Booking, uuid.UUID | None]]:
    """Each candidate a block covers on its own court, with that block's id; others are dropped.

    ``blocks`` in order of start: a booking under two touching rows cites the one that starts
    first. A court and time no block covers is left alone, however wide ``venue_ids`` x
    ``intervals`` was.
    """
    covered: list[tuple[Booking, uuid.UUID | None]] = []
    for booking in candidates:
        for block in blocks:
            if (
                block.venue_id == booking.venue_id
                and block.start_time < booking.end_time
                and block.end_time > booking.start_time
            ):
                covered.append((booking, block.id))
                break
    return covered


async def preempt(
    session: AsyncSession,
    *,
    intervals: Sequence[Interval],
    venue_ids: Collection[int],
    reason: str,
    now: datetime,
) -> PreemptionResult:
    """Cancel every booking under this save's block rows and queue one email per student.

    Call after ``lock_venues`` and after the block rows are written (and flushed). Runs in the
    caller's transaction (no commit), so an error anywhere rolls the cancellations and the emails
    back together. Calling it again finds nothing and queues nothing. Raises ``ValueError`` for a
    blank reason or one over ``BLOCK_REASON_MAX_LENGTH`` characters (the API checks it first).
    """
    _check_reason(reason)
    candidates = await find_affected_bookings(session, venue_ids, intervals, now, lock=True)
    blocks = await blocks_overlapping(session, venue_ids, intervals) if candidates else []
    bookings: list[Booking] = []
    for booking, block_id in bookings_under_blocks(candidates, blocks):
        booking.status = BookingStatus.CANCELLED_BY_ADMIN
        booking.cancellation_reason = reason
        booking.cancelled_by_block_id = block_id
        bookings.append(booking)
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
    """Distinct students whose bookings each block cancelled (and emailed), 0 if none."""
    counts = dict.fromkeys(block_ids, 0)
    if not counts:
        return counts
    stmt = (
        select(Booking.cancelled_by_block_id, func.count(distinct(Booking.user_id)))
        .where(Booking.cancelled_by_block_id.in_(list(counts)))
        .group_by(Booking.cancelled_by_block_id)
    )
    rows = await session.execute(stmt)
    counts.update({block_id: count for block_id, count in rows if block_id is not None})
    return counts


async def students_notified_by_block_groups(
    session: AsyncSession, groups: Sequence[Collection[uuid.UUID]]
) -> list[int]:
    """For each group of block rows, the distinct students their bookings' blocks cancelled.

    The staff Home shows a block saved on several courts as one item; a student cancelled on two
    of its courts is one student told. One query for all the groups; ``[]`` for no groups.
    """
    block_ids = {block_id for group in groups for block_id in group}
    if not block_ids:
        return [0 for _ in groups]
    stmt = (
        select(Booking.cancelled_by_block_id, Booking.user_id)
        .where(Booking.cancelled_by_block_id.in_(list(block_ids)))
        .distinct()
    )
    students: defaultdict[uuid.UUID, set[uuid.UUID]] = defaultdict(set)
    for block_id, user_id in await session.execute(stmt):
        if block_id is not None:  # always: the WHERE names block ids
            students[block_id].add(user_id)
    return [
        len(set[uuid.UUID]().union(*(students[block_id] for block_id in group))) for group in groups
    ]
