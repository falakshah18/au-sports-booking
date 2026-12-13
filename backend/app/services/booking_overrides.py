"""Staff overrides on one booking: no-show and undo (booking-engine.md section 4; #56).

``override_booking`` dispatches ``NO_SHOW`` / ``UNDO_NO_SHOW`` (``CANCEL`` is #57). It owns the
transaction: exactly one audit row per success, nothing written on any failure (``get_session``
rolls back). No email and no quota change (business-rules.md Rules 2 and 7).

``NO_SHOW`` locks only the booking row (it frees a spot, never takes one). ``UNDO_NO_SHOW``
takes the booking-write lock order ``users`` -> ``sports`` -> ``venues`` -> booking (ADR-008), then
re-checks overlap and capacity under the locks, as ``book_spot`` does.
"""

import logging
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
from app.schemas.booking_override import (
    BookingOverrideResult,
    OverriddenBooking,
    OverriddenSlot,
    OverrideAction,
)
from app.services.audit import record_audit
from app.services.bookings import ALREADY_BOOKED_MESSAGE, SLOT_FULL_MESSAGE

logger = logging.getLogger(__name__)

NOT_FOUND_MESSAGE = "We couldn't find that booking."
NOT_CONFIRMED_MESSAGE = "Only a confirmed booking can be marked as a no-show."
NOT_TODAY_MESSAGE = "A no-show can only be marked on the day of the game."
TOO_EARLY_MESSAGE = "A no-show can be marked {mins} minutes after the game starts."
NOT_NO_SHOW_MESSAGE = "This booking isn't marked as a no-show."
GAME_OVER_MESSAGE = "The game is over, so the no-show can no longer be undone."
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
    now = to_ist(now)
    if action == "NO_SHOW":
        return await _mark_no_show(session, actor, booking_id, reason, now)
    if action == "UNDO_NO_SHOW":
        return await _undo_no_show(session, actor, booking_id, reason, now)
    raise ApiError(400, ErrorCode.INVALID_OVERRIDE, UNSUPPORTED_MESSAGE)  # CANCEL: #57


def _audit_extra(booking: Booking, reason: str | None) -> dict[str, object]:
    extra: dict[str, object] = {"student_id": str(booking.user_id)}
    if reason:
        extra["reason"] = reason
    return extra


async def _result(
    session: AsyncSession, booking: Booking, actor_name: str | None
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
