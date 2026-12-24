"""``POST /bookings``: book exactly one spot in one slot (booking-engine.md section 2; #51).

``book_spot`` is the single booking-write function. The staff manual booking will reuse it
(coding-standards.md "Backend layering"), so the lock order, the re-checks under the locks and the
``spot_no`` rule live here and nowhere else. It owns the transaction: it takes the
row locks ``users`` (``FOR NO KEY UPDATE``) -> ``sports`` (``FOR SHARE``) -> ``venues``
(``FOR UPDATE``), runs the steps below in that order, inserts the booking and commits.

Every read after step 2 happens after all three locks are held. PostgreSQL's READ COMMITTED
isolation gives each statement a fresh snapshot, so those reads see every committed booking, and
the venue lock keeps another booking for this court from committing before ours does. Anything
raised before the commit leaves nothing behind: ``get_session`` rolls the transaction back.

Steps (the error each raises in brackets): 1 window shape [400 INVALID_WINDOW]; 2 locks [404
NOT_FOUND]; 3 verified student [403 ACCOUNT_UNVERIFIED], then the current terms accepted [403
TERMS_NOT_ACCEPTED], unless ``enforce_terms=False`` (the desk booking); 4 court active and not
blocked [409 SLOT_UNAVAILABLE]; 5 time [400 INVALID_WINDOW]; 6 one spot per student [409
ALREADY_BOOKED_THIS_SLOT]; 7 quota [409 QUOTA_EXCEEDED]; 8 capacity [409 SLOT_FULL]; 9 spot
number; 10 insert and commit; 11 unique-index backstop [409 ALREADY_BOOKED_THIS_SLOT / SLOT_FULL].

No email: a booking has no email trigger (business-rules.md Rule 7). No audit row for a student's
own booking (not a staff mutation); a staff member booking or cancelling for themselves (ADR-017,
19 Dec 2026) writes ``BOOKING_STAFF_SELF_CREATED`` / ``BOOKING_STAFF_SELF_CANCELLED`` in the same
transaction. The staff manual booking (``app/services/manual_booking.py``) adds its audit row
through ``before_commit``; it sends no email either.

``companions`` is the tentative number of people coming with the booker; the booking stores
``player_count = 1 + companions``. The API requires it; internal callers (seed and test fixtures)
default to 0, which records a party of one.

``student`` is whoever books for themselves: a student, or since 19 Dec 2026 a staff member
(step 3 then checks only that the account is ``@ahduni.edu.in``; the quota and the current-terms
check apply the same way).
"""

import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import date, datetime

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import SESSION_ENDED_MESSAGE
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, to_ist
from app.db.errors import map_integrity_error
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.models.sport import Sport, Venue
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import admin_blocks as blocks_repo
from app.repositories import bookings as bookings_repo
from app.repositories import sports as sports_repo
from app.repositories import users as users_repo
from app.repositories.system_settings import get_system_settings
from app.schemas.booking import BookingOut
from app.services.audit import record_audit
from app.services.cancellation import self_cancel_window
from app.services.quota import QuotaBlocker, quota_blocker
from app.services.slots import (
    BlockSpan,
    SettingsSnapshot,
    build_day_segments,
    find_bookable_segment,
    is_past,
)
from app.services.terms import (
    load_current_privacy_version,
    load_current_terms,
    privacy_current,
    terms_current,
)
from app.services.verification import assert_can_book, assert_verified_student

logger = logging.getLogger(__name__)

