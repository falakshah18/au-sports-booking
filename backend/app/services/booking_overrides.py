"""Staff overrides on one booking (booking-engine.md §4): ``CANCEL`` (#57).

``override_booking`` dispatches the action (``NO_SHOW`` / ``UNDO_NO_SHOW`` are #56; until then
they are ``400 INVALID_OVERRIDE``). It owns the transaction: on success the status change, one
audit row and any email commit together; on any failure nothing is written (``get_session``
rolls back).

``CANCEL`` locks only the booking row: it frees a spot, never takes one, so it needs none of the
``users`` -> ``sports`` -> ``venues`` locks of a booking write.
"""

import logging
import unicodedata
import uuid
from datetime import datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.schemas.admin_users import clean_reason, visible_length
from app.schemas.booking_override import (
    CANCEL_REASON_MAX_LENGTH,
    CANCEL_REASON_MIN_LENGTH,
    BookingOverrideResult,
    OverriddenBooking,
    OverriddenSlot,
    OverrideAction,
)
from app.services.audit import record_audit
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

logger = logging.getLogger(__name__)

NOT_FOUND_MESSAGE = "We couldn't find that booking."
CANCEL_REASON_MESSAGE = (
    f"Write a reason of {CANCEL_REASON_MIN_LENGTH} to {CANCEL_REASON_MAX_LENGTH} characters; "
    "the student reads it in the cancellation email."
)
NOT_CANCELLABLE_MESSAGE = "That booking can't be cancelled any more. Refresh to see the latest."
UNSUPPORTED_MESSAGE = "That action isn't available here."


async def override_booking(
    session: AsyncSession,
    *,
    actor: User,
    booking_id: uuid.UUID,
    action: OverrideAction,
    reason: str | None,
    now: datetime,
) -> BookingOverrideResult:
    """Apply ``action`` to one booking for ``actor`` (``MANAGE_BOOKINGS``), commit, return it."""
    now = to_ist(now)
    if action == "CANCEL":
        return await _cancel(session, actor, booking_id, reason, now)
    raise ApiError(400, ErrorCode.INVALID_OVERRIDE, UNSUPPORTED_MESSAGE)  # NO_SHOW etc.: #56


def cancel_reason(reason: str | None) -> str:
    """The reason as stored and emailed: cleaned like a reject reason (``clean_reason``: control
    and direction characters out, runs of line breaks one space, invisible ends trimmed), then at
    least 5 characters the student can see and at most 500 in all; else ``400 INVALID_OVERRIDE``.
    """
    if reason is None or any(unicodedata.category(ch) == "Cs" for ch in reason):
        # A lone surrogate (a JSON "\ud800" escape) cannot be stored as UTF-8 text.
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, CANCEL_REASON_MESSAGE)
    cleaned = clean_reason(reason)
    if (
        visible_length(cleaned) < CANCEL_REASON_MIN_LENGTH
        or len(cleaned) > CANCEL_REASON_MAX_LENGTH
    ):
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, CANCEL_REASON_MESSAGE)
    return cleaned


async def _result(session: AsyncSession, booking: Booking) -> BookingOverrideResult:
    venue = booking.venue
    start, end = to_ist(booking.start_time), to_ist(booking.end_time)
    booked = await bookings_repo.count_confirmed_overlapping(session, venue.id, start, end)
    no_shows = await bookings_repo.count_no_show_overlapping(session, venue.id, start, end)
    return BookingOverrideResult(
        booking=OverriddenBooking(
            id=booking.id,
            status=booking.status,
            spot_no=booking.spot_no,
            no_show_at=to_ist(booking.no_show_at) if booking.no_show_at else None,
            no_show_by_name=None,
            cancellation_reason=booking.cancellation_reason,
        ),
        slot=OverriddenSlot(
            venue_id=venue.id,
            start=start,
            end=end,
            capacity=venue.capacity,
            booked_count=booked,
            spots_left=max(venue.capacity - booked, 0),
            no_show_count=no_shows,
        ),
    )


async def _cancel(
    session: AsyncSession, actor: User, booking_id: uuid.UUID, reason: str | None, now: datetime
) -> BookingOverrideResult:
    """Cancel one player's ``CONFIRMED`` booking that has not ended (any day, not only today).

    The reason is stored as ``cancellation_reason`` (which restores the quota and frees the spot),
    audited and emailed to the student, all in one transaction. A losing race with the student's
    own cancel or another staff action finds the status changed under the lock: ``400``.
    """
    cleaned = cancel_reason(reason)
    booking = await bookings_repo.lock_booking(session, booking_id)
    if booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if booking.status != BookingStatus.CONFIRMED or booking.end_time <= now:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOT_CANCELLABLE_MESSAGE)
    booking.status = BookingStatus.CANCELLED_BY_ADMIN
    booking.cancellation_reason = cleaned
    await session.flush()
    # No target_label: the booking row stays, so the Activity log reads the student, court and
    # time from it (record_audit).
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BOOKING_CANCELLED_BY_STAFF,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        before={"status": BookingStatus.CONFIRMED},
        after={"status": BookingStatus.CANCELLED_BY_ADMIN, "cancellation_reason": cleaned},
        extra={"student_id": str(booking.user_id)},
    )
    await enqueue_booking_cancelled(
        session, booking.user, [booking], cleaned, CancellationCause.STAFF_CANCEL
    )
    result = await _result(session, booking)
    await session.commit()
    logger.info(
        "booking.cancelled_by_staff",
        extra={"booking_id": str(booking.id), "actor_id": str(actor.id)},
    )
    return result
