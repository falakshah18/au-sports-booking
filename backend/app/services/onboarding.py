"""Shared validation of the onboarding details (programme, both years, consent) and the upload.

Used by ``POST /me/onboarding`` (#35) and the staff correction of programme/year on ID checks
(#42), so both reject the same inputs with the same ``400 INVALID_ONBOARDING``. The graduation
year is required since the 13 Dec 2026 decision; it is informational only and never affects
``verified_until`` (ADR-012).
"""

import logging
import time
from pathlib import Path
from typing import Final

import anyio.to_thread
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, today_ist
from app.models.enums import AuditAction, AuditTarget, VerificationStatus
from app.models.program import Program
from app.models.user import User
from app.repositories import programs as programs_repo
from app.repositories import users as users_repo
from app.services.audit import record_audit
from app.services.id_card_images import process_id_card_async
from app.services.terms import Terms, load_current_terms, terms_acceptance_due
from app.services.verification import assert_transition, effective_status
from app.storage.id_cards import delete_id_card, write_id_card

ADMISSION_YEAR_MAX_AGE_YEARS: Final = 50
"""How many years back an admission year is still plausible (api-design.md ``GET /programs``).

It used to be the largest programme length; programmes have no length since ADR-012 (#148), so
it is a plain bound here and never read from any programme. It is 50 (decided 13 and 14 Dec
2026, #88) so faculty and staff, who use the same flow, fit.
"""

INVALID_PROGRAM_MESSAGE: Final = "Choose your programme from the list."
# ``programs.id`` is a 4-byte ``integer``: anything outside 1..max is unknown, and is refused here
# rather than sent to PostgreSQL, which would fail with a DataError (a 500).
PROGRAM_ID_MAX: Final = 2_147_483_647
INVALID_ADMISSION_YEAR_MESSAGE: Final = "Choose the year you joined AU."
GRADUATION_YEAR_MAX_AHEAD_YEARS: Final = 10
"""How many years after this IST year a graduation year may be (13 Dec 2026 decision)."""
# Formatted with the newest allowed year by ``invalid_graduation_year_message()``.
INVALID_GRADUATION_YEAR_MESSAGE: Final = (
    "Pick your graduation year: from your enrolment year to {newest}."
)
CONSENT_REQUIRED_MESSAGE: Final = "Please tick the box to agree to us keeping your photos."
TERMS_REQUIRED_MESSAGE: Final = "Please tick the box to accept the terms and conditions."
TERMS_CHANGED_MESSAGE: Final = (
    "The terms and conditions have changed. Please read them again and tick the box."
)


class InvalidOnboardingError(ApiError):
    """``400 INVALID_ONBOARDING`` with a message that is safe to show the person."""

    def __init__(self, message: str) -> None:
        super().__init__(400, ErrorCode.INVALID_ONBOARDING, message)


def admission_year_range() -> tuple[int, int]:
    """Allowed admission years as ``(oldest, newest)``: ``today_ist.year - 50`` to this year."""
    this_year = today_ist().year
    return this_year - ADMISSION_YEAR_MAX_AGE_YEARS, this_year


def graduation_year_range(admission_year: int) -> tuple[int, int]:
    """Allowed graduation years as ``(oldest, newest)``: the admission year to this year + 10."""
    return admission_year, today_ist().year + GRADUATION_YEAR_MAX_AHEAD_YEARS


def invalid_graduation_year_message() -> str:
    """The ``400 INVALID_ONBOARDING`` message for a missing or out-of-range graduation year."""
    return INVALID_GRADUATION_YEAR_MESSAGE.format(
        newest=today_ist().year + GRADUATION_YEAR_MAX_AHEAD_YEARS
    )


async def validate_onboarding_details(
    session: AsyncSession,
    *,
    program_id: int | None,
    admission_year: int | None,
    graduation_year: int | None,
    consent: bool | None,
    require_consent: bool,
) -> Program:
    """Check programme, both years and (optionally) consent; return the chosen programme.

    Raises ``InvalidOnboardingError`` (``400 INVALID_ONBOARDING``) when the programme is missing,
    unknown or inactive, the admission year is outside ``admission_year_range()``, the graduation
    year is missing or outside ``graduation_year_range(admission_year)``, or ``require_consent``
    is set and ``consent`` is not exactly ``True``, in that order. A read only: nothing is
    written or committed.
    """
    program = None
    if (
        program_id is not None
        and not isinstance(program_id, bool)
        and 1 <= program_id <= PROGRAM_ID_MAX
    ):
        program = await programs_repo.get(session, program_id)
    if program is None or not program.is_active:
        raise InvalidOnboardingError(INVALID_PROGRAM_MESSAGE)

    oldest, newest = admission_year_range()
    if (
        admission_year is None
        or isinstance(admission_year, bool)
        or not oldest <= admission_year <= newest
    ):
        raise InvalidOnboardingError(INVALID_ADMISSION_YEAR_MESSAGE)

    first, last = graduation_year_range(admission_year)
    if (
        graduation_year is None
        or isinstance(graduation_year, bool)
        or not first <= graduation_year <= last
    ):
        # The newest year from the same clock reading as the check, even at IST midnight.
        raise InvalidOnboardingError(INVALID_GRADUATION_YEAR_MESSAGE.format(newest=last))

    if require_consent and consent is not True:
        raise InvalidOnboardingError(CONSENT_REQUIRED_MESSAGE)
    return program


