"""Shared validation of the onboarding details: programme, admission year and consent.

Used by ``POST /me/onboarding`` (#35) and the staff correction of programme/year on ID checks
(#42), so both reject the same inputs with the same ``400 INVALID_ONBOARDING``.
"""

from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import today_ist
from app.models.program import Program
from app.repositories import programs as programs_repo

ADMISSION_YEAR_MAX_AGE_YEARS: Final = 10
"""Largest allowed ``programs.duration_years``; the oldest admission year still plausible."""

INVALID_PROGRAM_MESSAGE: Final = "Choose your programme from the list."
INVALID_ADMISSION_YEAR_MESSAGE: Final = "Choose the year you joined AU."
CONSENT_REQUIRED_MESSAGE: Final = "Please tick the box to agree to us keeping your photos."


class InvalidOnboardingError(ApiError):
    """``400 INVALID_ONBOARDING`` with a message that is safe to show the person."""

    def __init__(self, message: str) -> None:
        super().__init__(400, ErrorCode.INVALID_ONBOARDING, message)


def admission_year_range() -> tuple[int, int]:
    """Allowed admission years as ``(oldest, newest)``: ``today_ist.year - 10`` to this year."""
    this_year = today_ist().year
    return this_year - ADMISSION_YEAR_MAX_AGE_YEARS, this_year


async def validate_onboarding_details(
    session: AsyncSession,
    *,
    program_id: int | None,
    admission_year: int | None,
    consent: bool | None,
    require_consent: bool,
) -> Program:
    """Check programme, admission year and (optionally) consent; return the chosen programme.

    Raises ``InvalidOnboardingError`` (``400 INVALID_ONBOARDING``) when the programme is missing,
    unknown or inactive, the year is outside ``admission_year_range()``, or ``require_consent``
    is set and ``consent`` is not exactly ``True``. A read only: nothing is written or committed.
    """
    program = None if program_id is None else await programs_repo.get(session, program_id)
    if program is None or not program.is_active:
        raise InvalidOnboardingError(INVALID_PROGRAM_MESSAGE)

    oldest, newest = admission_year_range()
    if (
        admission_year is None
        or isinstance(admission_year, bool)
        or not oldest <= admission_year <= newest
    ):
        raise InvalidOnboardingError(INVALID_ADMISSION_YEAR_MESSAGE)

    if require_consent and consent is not True:
        raise InvalidOnboardingError(CONSENT_REQUIRED_MESSAGE)
    return program