NOT_A_SLOT_MESSAGE = "That isn't a bookable time. Please pick a slot from the list."
OUTSIDE_WINDOW_MESSAGE = "You can only book from today up to {days} day(s) ahead."
SLOT_OVER_MESSAGE = "That slot is over, or too close to its end to book."
UNKNOWN_COURT_MESSAGE = "We couldn't find that court."
COURT_CLOSED_MESSAGE = "That court isn't available right now."
ALREADY_BOOKED_MESSAGE = "You already have a spot in this slot."
UNKNOWN_BOOKING_MESSAGE = "We couldn't find that booking."
CANCEL_DISABLED_MESSAGE = "Cancelling your own spot is turned off right now."
CANCEL_CLOSED_MESSAGE = "This spot can't be cancelled any more."
ALREADY_CANCELLED_MESSAGE = "This booking is already cancelled."
SLOT_FULL_MESSAGE = "Sorry, that spot just went."
TERMS_FIRST_MESSAGE = "Please accept the current terms and conditions before you book."
QUOTA_MESSAGES: dict[QuotaBlocker, str] = {
    "daily": "You've used your bookings for today.",
    "per_court": "You've used your bookings on this court for today.",
    "max_courts": "You can't play on more courts today.",
}


def _blocked_message(reason: str | None) -> str:
    return f"That slot is closed: {reason}." if reason else "That slot is closed."


