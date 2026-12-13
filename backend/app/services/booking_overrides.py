"""Staff overrides on one booking (booking-engine.md §4): no-show and undo (#56), cancel (#57).

``override_booking`` dispatches the action. It owns the transaction: on success the status
change, exactly one audit row and any email commit together; on any failure nothing is written
(``get_session`` rolls back). No-show and undo send no email and leave the quota alone
(business-rules.md Rules 2 and 7); a staff cancel restores the quota and queues one email.

``NO_SHOW`` and ``CANCEL`` lock only the booking row (they free a spot, never take one).
``UNDO_NO_SHOW`` takes the booking-write lock order ``users`` -> ``sports`` -> ``venues`` ->
booking (ADR-008), then re-checks overlap and capacity under the locks, as ``book_spot`` does.
"""

import logging
import unicodedata
import uuid
from datetime import datetime, timedelta

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.db.errors import map_integrity_error
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.repositories import sports as sports_repo
from app.repositories import users as users_repo
from app.repositories.system_settings import get_system_settings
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
from app.services.bookings import ALREADY_BOOKED_MESSAGE, SLOT_FULL_MESSAGE
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

logger = logging.getLogger(__name__)

NOT_FOUND_MESSAGE = "We couldn't find that booking."
CANCEL_REASON_MESSAGE = (
    f"Write a reason of {CANCEL_REASON_MIN_LENGTH} to {CANCEL_REASON_MAX_LENGTH} characters; "
    "the student reads it in the cancellation email."
)
NOT_CANCELLABLE_MESSAGE = "That booking can't be cancelled any more. Refresh to see the latest."
NOT_CONFIRMED_MESSAGE = "Only a confirmed booking can be marked as a no-show."
NOT_TODAY_MESSAGE = "A no-show can only be marked on the day of the game."
TOO_EARLY_MESSAGE = "A no-show can be marked {mins} minutes after the game starts."
NOT_NO_SHOW_MESSAGE = "This booking isn't marked as a no-show."
GAME_OVER_MESSAGE = "The game is over, so the no-show can no longer be undone."


async def override_booking(
    session: AsyncSession,
    *,
    actor: User,
    booking_id: uuid.UUID,
    action: OverrideAction,
    reason: str | None,
    now: datetime,
) -> BookingOverrideResult:
    now = to_ist(now)
    if action == "NO_SHOW":
        return await _mark_no_show(session, actor, booking_id, reason, now)
    if action == "UNDO_NO_SHOW":
        return await _undo_no_show(session, actor, booking_id, reason, now)
    return await _cancel(session, actor, booking_id, reason, now)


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


def _audit_extra(booking: Booking, reason: str | None) -> dict[str, object]:
    extra: dict[str, object] = {"student_id": str(booking.user_id)}
    if reason:
        extra["reason"] = reason
    return extra


async def _result(
    session: AsyncSession, booking: Booking, actor_name: str | None = None
) -> BookingOverrideResult:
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
            no_show_by_name=actor_name if booking.no_show_at else None,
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


async def _mark_no_show(
    session: AsyncSession, actor: User, booking_id: uuid.UUID, reason: str | None, now: datetime
) -> BookingOverrideResult:
    booking = await bookings_repo.lock_booking(session, booking_id)
    if booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if booking.status != BookingStatus.CONFIRMED or booking.booking_date != now.date():
        message = (
            NOT_CONFIRMED_MESSAGE
            if booking.status != BookingStatus.CONFIRMED
            else (NOT_TODAY_MESSAGE)
        )
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, message)
    settings = await get_system_settings(session)
    allowed_from = to_ist(booking.start_time) + timedelta(minutes=settings.no_show_after_mins)
    if now < allowed_from:
        raise ApiError(
            400,
            ErrorCode.NO_SHOW_TOO_EARLY,
            TOO_EARLY_MESSAGE.format(mins=settings.no_show_after_mins),
            details={"allowed_from": allowed_from.isoformat()},
        )
    spot_no = booking.spot_no
    booking.status = BookingStatus.NO_SHOW
    booking.no_show_at = now
    booking.no_show_by = actor.id
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BOOKING_NO_SHOW,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        before={"status": "CONFIRMED", "spot_no": spot_no},
        after={"status": "NO_SHOW"},
        extra=_audit_extra(booking, reason),
    )
    result = await _result(session, booking, actor.full_name)
    await session.commit()
    logger.info("booking.no_show", extra={"booking_id": str(booking.id), "actor_id": str(actor.id)})
    return result


async def _undo_no_show(
    session: AsyncSession, actor: User, booking_id: uuid.UUID, reason: str | None, now: datetime
) -> BookingOverrideResult:
    found = await bookings_repo.get_booking(session, booking_id)
    if found is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    venue = await sports_repo.get_venue(session, found.venue_id)
    # Locks in the booking-write order: users -> sports -> venues -> the booking row.
    student = await users_repo.get_for_update(session, found.user_id)
    sport = await sports_repo.lock_sport_shared(session, found.sport_id)
    locked_venue = await sports_repo.lock_venue(session, found.venue_id)
    booking = await bookings_repo.lock_booking(session, booking_id)
    if venue is None or student is None or sport is None or locked_venue is None or booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if booking.status != BookingStatus.NO_SHOW:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOT_NO_SHOW_MESSAGE)
    start, end = to_ist(booking.start_time), to_ist(booking.end_time)
    if now >= end:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, GAME_OVER_MESSAGE)
    if await bookings_repo.user_has_confirmed_overlapping(
        session, student.id, locked_venue.id, start, end
    ):
        raise ApiError(409, ErrorCode.ALREADY_BOOKED_THIS_SLOT, ALREADY_BOOKED_MESSAGE)
    taken = await bookings_repo.count_confirmed_overlapping(session, locked_venue.id, start, end)
    spot_no = bookings_repo.lowest_free_spot(
        await bookings_repo.taken_spot_numbers(session, locked_venue.id, start, end),
        locked_venue.capacity,
    )
    if taken >= locked_venue.capacity or spot_no is None:
        raise ApiError(409, ErrorCode.SLOT_FULL, SLOT_FULL_MESSAGE)
    booking.status = BookingStatus.CONFIRMED
    booking.spot_no = spot_no
    booking.no_show_at = None
    booking.no_show_by = None
    try:
        await session.flush()
        await record_audit(
            session,
            actor=actor,
            action=AuditAction.BOOKING_NO_SHOW_UNDONE,
            target_type=AuditTarget.BOOKING,
            target_id=booking.id,
            before={"status": "NO_SHOW"},
            after={"status": "CONFIRMED", "spot_no": spot_no},
            extra=_audit_extra(booking, reason),
        )
        result = await _result(session, booking, None)
        await session.commit()
    except IntegrityError as exc:
        mapped = map_integrity_error(exc)
        if mapped is None:
            raise
        raise mapped from exc
    logger.info("booking.no_show_undone", extra={"booking_id": str(booking.id)})
    return result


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
