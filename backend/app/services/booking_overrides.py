"""Staff overrides of one booking (booking-engine.md §4): ``CANCEL`` (#57)."""

import uuid
from datetime import datetime
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.schemas.booking import BookingOut
from app.services.audit import record_audit
from app.services.bookings import _booking_out
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

REASON_MAX_LENGTH: Final = 300
REASON_REQUIRED_MESSAGE: Final = "Give a reason of up to 300 characters; the student will see it."
NOT_CANCELLABLE_MESSAGE: Final = "That booking can't be cancelled any more."
BOOKING_NOT_FOUND_MESSAGE: Final = "We couldn't find that booking."


async def cancel_booking(
    session: AsyncSession,
    *,
    actor: User,
    booking_id: uuid.UUID,
    reason: str | None,
    now: datetime,
) -> BookingOut:
    """Cancel one player's ``CONFIRMED`` booking that has not ended; commit; return it.

    ``reason`` is trimmed and stored as ``cancellation_reason`` (which restores the quota and
    frees the spot), audited and emailed to the student, all in one transaction. A losing race
    with the student's own cancel finds the status changed under the lock: ``400 INVALID_OVERRIDE``.
    """
    clean = (reason or "").strip()
    if not clean or len(clean) > REASON_MAX_LENGTH:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, REASON_REQUIRED_MESSAGE)
    booking = await bookings_repo.lock_for_update(session, booking_id)
    if booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, BOOKING_NOT_FOUND_MESSAGE)
    if booking.status != BookingStatus.CONFIRMED or booking.end_time <= now:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOT_CANCELLABLE_MESSAGE)
    booking.status = BookingStatus.CANCELLED_BY_ADMIN
    booking.cancellation_reason = clean
    await session.flush()
    start = to_ist(booking.start_time)
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BOOKING_CANCELLED_BY_STAFF,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        before={"status": BookingStatus.CONFIRMED},
        after={"status": BookingStatus.CANCELLED_BY_ADMIN, "cancellation_reason": clean},
        extra={"student_id": str(booking.user_id)},
        target_label=f"{booking.sport.name}, {booking.venue.name}, {start:%Y-%m-%d %H:%M}",
    )
    await enqueue_booking_cancelled(
        session, booking.user, [booking], clean, CancellationCause.STAFF_CANCEL
    )
    await session.commit()
    booked = await bookings_repo.count_confirmed_overlapping(
        session, booking.venue_id, booking.start_time, booking.end_time
    )
    return _booking_out(booking, booking.venue, booking.sport, booked_count=booked)