async def book_spot(
    session: AsyncSession,
    *,
    student: User,
    venue_id: int,
    start: datetime,
    end: datetime,
    now: datetime,
    companions: int = 0,
    enforce_window: bool = True,
    enforce_quota: bool = True,
    enforce_terms: bool = True,
    students_only: bool = False,
    before_commit: Callable[[Booking], Awaitable[None]] | None = None,
) -> BookingOut:
    """Book one spot for ``student`` in ``[start, end)`` on ``venue_id`` and commit.

    ``start`` and ``end`` must be timezone-aware (any zone); ``now`` is the server's IST clock.
    ``enforce_window=False`` (staff manual booking, which may book beyond
    ``advance_booking_days``) skips only the advance-window upper bound: the window must still
    start today or later, match a generated slot exactly and have at least
    ``walk_in_cutoff_mins`` left (decided 13 Dec 2026: staff book further ahead, never later).
    ``enforce_quota=False`` skips step 7 (``bypass_quota``).
    ``enforce_terms=False`` skips the accepted-current-terms check of step 3 (staff booking for a
    student at the desk, decided 18 Dec 2026): the student is still checked as verified.
    ``students_only=True`` (the desk booking, which books only for students) refuses a row that
    is staff once locked, with ``403 ACCOUNT_UNVERIFIED``: someone promoted to staff after the
    caller's read is not booked for, even though staff may book for themselves (ADR-017).
    ``before_commit`` (the staff manual booking's audit row, #284) runs once with the new booking,
    after the insert and before the commit, so what it writes commits or rolls back with the
    booking; it is never called for a refused booking.

    Raises ``ApiError`` with the documented code for each failed step; see the module docstring.
    """
    now = to_ist(now)
    try:
        start_ist, end_ist = to_ist(start), to_ist(end)
    except OverflowError:
        # A valid ISO timestamp near year 1 or 9999 whose IST time leaves the datetime range.
        raise ApiError(400, ErrorCode.INVALID_WINDOW, NOT_A_SLOT_MESSAGE) from None
    # Step 1. booking_date is always derived here, never taken from the client.
    if start_ist >= end_ist:
        raise ApiError(400, ErrorCode.INVALID_WINDOW, NOT_A_SLOT_MESSAGE)
    booking_date = start_ist.date()

    # Step 2. Locks, always users -> sports -> venues. The unlocked venue read only finds the
    # sport to lock; everything is re-read under the locks.
    venue = await sports_repo.get_venue(session, venue_id)
    if venue is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, UNKNOWN_COURT_MESSAGE)
    user = await users_repo.get_for_update(session, student.id)
    if user is None:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, SESSION_ENDED_MESSAGE)
    sport = await sports_repo.lock_sport_shared(session, venue.sport_id)
    locked_venue = await sports_repo.lock_venue(session, venue_id)
    if sport is None or locked_venue is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, UNKNOWN_COURT_MESSAGE)
    venue = locked_venue
    if venue.sport_id != sport.id:
        # The court was moved to another sport between the read and the locks (not possible in
        # the V1 API; rejected rather than retried). Locking the right sport now would go back
        # up the lock order.
        raise ApiError(409, ErrorCode.SLOT_UNAVAILABLE, COURT_CLOSED_MESSAGE)
    settings = await get_system_settings(session)

    # Step 3. First check after the locks: a concurrent revoke or shortened verified_until is seen.
    if students_only and not user.is_student:
        assert_verified_student(user, now.date())  # always raises for staff
    assert_can_book(user, booking_date, now.date())
    # ... and so are new rules or a new privacy notice (``terms_current``, ``privacy_current``: a
    # student who has not agreed to the current versions agrees first, 22 Dec 2026). A normal
    # approved student agreed before sending their photos.
    if enforce_terms and not (
        terms_current(user, (await load_current_terms(session)).version)
        and privacy_current(user, await load_current_privacy_version(session))
    ):
        raise ApiError(403, ErrorCode.TERMS_NOT_ACCEPTED, TERMS_FIRST_MESSAGE)

    # Step 4. Court and sport still active, no block overlapping the window.
    if not (sport.is_active and venue.is_active):
        raise ApiError(409, ErrorCode.SLOT_UNAVAILABLE, COURT_CLOSED_MESSAGE)
    blocks = await blocks_repo.find_overlapping(session, [venue.id], start_ist, end_ist)
    if blocks:
        reason = blocks[0].reason
        raise ApiError(
            409,
            ErrorCode.SLOT_UNAVAILABLE,
            _blocked_message(reason),
            details={"block_reason": reason},
        )

    # Step 5. Time: inside the booking window, an exact generated slot, enough time left.
    _check_time(settings, booking_date, now, enforce_window)
    snapshot = SettingsSnapshot.from_row(settings)
    day_blocks = await blocks_repo.list_for_day(session, [venue.id], booking_date)
    segments = build_day_segments(
        booking_date,
        snapshot,
        sport.slot_duration_override,
        [BlockSpan.from_model(b) for b in day_blocks],
    )
    segment = find_bookable_segment(segments, start_ist, end_ist)
    if segment is None:
        raise ApiError(400, ErrorCode.INVALID_WINDOW, NOT_A_SLOT_MESSAGE)
    if is_past(segment, now, snapshot):
        raise ApiError(400, ErrorCode.INVALID_WINDOW, SLOT_OVER_MESSAGE)

    # Step 6. One spot per student on this court (checked per court, as documented).
    if await bookings_repo.user_has_confirmed_overlapping(
        session, user.id, venue.id, start_ist, end_ist
    ):
        raise ApiError(409, ErrorCode.ALREADY_BOOKED_THIS_SLOT, ALREADY_BOOKED_MESSAGE)

    # Step 7. Quota, the same rules as GET /slots (app.services.quota).
    if enforce_quota:
        blocker = await quota_blocker(session, settings, user, venue, sport, booking_date)
        if blocker is not None:
            raise ApiError(409, ErrorCode.QUOTA_EXCEEDED, QUOTA_MESSAGES[blocker])

    # Steps 8 and 9. Capacity, then the lowest free spot number.
    taken = await bookings_repo.count_confirmed_overlapping(session, venue.id, start_ist, end_ist)
    if taken >= venue.capacity:
        raise ApiError(409, ErrorCode.SLOT_FULL, SLOT_FULL_MESSAGE)
    taken_spots = await bookings_repo.taken_spot_numbers(session, venue.id, start_ist, end_ist)
    spot_no = bookings_repo.lowest_free_spot(taken_spots, venue.capacity)
    if spot_no is None:
        raise ApiError(409, ErrorCode.SLOT_FULL, SLOT_FULL_MESSAGE)

    # Steps 10 and 11. Insert and commit; the unique indexes are the backstop if a code path ever
    # skips the locks. They must never surface as a 500.
    try:
        booking = await bookings_repo.add_booking(
            session,
            user_id=user.id,
            venue_id=venue.id,
            sport_id=sport.id,
            booking_date=booking_date,
            start=start_ist,
            end=end_ist,
            spot_no=spot_no,
            created_at=now,
            player_count=1 + companions,
        )
        if user.is_staff:
            # A staff member's own booking is a staff mutation (permissions.md §5): one audit row
            # with the role they acted with, in the booking's transaction (ADR-017).
            await record_audit(
                session,
                actor=user,
                action=AuditAction.BOOKING_STAFF_SELF_CREATED,
                target_type=AuditTarget.BOOKING,
                target_id=booking.id,
                after={
                    "status": BookingStatus.CONFIRMED,
                    "spot_no": booking.spot_no,
                    "player_count": booking.player_count,
                },
            )
        if before_commit is not None:
            await before_commit(booking)
        await session.commit()
    except IntegrityError as exc:
        mapped = map_integrity_error(exc)
        if mapped is None:
            raise
        raise mapped from exc

    logger.info(
        "booking.created",
        extra={
            "booking_id": str(booking.id),
            "venue_id": venue.id,
            "user_id": str(user.id),
            "spot_no": spot_no,
        },
    )
    return _booking_out(booking, venue, sport, settings, now, booked_count=taken + 1)