def terms_to_record(user: User, *, accepted: bool, version: str | None, terms: Terms) -> bool:
    """Whether this ``POST /me/onboarding`` records a new acceptance of ``terms`` (#150, G27).

    A tick (``accepted``) must name the version the student was shown, and it must be the current
    one, else ``400 INVALID_ONBOARDING`` "The terms and conditions have changed..." (the page was
    out of date, or the rules changed meanwhile). Without a tick the submit is refused
    (``TERMS_REQUIRED_MESSAGE``) when ``terms_acceptance_due``: first registration, a renewal, a
    new version, or re-applying after an approval; otherwise the acceptance already stored is kept.
    """
    if accepted:
        if version != terms.version:
            raise InvalidOnboardingError(TERMS_CHANGED_MESSAGE)
        return True
    if terms_acceptance_due(user, terms.version):
        raise InvalidOnboardingError(TERMS_REQUIRED_MESSAGE)
    return False


async def accept_terms(session: AsyncSession, user: User, *, version: str) -> User:
    """``POST /me/terms``: record that the student accepted ``version`` of the terms (#150, R6).

    The rules gate: a student whose acceptance was used up by a renewal at the desk (R6), or who
    never accepted the current version, accepts here without sending photos. ``version`` must be
    the current one (``400 INVALID_ONBOARDING`` "The terms and conditions have changed..."). Locks
    the user row ``FOR NO KEY UPDATE``, stamps ``terms_accepted_at`` and ``terms_version``, adds a
    ``TERMS_ACCEPTED`` audit row (the student is the actor) and commits; a repeat records a fresh
    acceptance, as a tick sent anyway with the photos does. It never changes the verification
    status: an ``EXPIRED`` student is still asked again when sending photos (every renewal, G27).
    """
    terms = await load_current_terms(session)
    if version != terms.version:
        raise InvalidOnboardingError(TERMS_CHANGED_MESSAGE)
    locked = await users_repo.get_for_update(session, user.id)
    if locked is None:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, SESSION_ENDED_MESSAGE)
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
    program_id: int | None,
    admission_year: int | None,
    graduation_year: int | None,
    consent: bool,
    terms_accepted: bool,
    terms_version: str | None,
    front: bytes,
    back: bytes,
) -> User:
    """``POST /me/onboarding``: check, re-encode and store both photos, queue the ID check.

    Order: caller state, details and consent, then the terms (``terms_to_record``; all cheap) ->
    both images re-encoded in memory (nothing written if either fails) -> new files written under
    new random names -> lock the user row ``FOR NO KEY UPDATE``, re-check the state and the terms,
    update the row (with a new acceptance and its ``TERMS_ACCEPTED`` audit row when one is
    recorded), commit -> delete the previous files (best effort; the orphan sweep catches a
    failure). If the database step fails the new files are deleted and the old ones kept. Returns
    the updated user.
    """
    started = time.monotonic()
    user_id = user.id
    _assert_can_upload(user)
    await validate_onboarding_details(
        session,
        program_id=program_id,
        admission_year=admission_year,
        graduation_year=graduation_year,
        consent=consent,
        require_consent=True,
    )
    terms = await load_current_terms(session)
    terms_to_record(user, accepted=terms_accepted, version=terms_version, terms=terms)
    # validate_onboarding_details raised unless all three are set; narrow the types for mypy.
    if program_id is None or admission_year is None or graduation_year is None:
        raise InvalidOnboardingError(INVALID_PROGRAM_MESSAGE)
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
        record = terms_to_record(
            locked, accepted=terms_accepted, version=terms_version, terms=terms
        )
        previous_terms = locked.terms_version
        await users_repo.replace_id_card(
            session,
            locked,
            program_id=program_id,
            admission_year=admission_year,
            graduation_year=graduation_year,
            front_path=new_paths[0],
            back_path=new_paths[1],
            now=now_utc(),
            terms_version=terms.version if record else None,
        )
        if record:
            await record_audit(
                session,
                actor=locked,
                action=AuditAction.TERMS_ACCEPTED,
                target_type=AuditTarget.USER,
                target_id=locked.id,
                before={"terms_version": previous_terms},
                after={"terms_version": terms.version},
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
