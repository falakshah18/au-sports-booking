"""The builders of the emails staff decisions send: one payload shape per email.

``enqueue_booking_cancelled`` is the only place that builds the ``BOOKING_CANCELLED_BY_ADMIN``
payload, so every caller (staff cancel #57, blocks #58/#64, retiring courts or closing a sport #66,
revocation and a shorter ID check #42, ID-photo deletion #44, staff removal) sends the shape #77
renders.
``enqueue_verification_approved`` and ``enqueue_verification_revoked`` do the same for the ID
decision emails (#76): approve (#39), bulk approve (#41), reject (#40) and revoke (#42).

Each adds the row to the caller's transaction, so the email commits or rolls back with the
decision: a decision that fails after queueing never sends.
"""

from collections.abc import Sequence
from datetime import date
from enum import StrEnum
from typing import Literal

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.booking import Booking
from app.models.email_outbox import EmailOutbox
from app.models.enums import EmailTemplate, RejectionCode, Role
from app.models.user import User
from app.repositories.email_outbox import enqueue_email

__all__ = [
    "REJECTED_PATH",
    "REUPLOAD_PATH",
    "CancellationCause",
    "RevocationKind",
    "enqueue_booking_cancelled",
    "enqueue_verification_approved",
    "enqueue_verification_revoked",
]

REUPLOAD_PATH = "/onboarding/photos"
"""Where a rejected or stopped student sends new ID photos (when staff allow it, H16)."""
REJECTED_PATH = "/rejected"
"""The page that shows the reason; the email links there when new photos are not allowed."""

RevocationKind = Literal["id_rejected", "access_revoked"]
"""``kind`` in the ``VERIFICATION_REVOKED`` payload: ID photos rejected, or access stopped."""


class CancellationCause(StrEnum):
    """``cause`` in the payload: #77 words the email from it (e.g. whether the quota line shows)."""

    STAFF_CANCEL = "STAFF_CANCEL"
    BLOCK = "BLOCK"
    VERIFICATION_SHORTENED = "VERIFICATION_SHORTENED"
    # One or more courts retired (a lower number of courts, #66); the email names them.
    COURT_CLOSED = "COURT_CLOSED"
    # The whole sport closed on Sports & courts; the email names the sport, not its courts.
    SPORT_CLOSED = "SPORT_CLOSED"
    ID_PHOTOS_DELETED = "ID_PHOTOS_DELETED"
    ACCESS_REVOKED = "ACCESS_REVOKED"
    # A student promoted to staff keeps their bookings; removing them cancels the rest.
    STAFF_REMOVED = "STAFF_REMOVED"


async def enqueue_booking_cancelled(
    session: AsyncSession,
    student: User,
    bookings: Sequence[Booking],
    reason: str,
    cause: CancellationCause,
    verified_until: date | None = None,
) -> EmailOutbox | None:
    """Queue one email to ``student`` listing ``bookings`` by start time; nothing when empty.

    ``reason`` must be the bookings' stored ``cancellation_reason`` (database.md: the email says
    what My bookings says). Each booking's ``venue`` and ``sport`` must already be loaded. Adds
    the row to the caller's transaction, so it commits or rolls back with the cancellation.
    """
    if not bookings:
        return None
    if cause == CancellationCause.VERIFICATION_SHORTENED and verified_until is None:
        raise ValueError("A shortened verification cancellation requires its new end date.")
    ordered = sorted(bookings, key=lambda b: (b.start_time, b.id))
    payload: dict[str, object] = {
        # Never substitute the recipient's email into rendered body text.
        "student_name": student.full_name or "there",
        "cause": cause,
        "reason": reason,
        "bookings": [
            {
                "booking_id": b.id,
                "sport_name": b.sport.name,
                "venue_name": b.venue.name,
                "start_time": b.start_time,
                "end_time": b.end_time,
            }
            for b in ordered
        ],
    }
    if verified_until is not None:
        payload["verified_until"] = verified_until
    return await enqueue_email(
        session,
        to_email=student.email,
        template=EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
        payload=payload,
    )


def _student_only(user: User) -> None:
    if user.role != Role.STUDENT:
        # Staff accounts are never sent ID decision emails (#76).
        raise ValueError("ID decision emails are for students only.")


async def enqueue_verification_approved(
    session: AsyncSession, student: User, verified_until: date
) -> EmailOutbox:
    """Queue the "You can now book" email for ``student``, who can book until ``verified_until``.

    Approving one ID (#39), each student a bulk approval approves (#41) and moving an expired
    student back to approved (#42) call it once, in the transaction that approves.
    """
    _student_only(student)
    return await enqueue_email(
        session,
        to_email=student.email,
        template=EmailTemplate.VERIFICATION_APPROVED,
        payload={"full_name": student.full_name, "verified_until": verified_until},
    )


async def enqueue_verification_revoked(
    session: AsyncSession,
    student: User,
    *,
    reason: str,
    reason_code: RejectionCode,
    kind: RevocationKind = "id_rejected",
    allow_reupload: bool | None = None,
) -> EmailOutbox:
    """Queue the "ID photos not accepted" (``id_rejected``) or "access stopped"
    (``access_revoked``) email for ``student``.

    ``reason`` must be the stored ``rejection_message``, the sentence the student sees on
    ``/rejected`` (R1: always there; ``enqueue_email`` refuses fewer than 5 visible characters).
    ``allow_reupload`` is the staff decision (H16); ``None`` takes the API default, yes for a
    rejection and no for stopped access. The decision is stored in the payload, so the email says
    what was decided even if the defaults change later.
    """
    _student_only(student)
    if allow_reupload is None:
        allow_reupload = kind == "id_rejected"
    return await enqueue_email(
        session,
        to_email=student.email,
        template=EmailTemplate.VERIFICATION_REVOKED,
        payload={
            "full_name": student.full_name,
            "reason": reason,
            "reason_code": reason_code,
            "reupload_path": REUPLOAD_PATH,
            "kind": kind,
            "allow_reupload": allow_reupload,
        },
    )