def _check_time(
    settings: SystemSettings, booking_date: date, now: datetime, enforce_window: bool
) -> None:
    """``booking_date`` in ``[today_ist, today_ist + advance_booking_days]`` (step 5, part 1)."""
    today = now.date()
    # Compare day counts: today + advance_booking_days can leave the date range (the column is
    # only checked >= 0), which would raise OverflowError on every booking.
    too_far = (booking_date - today).days > settings.advance_booking_days
    if booking_date < today or (enforce_window and too_far):
        raise ApiError(
            400,
            ErrorCode.INVALID_WINDOW,
            OUTSIDE_WINDOW_MESSAGE.format(days=settings.advance_booking_days),
        )


def _booking_out(
    booking: Booking,
    venue: Venue,
    sport: Sport,
    settings: SystemSettings,
    now: datetime,
    *,
    booked_count: int,
) -> BookingOut:
    """The response: the booking, its slot's counts and its cancel window, all times in IST."""
    cancel_until, undo_until, can_cancel = self_cancel_window(booking, settings, now)
    return BookingOut(
        id=booking.id,
        user_id=booking.user_id,
        venue_id=venue.id,
        venue_name=venue.name,
        sport_id=sport.id,
        sport_name=sport.name,
        booking_date=booking.booking_date,
        start_time=to_ist(booking.start_time),
        end_time=to_ist(booking.end_time),
        status=booking.status,
        spot_no=booking.spot_no,
        player_count=booking.player_count,
        cancellation_reason=booking.cancellation_reason,
        cancelled_at=to_ist(booking.cancelled_at) if booking.cancelled_at else None,
        created_at=to_ist(booking.created_at),
        capacity=venue.capacity,
        booked_count=booked_count,
        cancel_until=to_ist(cancel_until) if cancel_until else None,
        undo_until=to_ist(undo_until) if undo_until else None,
        can_cancel=can_cancel,
    )


async def cancel_student_bookings(
    session: AsyncSession,
    user: User,
    *,
    after: datetime,
    reason: str,
    dated_after: date | None = None,
) -> list[Booking]:
    """Cancel ``user``'s ``CONFIRMED`` bookings that end after ``after`` and return them.

    The shared cancellation for a student who loses access (#42): staff removal uses it now, and
    revocation (#42) and ID-photo deletion (#44) are meant to. Each returned booking becomes
    ``CANCELLED_BY_ADMIN`` with ``reason`` as its ``cancellation_reason`` (which restores the
    quota, Rule 2); one in progress is included. ``dated_after`` narrows it to bookings whose
    ``booking_date`` is later than that date (shortening ``verified_until``). Rows are locked
    in id order after the caller's ``users`` lock, and only rows still ``CONFIRMED`` under the
    lock change, so a concurrent self-cancel is never overwritten. No venue lock: freeing spots
    can't exceed capacity
    (booking-engine.md §2). Does not commit, audit or email: the caller does, in its transaction
    (one email through ``notifications.enqueue_booking_cancelled``).
    """
    bookings = await bookings_repo.lock_confirmed_for_user_ending_after(
        session, user.id, after, dated_after=dated_after
    )
    cancelled_at = now_utc()
    for booking in bookings:
        booking.status = BookingStatus.CANCELLED_BY_ADMIN
        booking.cancellation_reason = reason
        booking.cancelled_at = cancelled_at
    await session.flush()
    return bookings


