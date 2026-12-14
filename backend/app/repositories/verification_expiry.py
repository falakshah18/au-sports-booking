"""Queries for the nightly expiry sweep (#79): lock and expire. No commits.

Lock order follows booking-engine.md §3/§4: ``users`` rows (ascending ``id``, ``FOR NO KEY
UPDATE``, never ``FOR UPDATE``) before ``bookings`` rows (ascending ``id``, ``FOR UPDATE``).
The cancellation itself is ``bookings.cancel_student_bookings`` (the service calls it).
"""

import uuid
from collections.abc import Collection
from datetime import date

from sqlalchemy import exists, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.models.user import User


async def lock_expiring_students(session: AsyncSession, *, today: date, limit: int) -> list[User]:
    """Lock up to ``limit`` ``APPROVED`` students with ``verified_until < today``, by ``id``.

    ``verified_until`` is the last day a student may book, so one dated ``today`` is not returned.
    """
    stmt = (
        select(User)
        .where(
            User.role == Role.STUDENT,
            User.verification_status == VerificationStatus.APPROVED,
            User.verified_until < today,
        )
        .order_by(User.id)
        .limit(limit)
        .with_for_update(key_share=True)
        .execution_options(populate_existing=True)
    )
    return list((await session.scalars(stmt)).all())


async def lock_expired_students_with_late_bookings(
    session: AsyncSession, *, limit: int, after_id: uuid.UUID | None = None
) -> list[User]:
    """Lock up to ``limit`` ``EXPIRED`` students that still hold a ``CONFIRMED`` booking dated
    after their ``verified_until`` (left by a missed run or a changed date), by ``id``, starting
    after ``after_id`` (so one run visits each student once, whatever the cancellation finds)."""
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
        select(User)
        .where(
            User.role == Role.STUDENT,
            User.verification_status == VerificationStatus.EXPIRED,
            User.verified_until.is_not(None),
            exists(late),
            *([User.id > after_id] if after_id is not None else []),
        )
        .order_by(User.id)
        .limit(limit)
        .with_for_update(key_share=True, of=User)
        .execution_options(populate_existing=True)
    )
    return list((await session.scalars(stmt)).all())


async def mark_expired(session: AsyncSession, user_ids: Collection[uuid.UUID]) -> None:
    """Set ``EXPIRED`` on locked students (``verified_until`` is left as it is)."""
    await session.execute(
        update(User)
        .where(User.id.in_(user_ids))
        .values(verification_status=VerificationStatus.EXPIRED)
    )


async def lock_bookings_after_expiry(
    session: AsyncSession, user_ids: Collection[uuid.UUID]
) -> list[uuid.UUID]:
    """Lock the ``CONFIRMED`` bookings of ``user_ids`` dated after the owner's ``verified_until``,
    all in one ``ORDER BY id FOR UPDATE`` (bookings only; the caller holds the users).

    One id order across the whole batch, so this never deadlocks with another bulk cancellation
    (a block save, a court closing) that also locks booking rows by id (booking-engine.md §4).
    A row a concurrent transaction changes first is re-checked under the lock and left out.
    """
    stmt = (
        select(Booking.id)
        .join(User, User.id == Booking.user_id)
        .where(
            Booking.user_id.in_(user_ids),
            Booking.status == BookingStatus.CONFIRMED,
            Booking.booking_date > User.verified_until,
        )
        .order_by(Booking.id)
        .with_for_update(of=Booking)
    )
    return list((await session.scalars(stmt)).all())
