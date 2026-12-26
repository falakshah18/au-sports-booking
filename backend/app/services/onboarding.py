"""``POST /me/onboarding``: the storage consent and the two ID card photos (#35), and
``POST /me/terms``: accepting the terms and conditions before sending them.

Programme, admission year and graduation year are no longer asked for (sports office, 14 Dec
2026; migration 0025): nothing here reads or writes ``users.program_id``,
``users.admission_year`` or ``users.graduation_year``. The terms are not ticked with the photos
but accepted on their own step before them (``accept_terms``), and the upload is refused until
they are (``403 TERMS_NOT_ACCEPTED``): every time photos are sent, including a renewal (sports
office, 18 Dec 2026, ADR-014). The same step records the privacy notice version (22 Dec 2026). See
``app.services.terms.agreement_due``.
"""

import logging
import time
from pathlib import Path
from typing import Final

import anyio.to_thread
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.accounts import PERSONAL_ACCOUNT_BOOKING_MESSAGE, may_book_as_staff
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc
from app.models.enums import AuditAction, AuditTarget, VerificationStatus
from app.models.user import User
from app.repositories import users as users_repo
from app.services.audit import record_audit
from app.services.id_card_images import process_id_card_async
from app.services.terms import agreement_due, load_current_privacy_version, load_current_terms
from app.services.verification import assert_transition, effective_status
from app.storage.id_cards import delete_id_card, write_id_card

CONSENT_REQUIRED_MESSAGE: Final = "Please tick the box to agree to us keeping your photos."
TERMS_CHANGED_MESSAGE: Final = (
    "The terms and conditions have changed. Please read them again and tick the box."
)
PRIVACY_CHANGED_MESSAGE: Final = (
    "The privacy notice has changed. Please read it again and tick the box."
)
TERMS_FIRST_MESSAGE: Final = (
    "Please read and accept the terms and conditions before you send your ID card photos."
)


class InvalidOnboardingError(ApiError):
    """``400 INVALID_ONBOARDING`` with a message that is safe to show the person."""

    def __init__(self, message: str) -> None:
        super().__init__(400, ErrorCode.INVALID_ONBOARDING, message)


async def accept_terms(
    session: AsyncSession, user: User, *, version: str, privacy_version: str
) -> User:
    """``POST /me/terms``: record that the user accepted ``version`` of the terms (ADR-014) and
    ``privacy_version`` of the privacy notice (product owner, 22 Dec 2026, amending ADR-019).

    The rules step before the ID photos: a new student, a rejected one sending new photos, an
    expired one renewing, and anyone (approved or waiting) when the rules change accept the
    current version here. Staff with an ``@ahduni.edu.in`` account accept here before they book
    for themselves (ADR-017); a personal-account Super admin gets ``403 FORBIDDEN_ROLE``.
    ``version`` must be the current one (``400 INVALID_ONBOARDING`` "The terms and conditions
    have changed..."), and so must ``privacy_version`` ("The privacy notice has changed...").
    Locks the user row ``FOR NO KEY UPDATE`` and re-reads it (``401`` if it is gone). When the
    user owes an agreement (``agreement_due``: the terms, the privacy notice or both) it stamps
    both ``terms_accepted_at`` / ``terms_version`` and ``privacy_accepted_at`` /
    ``privacy_version`` (the one tick covers both texts), adds one ``TERMS_ACCEPTED`` audit row
    (the user is the actor; before and after hold both versions) and commits.
    When nothing is owed (a repeat, a double submit) it writes nothing: no audit row (the table
    is append-only) and no new timestamp, so an acceptance stays dated by when it was made. It
    never changes the verification status. Returns the locked row.
    """
    terms = await load_current_terms(session)
    if version != terms.version:
        raise InvalidOnboardingError(TERMS_CHANGED_MESSAGE)
    current_privacy = await load_current_privacy_version(session)
    if privacy_version != current_privacy:
        raise InvalidOnboardingError(PRIVACY_CHANGED_MESSAGE)
    locked = await users_repo.get_for_update(session, user.id)
    if locked is None or locked.is_anonymised:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, SESSION_ENDED_MESSAGE)
    if locked.is_staff and not may_book_as_staff(locked.email):
        # Staff accept the rules to book courts for themselves (ADR-017); a personal-account
        # Super admin does not book, so has nothing to accept.
        raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, PERSONAL_ACCOUNT_BOOKING_MESSAGE)
    if not agreement_due(locked, terms.version, current_privacy):
        # Already agreed for this application (and these versions): nothing to record.
        return locked
    before = {"terms_version": locked.terms_version, "privacy_version": locked.privacy_version}
    now = now_utc()
    locked.terms_accepted_at = now
    locked.terms_version = terms.version
    locked.privacy_accepted_at = now
    locked.privacy_version = current_privacy
    await session.flush()
    await record_audit(
        session,
        actor=locked,
        action=AuditAction.TERMS_ACCEPTED,
        target_type=AuditTarget.USER,
        target_id=locked.id,
        before=before,
        after={"terms_version": terms.version, "privacy_version": current_privacy},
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

    Order: caller state, consent and the current terms and privacy notice agreed to
    (``agreement_due``: ``403
    TERMS_NOT_ACCEPTED``; all cheap) -> the read transaction ends -> both images re-encoded in
    memory (nothing written if either fails) -> new files written under new random names -> lock
    the user row ``FOR NO KEY UPDATE`` in a new transaction, re-check the state and the agreement
    against the terms and privacy notice current *then*, update the row, commit -> delete the
    previous files (best effort; the orphan sweep catches a failure). If the database step fails
    the new files are deleted and the old ones kept. Returns the updated user.

    No transaction is open, and no pooled connection held, while the photos wait for the decode
    slot and are decoded (up to ``DECODE_WAIT_SECONDS`` and one decode each, 25 Dec 2026): a
    waiting upload used to hold one of the pool's connections from every other request, and a
    long wait outlasted Postgres' 30 s ``idle_in_transaction_session_timeout``, failing with a
    500 after both photos were processed. The read transaction is ended with ``commit`` (nothing
    has been written: the rate limit commits its own count) rather than ``rollback``, because a
    rollback expires every loaded object, and the route still reads the ``system_settings`` row
    and the user afterwards: async SQLAlchemy refuses the lazy reload (``MissingGreenlet``).
    """
    started = time.monotonic()
    user_id = user.id
    _assert_can_upload(user)
    if consent is not True:
        raise InvalidOnboardingError(CONSENT_REQUIRED_MESSAGE)
    terms = await load_current_terms(session)
    privacy_version = await load_current_privacy_version(session)
    _assert_terms_accepted(user, terms.version, privacy_version)
    # Ends the read transaction and returns its connection to the pool (expire_on_commit=False:
    # every loaded object stays usable). The lock below re-reads everything it checks.
    await session.commit()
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
        # The acceptance may have gone stale (new rules or a new privacy notice published while
        # the photos were decoded) or been needed meanwhile (a rejection): both read again here.
        current_terms = await load_current_terms(session)
        current_privacy = await load_current_privacy_version(session)
        _assert_terms_accepted(locked, current_terms.version, current_privacy)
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


def _assert_terms_accepted(user: User, version: str, privacy_version: str) -> None:
    """``403 TERMS_NOT_ACCEPTED`` while the student owes the current terms (every upload) or the
    current privacy notice (22 Dec 2026)."""
    if agreement_due(user, version, privacy_version):
        raise ApiError(403, ErrorCode.TERMS_NOT_ACCEPTED, TERMS_FIRST_MESSAGE)