async def _cancelled_out(
    session: AsyncSession, booking: Booking, settings: SystemSettings, now: datetime
) -> BookingOut:
    """The cancel response: the booking as stored, with its slot's count of confirmed spots."""
    booked_count = await bookings_repo.count_confirmed_overlapping(
        session, booking.venue_id, to_ist(booking.start_time), to_ist(booking.end_time)
    )
    return _booking_out(
        booking, booking.venue, booking.sport, settings, now, booked_count=booked_count
    )


async def cancel_own_booking(
    session: AsyncSession,
    *,
    student: User,
    booking_id: uuid.UUID,
    reason: str | None,
    now: datetime,
) -> BookingOut:
    """``POST /bookings/{id}/cancel``: a student cancels their own spot (commits).

    Order (booking-engine.md §2): feature flag [403 FEATURE_DISABLED]; the booking row locked
    ``FOR UPDATE`` and filtered by ``user_id``, so another student's id is [404 NOT_FOUND]; a
    booking the student already cancelled themselves (``CANCELLED_BY_USER``: a retry after a lost
    response, a double tap, another tab, or a parallel request of theirs that won) is the same
    ``200`` again with nothing written: no second audit row, the first reason and time kept
    (idempotent, 23 Dec 2026); one cancelled by staff or a block [409
    BOOKING_ALREADY_CANCELLED]; then ``self_cancel_window`` (the same function that sets
    ``can_cancel``) [400 CANCELLATION_WINDOW_CLOSED], so only a ``CONFIRMED`` booking past its
    window is "too late". No venue lock or email (Rules 6 and 7); an audit row only when
    ``student`` is staff (``BOOKING_STAFF_SELF_CANCELLED``, ADR-017).
    """
    now = to_ist(now)
    settings = await get_system_settings(session)
    if not settings.enable_self_cancellation:
        raise ApiError(403, ErrorCode.FEATURE_DISABLED, CANCEL_DISABLED_MESSAGE)
    booking = await bookings_repo.lock_own_booking(session, booking_id, student.id)
    if booking is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, UNKNOWN_BOOKING_MESSAGE)
    if booking.status is BookingStatus.CANCELLED_BY_USER:
        # Only the owner can reach this row (``lock_own_booking``), and only their own cancel
        # sets this status, so it is their earlier cancel: answer as it did, change nothing.
        out = await _cancelled_out(session, booking, settings, now)
        await session.commit()  # writes nothing; ends the transaction and the row lock
        logger.info(
            "booking.cancel_repeated",
            extra={"booking_id": str(booking.id), "user_id": str(student.id)},
        )
        return out
    if booking.status is not BookingStatus.CONFIRMED:
        raise ApiError(409, ErrorCode.BOOKING_ALREADY_CANCELLED, ALREADY_CANCELLED_MESSAGE)
    if not self_cancel_window(booking, settings, now).can_cancel:
        raise ApiError(400, ErrorCode.CANCELLATION_WINDOW_CLOSED, CANCEL_CLOSED_MESSAGE)
    booking.status = BookingStatus.CANCELLED_BY_USER
    booking.cancellation_reason = reason
    booking.cancelled_at = now
    await session.flush()
    if student.is_staff:
        await record_audit(
            session,
            actor=student,
            action=AuditAction.BOOKING_STAFF_SELF_CANCELLED,
            target_type=AuditTarget.BOOKING,
            target_id=booking.id,
            before={"status": BookingStatus.CONFIRMED},
            after={"status": BookingStatus.CANCELLED_BY_USER},
        )
    out = await _cancelled_out(session, booking, settings, now)
    await session.commit()
    logger.info(
        "booking.cancelled_by_user",
        extra={
            "booking_id": str(booking.id),
            "venue_id": booking.venue_id,
            "user_id": str(student.id),
        },
    )
    return out
