"""Staff overrides on one booking (booking-engine.md §4): no-show and undo (#56), cancel (#57).

``override_booking`` dispatches the action. It owns the transaction: on success the status
change, exactly one audit row and any email commit together; on any failure nothing is written
(``get_session`` rolls back). No-show and undo send no email and leave the quota alone
(business-rules.md Rules 2 and 7); a staff cancel restores the quota and queues one email.

``NO_SHOW`` and ``CANCEL`` lock only the booking row: they free a spot, never take one.
``UNDO_NO_SHOW`` takes the booking-write lock order ``users`` -> ``sports`` -> ``venues`` ->
booking (ADR-008). While the slot is running it re-checks, under the locks, what ``book_spot``
does: the court and sport are open, no block overlaps, the student may still book, they hold no
other spot in the slot, and a spot is free. After the slot has ended, until midnight IST the
same day (G17), the freed spot can no longer be booked by anyone, so only the one-spot rule is
checked: the player gets their spot back even if a walk-in took it during the game.
"""

import itertools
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
from app.models.enums import AuditAction, AuditTarget, BookingStatus, Role
from app.models.user import User
from app.repositories import admin_blocks as blocks_repo
from app.repositories import bookings as bookings_repo
from app.repositories import sports as sports_repo
from app.repositories import users as users_repo
from app.repositories.system_settings import get_system_settings
from app.schemas.admin_users import clean_reason, visible_length
from app.schemas.booking_override import (
    CANCEL_REASON_MAX_LENGTH,
    CANCEL_REASON_MIN_LENGTH,
    NOTE_MAX_LENGTH,
    BookingOverrideResult,
    OverriddenBooking,
    OverriddenSlot,
    OverrideAction,
)
from app.services.audit import record_audit
from app.services.bookings import COURT_CLOSED_MESSAGE, _blocked_message
from app.services.notifications import CancellationCause, enqueue_booking_cancelled
from app.services.verification import assert_can_book

logger = logging.getLogger(__name__)

NOT_FOUND_MESSAGE = "We couldn't find that booking."
CANCEL_REASON_MESSAGE = (
    f"Write a reason of {CANCEL_REASON_MIN_LENGTH} to {CANCEL_REASON_MAX_LENGTH} characters; "
    "the student reads it in the cancellation email."
)
NOTE_MESSAGE = f"Keep the note to {NOTE_MAX_LENGTH} characters of plain text."
NOT_CANCELLABLE_MESSAGE = "That booking can't be cancelled any more. Refresh to see the latest."
NOT_CONFIRMED_MESSAGE = "Only a confirmed booking can be marked as a no-show."
NOT_TODAY_MESSAGE = "A no-show can only be marked on the day of the game."
TOO_EARLY_MESSAGE = "A no-show can be marked {mins} minutes after the game starts."
NOT_NO_SHOW_MESSAGE = "This booking isn't marked as a no-show."
DAY_OVER_MESSAGE = "A no-show can only be undone on the day of the game, until midnight."
ACCESS_ENDED_MESSAGE = "This player can't book any more, so the no-show can't be undone."
UNDO_ALREADY_BOOKED_MESSAGE = "This player already has another spot at this time."
UNDO_SLOT_FULL_MESSAGE = "That spot has been taken, so the no-show can't be undone."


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
    if action == "NO_SHOW":
        return await _mark_no_show(session, actor, booking_id, no_show_note(reason), now)
    if action == "UNDO_NO_SHOW":
        return await _undo_no_show(session, actor, booking_id, no_show_note(reason), now)
    return await _cancel(session, actor, booking_id, reason, now)


def _has_lone_surrogate(text: str) -> bool:
    # A lone surrogate (a JSON "\ud800" escape) cannot be stored as UTF-8 text.
    return any(unicodedata.category(ch) == "Cs" for ch in text)


def cancel_reason(reason: str | None) -> str:
    """The reason as stored and emailed: cleaned like a reject reason (``clean_reason``: control
    and direction characters out, runs of line breaks one space, invisible ends trimmed), then at
    least 5 characters the student can see and at most 500 in all; else ``400 INVALID_OVERRIDE``.
    """
    if reason is None or _has_lone_surrogate(reason):
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, CANCEL_REASON_MESSAGE)
    cleaned = clean_reason(reason)
    if (
        visible_length(cleaned) < CANCEL_REASON_MIN_LENGTH
        or len(cleaned) > CANCEL_REASON_MAX_LENGTH
    ):
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, CANCEL_REASON_MESSAGE)
    return cleaned


def no_show_note(reason: str | None) -> str | None:
    """The optional no-show / undo note for the audit row: cleaned like a reason, ``None`` when
    nothing visible is left, at most 500 characters (else ``400 INVALID_OVERRIDE``)."""
    if reason is None:
        return None
    if _has_lone_surrogate(reason):
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOTE_MESSAGE)
    cleaned = clean_reason(reason)
    if len(cleaned) > NOTE_MAX_LENGTH:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOTE_MESSAGE)
    return cleaned if visible_length(cleaned) else None


def _audit_extra(booking: Booking, note: str | None) -> dict[str, object]:
    extra: dict[str, object] = {"student_id": str(booking.user_id)}
    if note:
        extra["reason"] = note
    return extra


