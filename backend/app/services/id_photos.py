"""Open a student's stored ID photo for a staff member (#36) and delete them on request (#44).

The route has already checked ``REVIEW_IDS``. Every miss (unknown id, staff user, no photo for the
side, file gone, stored path unusable) is the same ``404 NOT_FOUND`` so nothing reveals whether a
student exists. The storage path is never logged or returned: logs carry ids and the side only.
"""

import logging
import uuid
from pathlib import Path
from typing import BinaryIO, Final

import anyio.to_thread
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, today_ist
from app.db.errors import map_integrity_error
from app.models.enums import AuditAction, AuditTarget, VerificationStatus
from app.models.user import User
from app.repositories import id_photos as id_photos_repo
from app.repositories import users as users_repo
from app.services.audit import record_audit
from app.services.bookings import cancel_student_bookings
from app.services.notifications import CancellationCause, enqueue_booking_cancelled
from app.services.verification import effective_status, set_verified_until
from app.storage.id_cards import delete_id_card, open_id_card, remove_empty_folder, resolve

__all__ = [
    "ID_PHOTOS_DELETED_BOOKING_REASON",
    "SIDES",
    "delete_student_photos",
    "open_student_photo",
]

logger = logging.getLogger(__name__)

SIDES: Final = ("front", "back")
NOT_FOUND_MESSAGE: Final = "We couldn't find that photo."
_RESET_STATUSES: Final = (VerificationStatus.APPROVED, VerificationStatus.PENDING)
ID_PHOTOS_DELETED_BOOKING_REASON: Final = "Your ID photos were deleted at your request."


async def open_student_photo(
    session: AsyncSession,
    *,
    actor_id: uuid.UUID,
    student_id: uuid.UUID,
    side: str,
    storage_root: Path,
) -> BinaryIO:
    """Open the photo for reading (the caller closes it) and log who looked at it.

    Raises ``404 NOT_FOUND`` for every case above. A stored path or file that is missing or
    unusable while the database has a path is data drift and is logged at ERROR (no path).
    """
    if side not in SIDES:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if side == "front":
        rel_path = await id_photos_repo.get_front_path(session, student_id)
    else:
        rel_path = await id_photos_repo.get_back_path(session, student_id)
    if rel_path is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    try:
        handle = await anyio.to_thread.run_sync(open_id_card, rel_path, storage_root)
    except (FileNotFoundError, ValueError, OSError) as exc:
        logger.error(
            "ID card photo is stored in the database but cannot be opened",
            extra={
                "actor_id": str(actor_id),
                "student_id": str(student_id),
                "side": side,
                "error_type": type(exc).__name__,
            },
        )
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE) from None
    logger.info(
        "ID card photo viewed",
        extra={"actor_id": str(actor_id), "student_id": str(student_id), "side": side},
    )
    return handle


def _delete_file(rel_path: str, storage_root: Path) -> None:
    """Delete one file and its folder if empty; a file that stays is logged at ERROR (no user)."""
    delete_id_card(rel_path, storage_root)
    try:
        still_there = resolve(rel_path, storage_root).exists()
    except ValueError:
        still_there = True
    if still_there:
        logger.error(
            "ID card file of deleted photos could not be removed; the orphan sweep will",
            extra={"id_card_path": rel_path},
        )
    else:
        remove_empty_folder(rel_path, storage_root)


async def delete_student_photos(
    session: AsyncSession, *, actor: User, student_id: uuid.UUID, storage_root: Path
) -> None:
    """Permanently delete a student's ID photos on request (#44, ``DELETE_ID_PHOTOS``).

    Locks the student ``FOR NO KEY UPDATE``; ``404 NOT_FOUND`` for staff, unknown ids and students
    without a stored photo. In one transaction clears the paths, ``id_card_uploaded_at`` and
    ``id_card_consent_at``. An effectively ``APPROVED`` or ``PENDING`` student goes back to
    ``PENDING`` with ``verified_until`` and the reminder stamp cleared, and their future
    ``CONFIRMED`` bookings are cancelled (one email); a ``REVOKED`` or ``EXPIRED`` student keeps
    status, ``verified_until`` and rejection, and may send new photos again (``allow_reupload`` is
    reset to true, H16). Writes the ``ID_PHOTOS_DELETED`` audit row (no
    paths). After the commit the files are deleted best-effort: a failure is logged at ERROR with
    the relative path and left to the worker's orphan sweep.
    """
    student = await users_repo.get_student_for_no_key_update(session, student_id)
    if student is None or (
        student.id_card_front_path is None and student.id_card_back_path is None
    ):
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    paths = [p for p in (student.id_card_front_path, student.id_card_back_path) if p is not None]
    current = effective_status(student, today_ist())
    before = {
        "photos": "present",
        "verification_status": current,
        "verified_until": student.verified_until,
    }
    student.id_card_front_path = None
    student.id_card_back_path = None
    student.id_card_uploaded_at = None
    student.id_card_consent_at = None
    # Without photos a student can only go on by sending new ones: a "visit the sports office"
    # refusal (allow_reupload false, H16) would leave them unable to upload or be approved.
    student.allow_reupload = True
    cancelled = []
    if current in _RESET_STATUSES:
        student.verification_status = VerificationStatus.PENDING
        set_verified_until(student, None)  # also clears expiry_reminder_sent_at
        await session.flush()
        cancelled = await cancel_student_bookings(
            session, student, after=now_utc(), reason=ID_PHOTOS_DELETED_BOOKING_REASON
        )
    else:
        await session.flush()
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.ID_PHOTOS_DELETED,
        target_type=AuditTarget.USER,
        target_id=student.id,
        before=before,
        after={
            "photos": "deleted",
            "verification_status": VerificationStatus.PENDING
            if current in _RESET_STATUSES
            else current,
            "verified_until": student.verified_until,
        },
        extra={"cancelled_booking_ids": [str(b.id) for b in cancelled]},
    )
    await enqueue_booking_cancelled(
        session,
        student,
        cancelled,
        ID_PHOTOS_DELETED_BOOKING_REASON,
        CancellationCause.ID_PHOTOS_DELETED,
    )
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc
    for rel_path in paths:
        await anyio.to_thread.run_sync(_delete_file, rel_path, storage_root)
