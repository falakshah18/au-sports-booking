"""``POST /admin/bookings/manual``: staff book one spot for a student (booking-engine.md §3; #284).

This is ``book_spot`` (the single booking-write function: the same locks ``users`` -> ``sports``
-> ``venues``, the same re-checks under them, the same ``spot_no`` rule and unique-index
backstop) with four differences, and nothing else:

* the student is looked up by id (``404 NOT_FOUND`` for an unknown id or a staff member), and
  ``book_spot`` reads the role, status and ``verified_until`` again under the ``users`` lock;
* ``enforce_window=False``: any date from today up to the student's ``verified_until``, but the
  walk-in cutoff still applies, and ``enforce_quota=False`` only when staff send
  ``bypass_quota``;
* ``enforce_terms=False``: the accepted-current-terms check is skipped (decided 18 Dec 2026): staff
  book for a student at the desk even if they have not accepted the latest rules yet. Everything
  else about the student is still checked;
* one ``BOOKING_MANUAL_CREATED`` audit row, written in the booking's own transaction (through
  ``book_spot``'s ``before_commit``), so the booking and its audit row commit or fail together.

No email: students are not emailed for booking confirmations (business-rules.md Rule 7), and
"booked for you by the office" is not an event the rules list. A student who cannot be booked
gets ``403 ACCOUNT_UNVERIFIED``, worded for the staff member who is reading it.
"""

import logging
import uuid
from datetime import date, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus, VerificationStatus
from app.models.user import User
from app.repositories import users as users_repo
from app.schemas.booking import BookingOut
from app.services.audit import record_audit
from app.services.bookings import book_spot
from app.services.verification import effective_status, onboarding_complete

logger = logging.getLogger(__name__)

UNKNOWN_STUDENT_MESSAGE = "We couldn't find that student."
NOT_APPROVED_MESSAGE = "This student's ID check isn't approved, so they can't be booked."
ACCESS_ENDED_MESSAGE = "This student's access ended on {date}, so they can't be booked."
ACCESS_ENDS_MESSAGE = "This student's access ends on {date}, so they can't be booked after that."


def _long_date(value: date) -> str:
    return f"{value.day} {value:%B %Y}"


def _unbookable_message(student: User, booking_date: date, today: date) -> str:
    """Why ``book_spot``'s step 3 refused ``student``, in the words a staff member needs.

    ``student`` is the row ``book_spot`` re-read under the lock, so this describes what it saw.
    Follows the same order as ``assert_can_book``.
    """
    status = effective_status(student, today)
    until = student.verified_until
    if status == VerificationStatus.EXPIRED and until is not None:
        return ACCESS_ENDED_MESSAGE.format(date=_long_date(until))
    if status != VerificationStatus.APPROVED or not onboarding_complete(student):
        return NOT_APPROVED_MESSAGE
    if until is None or booking_date > until:
        return ACCESS_ENDS_MESSAGE.format(date=_long_date(until)) if until else NOT_APPROVED_MESSAGE
    return NOT_APPROVED_MESSAGE


async def manual_book(
    session: AsyncSession,
    *,
    actor: User,
    user_id: uuid.UUID,
    venue_id: int,
    start: datetime,
    end: datetime,
    bypass_quota: bool,
    now: datetime,
    companions: int = 0,
) -> BookingOut:
    """Book one spot for the student ``user_id`` on behalf of ``actor`` (``MANAGE_BOOKINGS``).

    Commits the booking and its audit row together; on any refusal nothing is written (the
    request's session rolls back). Raises ``ApiError`` with the code of the failed step.
    """
    now = to_ist(now)
    student = await users_repo.get_user_by_id(session, user_id)
    if student is None or not student.is_student:
        raise ApiError(404, ErrorCode.NOT_FOUND, UNKNOWN_STUDENT_MESSAGE)

    async def audit(booking: Booking) -> None:
        await record_audit(
            session,
            actor=actor,
            action=AuditAction.BOOKING_MANUAL_CREATED,
            target_type=AuditTarget.BOOKING,
            target_id=booking.id,
            after={
                "status": BookingStatus.CONFIRMED,
                "spot_no": booking.spot_no,
                "player_count": booking.player_count,
            },
            extra={"student_id": str(booking.user_id), "bypass_quota": bypass_quota},
        )

    try:
        out = await book_spot(
            session,
            student=student,
            venue_id=venue_id,
            start=start,
            end=end,
            now=now,
            companions=companions,
            enforce_window=False,
            enforce_quota=not bypass_quota,
            enforce_terms=False,
            students_only=True,
            before_commit=audit,
        )
    except ApiError as exc:
        if exc.status_code == 401:
            # book_spot's "the signed-in user is gone" is about the student here: answering 401
            # would sign the staff member out.
            raise ApiError(404, ErrorCode.NOT_FOUND, UNKNOWN_STUDENT_MESSAGE) from exc
        if exc.error_code != ErrorCode.ACCOUNT_UNVERIFIED:
            raise
        # Step 1 passed, so the start converts to IST. ``student`` is the row re-read under the
        # lock (book_spot refreshes it in place).
        message = _unbookable_message(student, to_ist(start).date(), now.date())
        raise ApiError(403, ErrorCode.ACCOUNT_UNVERIFIED, message) from exc
    logger.info(
        "booking.manual_created",
        extra={
            "booking_id": str(out.id),
            "user_id": str(user_id),
            "actor_id": str(actor.id),
            "bypass_quota": bypass_quota,
        },
    )
    return out