async def _result(
    session: AsyncSession, booking: Booking, no_show_by_name: str | None = None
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
            no_show_by_name=no_show_by_name if booking.no_show_at else None,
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
    session: AsyncSession, actor: User, booking_id: uuid.UUID, note: str | None, now: datetime
) -> BookingOverrideResult:
    booking = await bookings_repo.lock_booking(session, booking_id)
    if booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if booking.status != BookingStatus.CONFIRMED:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOT_CONFIRMED_MESSAGE)
    if booking.booking_date != now.date():
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOT_TODAY_MESSAGE)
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
    await session.flush()
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BOOKING_NO_SHOW,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        before={"status": BookingStatus.CONFIRMED, "spot_no": spot_no},
        after={"status": BookingStatus.NO_SHOW},
        extra=_audit_extra(booking, note),
    )
    result = await _result(session, booking, actor.full_name)
    await session.commit()
    logger.info("booking.no_show", extra={"booking_id": str(booking.id), "actor_id": str(actor.id)})
    return result


async def _undo_no_show(
    session: AsyncSession, actor: User, booking_id: uuid.UUID, note: str | None, now: datetime
) -> BookingOverrideResult:
    found = await bookings_repo.get_booking(session, booking_id)
    if found is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    # Locks in the booking-write order: users -> sports -> venues -> the booking row.
    student = await users_repo.get_for_update(session, found.user_id)
    sport = await sports_repo.lock_sport_shared(session, found.sport_id)
    venue = await sports_repo.lock_venue(session, found.venue_id)
    booking = await bookings_repo.lock_booking(session, booking_id)
    if student is None or sport is None or venue is None or booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if booking.status != BookingStatus.NO_SHOW:
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, NOT_NO_SHOW_MESSAGE)
    if now.date() != booking.booking_date:
        # G17: until midnight IST of the game's day (a booking never crosses midnight).
        raise ApiError(400, ErrorCode.INVALID_OVERRIDE, DAY_OVER_MESSAGE)
    start, end = to_ist(booking.start_time), to_ist(booking.end_time)
    running = now < end  # a slot is over at its end, whatever the walk-in cut-off (F18)
    if running:
        court_open = sport.is_active and venue.is_active
        await _check_still_bookable(session, student, court_open, booking, now)
    if await bookings_repo.user_has_confirmed_overlapping(
        session, student.id, venue.id, start, end
    ):
        raise ApiError(409, ErrorCode.ALREADY_BOOKED_THIS_SLOT, UNDO_ALREADY_BOOKED_MESSAGE)
    taken_spots = await bookings_repo.taken_spot_numbers(session, venue.id, start, end)
    spot_no = bookings_repo.lowest_free_spot(taken_spots, venue.capacity)
    if running:
        taken = await bookings_repo.count_confirmed_overlapping(session, venue.id, start, end)
        if taken >= venue.capacity or spot_no is None:
            raise ApiError(409, ErrorCode.SLOT_FULL, UNDO_SLOT_FULL_MESSAGE)
    elif spot_no is None:
        # After the game nobody can book the spot any more (G17): no capacity check. If a
        # walk-in took the freed spot during the game, the player gets the next spot number.
        spot_no = next(n for n in itertools.count(venue.capacity + 1) if n not in taken_spots)
    booking.status = BookingStatus.CONFIRMED
    booking.spot_no = spot_no
    booking.no_show_at = None
    booking.no_show_by = None
    try:
        await session.flush()
    except IntegrityError as exc:
        mapped = map_integrity_error(exc)
        if mapped is None:
            raise
        raise mapped from exc
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BOOKING_NO_SHOW_UNDONE,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        before={"status": BookingStatus.NO_SHOW},
        after={"status": BookingStatus.CONFIRMED, "spot_no": spot_no},
        extra=_audit_extra(booking, note),
    )
    result = await _result(session, booking)
    await session.commit()
    logger.info(
        "booking.no_show_undone",
        extra={"booking_id": str(booking.id), "actor_id": str(actor.id)},
    )
    return result


async def _check_still_bookable(
    session: AsyncSession, student: User, court_open: bool, booking: Booking, now: datetime
) -> None:
    """While the slot is running the undo adds a ``CONFIRMED`` booking back, so it follows the
    booking rules ``book_spot`` re-checks under the same locks: the court and sport are open, no
    block overlaps the slot (``409 SLOT_UNAVAILABLE``) and the student may still book (``400``).
    """
    if not court_open:
        raise ApiError(409, ErrorCode.SLOT_UNAVAILABLE, COURT_CLOSED_MESSAGE)
    blocks = await blocks_repo.find_overlapping(
        session, [booking.venue_id], booking.start_time, booking.end_time
    )
    if blocks:
        reason = blocks[0].reason
        raise ApiError(
            409,
            ErrorCode.SLOT_UNAVAILABLE,
            _blocked_message(reason),
            details={"block_reason": reason},
        )
    if student.role == Role.STUDENT:  # a staff member's kept student-days booking has no ID check
        try:
            assert_can_book(student, booking.booking_date, now.date())
        except ApiError:
            raise ApiError(400, ErrorCode.INVALID_OVERRIDE, ACCESS_ENDED_MESSAGE) from None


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
