"""``POST /me/onboarding``: the storage consent and the two ID card photos (#35), and
``POST /me/terms``: accepting the terms and conditions after an approval.

Programme, admission year and graduation year are no longer asked for (sports office, 14 Dec
2026; migration 0025): nothing here reads or writes ``users.program_id``,
``users.admission_year`` or ``users.graduation_year``. Nor are the terms ticked with the photos:
the student accepts them after their ID check is approved (``accept_terms``, ADR-013).
"""

import logging
import time
from pathlib import Path
from typing import Final

import anyio.to_thread
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import FORBIDDEN_ROLE_MESSAGE
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, today_ist
from app.models.enums import AuditAction, AuditTarget, VerificationStatus
from app.models.user import User
from app.repositories import users as users_repo
from app.services.audit import record_audit
from app.services.id_card_images import process_id_card_async
from app.services.terms import load_current_terms
from app.services.verification import assert_transition, effective_status
from app.storage.id_cards import delete_id_card, write_id_card

CONSENT_REQUIRED_MESSAGE: Final = "Please tick the box to agree to us keeping your photos."
TERMS_CHANGED_MESSAGE: Final = (
    "The terms and conditions have changed. Please read them again and tick the box."
)
TERMS_NOT_APPROVED_MESSAGE: Final = "You can accept the terms once your ID is approved."


class InvalidOnboardingError(ApiError):
    """``400 INVALID_ONBOARDING`` with a message that is safe to show the person."""

    def __init__(self, message: str) -> None:
        super().__init__(400, ErrorCode.INVALID_ONBOARDING, message)


async def accept_terms(session: AsyncSession, user: User, *, version: str) -> User:
    """``POST /me/terms``: record that the student accepted ``version`` of the terms (ADR-013).

    The terms are accepted after every approval or renewal: each approval used up the acceptance
    on file, so the student accepts the current version here before they can book
    (``403 TERMS_NOT_ACCEPTED`` from ``POST /bookings`` until then). ``version`` must be the
    current one (``400 INVALID_ONBOARDING`` "The terms and conditions have changed..."). Locks the
    user row ``FOR NO KEY UPDATE`` and re-reads it, so an approval, renewal or revocation committed
    meanwhile is seen: only a student whose effective status is ``APPROVED`` can accept
    (``409 INVALID_STATUS_TRANSITION`` otherwise; a waiting, rejected or expired student is asked
    after their next approval). Stamps ``terms_accepted_at`` and ``terms_version``, adds a
    ``TERMS_ACCEPTED`` audit row (the student is the actor) and commits; a repeat records a fresh
    acceptance. Returns the locked row.
    """
    terms = await load_current_terms(session)
    if version != terms.version:
        raise InvalidOnboardingError(TERMS_CHANGED_MESSAGE)
    locked = await users_repo.get_for_update(session, user.id)
    if locked is None:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, SESSION_ENDED_MESSAGE)
    if not locked.is_student:
        # Made staff since the route guard ran: staff never accept terms.
        raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, FORBIDDEN_ROLE_MESSAGE)
    if effective_status(locked, today_ist()) != VerificationStatus.APPROVED:
        raise ApiError(409, ErrorCode.INVALID_STATUS_TRANSITION, TERMS_NOT_APPROVED_MESSAGE)
    previous = locked.terms_version
    locked.terms_accepted_at = now_utc()
    locked.terms_version = terms.version
    await session.flush()
    await record_audit(
        session,
        actor=locked,
        action=AuditAction.TERMS_ACCEPTED,
        target_type=AuditTarget.USER,
        target_id=locked.id,
        before={"terms_version": previous},
        after={"terms_version": terms.version},
    )
    logger.info("terms accepted", extra={"user_id": str(locked.id)})
    await session.commit()
    return locked


SESSION_ENDED_MESSAGE: Final = "Your session has ended. Please sign in again."
ALREADY_APPROVED_MESSAGE: Final = "Your ID is already approved."
# Staff rejected the ID or stopped access with ``allow_reupload = false`` (decision H16).
REUPLOAD_NOT_ALLOWED_MESSAGE: Final = (
    "You can't send new photos yourself this time. Please visit the sports office."
)
logger = logging.getLogger(__name__)


async def submit_onboarding(
    session: AsyncSession,
    user: User,
    *,
    storage_root: Path,
    consent: bool,
    front: bytes,
    back: bytes,
) -> User:
    """``POST /me/onboarding``: check, re-encode and store both photos, queue the ID check.

    Order: consent and caller state (cheap) -> both images re-encoded in memory (nothing written
    if either fails) -> new files written under new random names -> lock the user row
    ``FOR NO KEY UPDATE``, re-check the state, update the row, commit -> delete the previous files
    (best effort; the orphan sweep catches a failure). If the database step fails the new files
    are deleted and the old ones kept. Returns the updated user.
    """
    started = time.monotonic()
    user_id = user.id
    _assert_can_upload(user)
    if consent is not True:
        raise InvalidOnboardingError(CONSENT_REQUIRED_MESSAGE)
    front_image = await process_id_card_async(front, "front")
    back_image = await process_id_card_async(back, "back")

    new_paths: list[str] = []
    try:
        for image in (front_image, back_image):
            path = await anyio.to_thread.run_sync(write_id_card, image.webp, storage_root)
            new_paths.append(path)
        locked = await users_repo.get_for_update(session, user_id)
        if locked is None or locked.is_anonymised:
            # Deleted, or its personal data deleted (#151) while this request was running.
            raise ApiError(401, ErrorCode.UNAUTHENTICATED, SESSION_ENDED_MESSAGE)
        _assert_can_upload(locked)
        assert_transition(locked.verification_status, VerificationStatus.PENDING)
        old_paths = [p for p in (locked.id_card_front_path, locked.id_card_back_path) if p]
        await users_repo.replace_id_card(
            session,
            locked,
            front_path=new_paths[0],
            back_path=new_paths[1],
            now=now_utc(),
        )
        await session.commit()
    except Exception:
        await session.rollback()
        for path in new_paths:
            await anyio.to_thread.run_sync(delete_id_card, path, storage_root)
        raise

    for path in old_paths:
        await anyio.to_thread.run_sync(delete_id_card, path, storage_root)
    logger.info(
        "ID card photos uploaded",
        extra={
            "user_id": str(user_id),
            "bytes_in": front_image.input_bytes + back_image.input_bytes,
            "bytes_out": len(front_image.webp) + len(back_image.webp),
            "duration_ms": round((time.monotonic() - started) * 1000),
        },
    )
    return locked


def _assert_can_upload(user: User) -> None:
    """``PENDING``, ``REVOKED`` and (effectively) ``EXPIRED`` may upload; ``APPROVED`` may not,
    nor a ``REVOKED`` student whom staff told to visit the sports office (``allow_reupload`` false,
    decision H16). Called before the work and again on the locked row, so a rejection committed
    in between is seen."""
    status = effective_status(user)
    if status == VerificationStatus.APPROVED:
        raise InvalidOnboardingError(ALREADY_APPROVED_MESSAGE)
    if status == VerificationStatus.REVOKED and not user.allow_reupload:
        raise InvalidOnboardingError(REUPLOAD_NOT_ALLOWED_MESSAGE)
