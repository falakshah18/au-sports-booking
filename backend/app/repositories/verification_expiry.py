"""Queries for the nightly expiry sweep (#79): lock, expire and cancel. No commits.

Lock order follows booking-engine.md §3: ``users`` rows (ascending ``id``, ``FOR NO KEY UPDATE``)
before ``bookings`` rows (ascending ``id``, ``FOR UPDATE``).
"""

import uuid
from collections.abc import Collection
from datetime import date

from sqlalchemy import exists, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.models.user import User


async def lock_expiring_student_ids(
    session: AsyncSession, *, today: date, limit: int
) -> list[uuid.UUID]:
    """Lock up to ``limit`` ``APPROVED`` students with ``verified_until < today``, by ``id``.

    ``verified_until`` is the last day a student may book, so one dated ``today`` is not returned.
    """
    stmt = (
        select(User.id)
        .where(
            User.role == Role.STUDENT,
            User.verification_status == VerificationStatus.APPROVED,
            User.verified_until < today,
        )
        .order_by(User.id)
        .limit(limit)
        .with_for_update(key_share=True)
    )
    return list((await session.scalars(stmt)).all())


async def lock_expired_students_with_late_bookings(
    session: AsyncSession, *, limit: int
) -> list[uuid.UUID]:
    """Lock up to ``limit`` ``EXPIRED`` students that still hold a ``CONFIRMED`` booking dated
    after their ``verified_until`` (left by a missed run or a changed date), by ``id``."""
    late = (
        select(Booking.id)
        .where(
            Booking.user_id == User.id,
            Booking.status == BookingStatus.CONFIRMED,
            Booking.booking_date > User.verified_until,
        )
        .correlate(User)
    )
    stmt = (
        select(User.id)
        .where(
            User.role == Role.STUDENT,
            User.verification_status == VerificationStatus.EXPIRED,
            User.verified_until.is_not(None),
            exists(late),
        )
        .order_by(User.id)
        .limit(limit)
        .with_for_update(key_share=True, of=User)
    )
    return list((await session.scalars(stmt)).all())


async def mark_expired(session: AsyncSession, user_ids: Collection[uuid.UUID]) -> None:
    """Set ``EXPIRED`` on locked students."""
    await session.execute(
        update(User)
        .where(User.id.in_(user_ids))
        .values(verification_status=VerificationStatus.EXPIRED)
    )


async def cancel_bookings_after_expiry(
    session: AsyncSession, user_ids: Collection[uuid.UUID], *, reason: str
) -> int:
    """Cancel the ``CONFIRMED`` bookings dated after the owner's ``verified_until``.

    Selects ``ORDER BY id FOR UPDATE`` (booking rows only; the users are already locked by the
    caller) and changes only the rows returned, so a concurrent self-cancel is never overwritten
    (booking-engine.md §4). Returns how many were cancelled.
    """
    stmt = (
        select(Booking)
        .join(User, User.id == Booking.user_id)
        .where(
            Booking.user_id.in_(user_ids),
            Booking.status == BookingStatus.CONFIRMED,
            Booking.booking_date > User.verified_until,
        )
        .order_by(Booking.id)
        .with_for_update(of=Booking)
        .execution_options(populate_existing=True)
    )
    bookings = list((await session.scalars(stmt)).all())
    for booking in bookings:
        booking.status = BookingStatus.CANCELLED_BY_ADMIN
        booking.cancellation_reason = reason
    await session.flush()
    return len(bookings)
