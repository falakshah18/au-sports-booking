"""Student verification rules in one place (business-rules.md Rule 5; ADR-002, ADR-003, ADR-012).

This module owns four things and nothing else owns them:

* the allowed ``verification_status`` changes (``TRANSITIONS``, ``assert_transition``), which every
  endpoint or job that writes the status calls before it writes;
* what "onboarding complete" means (``onboarding_complete``);
* the status a student has *today*, including an expiry the nightly sweep has not recorded yet
  (``effective_status``);
* the "approved and not expired" guard for booking (``assert_verified_student``,
  ``assert_can_book`` and, for routes, ``app.auth.verified.require_verified_student``).

Whether an approved student has accepted the current terms is ``app.services.terms``.

It is plain functions over a ``User`` row: no database access, no commit, no clock except the
``today`` default, so it is cheap to call under a row lock and easy to test. Writing the
transitions is the job of the endpoint issues (#35, #39, #40, #41, #42, #43, #44, #68) and the
expiry sweep (#79); they call ``assert_transition`` and then set the columns.

Dates are calendar dates in IST (``app.core.time.today_ist``).
"""

import calendar
from collections.abc import Mapping
from datetime import date
from types import MappingProxyType
from typing import Final, NamedTuple

from app.auth.accounts import PERSONAL_ACCOUNT_BOOKING_MESSAGE, may_book_as_staff
from app.core.errors import ApiError, ErrorCode
from app.core.time import today_ist
from app.models.enums import RejectionCode, VerificationStatus
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.admin_users import ProposedUntilSource

__all__ = [
    "ACCOUNT_UNVERIFIED_MESSAGE",
    "DEFAULT_REJECTION_MESSAGES",
    "EXPIRY_OUT_OF_RANGE_MESSAGE",
    "INVALID_STATUS_TRANSITION_MESSAGE",
    "MANUAL_SOURCE",
    "MAX_VERIFIED_UNTIL_MONTHS",
    "TRANSITIONS",
    "ResolvedVerifiedUntil",
    "VerifiedUntilProposal",
    "add_months",
    "assert_can_book",
    "assert_transition",
    "assert_verified_student",
    "compute_verified_until",
    "effective_status",
    "is_allowed_transition",
    "may_book",
    "onboarding_complete",
    "rejection_message",
    "resolve_verified_until",
    "set_verified_until",
]

S = VerificationStatus

INVALID_STATUS_TRANSITION_MESSAGE: Final = "This student's status has just changed. Please refresh."
ACCOUNT_UNVERIFIED_MESSAGE: Final = "Your ID check isn't approved yet."

TRANSITIONS: Final[Mapping[VerificationStatus, frozenset[VerificationStatus]]] = MappingProxyType(
    {
        # (new) -> PENDING is an insert (#24), not a transition.
        # PENDING: re-send details and photos (#35), approve (#39, #41), reject (#40).
        S.PENDING: frozenset({S.PENDING, S.APPROVED, S.REVOKED}),
        # APPROVED: change verified_until (#42); the nightly sweep, or a correction that moves
        # verified_until into the past, expires them (#79, #42); revoke
        # (#42); a Super admin deleting the ID photos, or a staff member being removed, resets
        # them to PENDING (#44, #68).
        S.APPROVED: frozenset({S.APPROVED, S.EXPIRED, S.REVOKED, S.PENDING}),
        # REVOKED: re-upload (#35, #43) or re-approve, e.g. rejected by mistake (#39). REVOKED ->
        # REVOKED is refused: a second rejection of the same student is a stale click.
        S.REVOKED: frozenset({S.PENDING, S.APPROVED}),
        # EXPIRED: re-upload (#35, #43), approve or extend verified_until (#39, #42; only with
        # both ID photos on file), revoke (#42).
        S.EXPIRED: frozenset({S.PENDING, S.APPROVED, S.REVOKED}),
    }
)
"""Every allowed ``current -> target`` status change, by current status.

``X -> X`` appears only where the issue table has it (``PENDING``, ``APPROVED``: an update that
keeps the status). Photo deletion for ``REVOKED`` / ``EXPIRED`` students leaves the status
unchanged and is not a transition. The ID-photo precondition for ``EXPIRED``/``REVOKED`` ->
``APPROVED`` (``400 INVALID_ONBOARDING``) is checked by the approving endpoint, not here.
"""

DEFAULT_REJECTION_MESSAGES: Final[Mapping[RejectionCode, str]] = MappingProxyType(
    {
        RejectionCode.PHOTO_UNCLEAR: (
            "Your photo is blurry or too dark. Please retake it in good light."
        ),
        RejectionCode.NOT_AU_ID: (
            "This doesn't look like an Ahmedabad University ID card. Please send photos of the "
            "front and back of your University ID card."
        ),
        RejectionCode.NAME_MISMATCH: (
            "The name on the ID card doesn't match your Ahmedabad University account. Please "
            "send photos of your own University ID card."
        ),
        RejectionCode.OTHER: "Your ID photos weren't accepted. Please send them again.",
    }
)
"""Proposed student-facing text per reason (final copy: #88). Shown only when a row has no stored
``rejection_message``; normally the approver's exact message is stored and shown."""


def is_allowed_transition(current: VerificationStatus, target: VerificationStatus) -> bool:
    """Whether ``current -> target`` is in ``TRANSITIONS``."""
    return target in TRANSITIONS[current]


def assert_transition(current: VerificationStatus, target: VerificationStatus) -> None:
    """Raise ``409 INVALID_STATUS_TRANSITION`` unless ``current -> target`` is allowed.

    Call it with the status read **under the row lock** (``users`` ``FOR NO KEY UPDATE``) just
    before writing, so two staff acting on one student at once get exactly one winner and the
    other gets this error ("This student's status has just changed. Please refresh.").
    """
    if not is_allowed_transition(current, target):
        raise ApiError(409, ErrorCode.INVALID_STATUS_TRANSITION, INVALID_STATUS_TRANSITION_MESSAGE)


def onboarding_complete(user: User) -> bool:
    """The storage consent and both ID photos are stored (no programme or year since 0025).

    Always true for staff, who never onboard. This is ``User.onboarding_complete``, exposed here
    so every verification rule is importable from one module.
    """
    return user.onboarding_complete


def effective_status(user: User, today: date | None = None) -> VerificationStatus:
    """The status ``user`` has on ``today`` (default: today in IST).

    The stored status, except that an ``APPROVED`` student whose ``verified_until`` is before
    ``today`` is ``EXPIRED`` even if the nightly sweep has not run yet (late job, worker down).
    ``verified_until`` itself is still valid on that date: a student is ``EXPIRED`` from the day
    after it. Staff never expire. Use this, not ``user.verification_status``, for every decision
    about what a student may do and what ``GET /me`` reports; use the stored value only to decide
    which transition to write.
    """
    status = user.verification_status
    if (
        status == VerificationStatus.APPROVED
        and user.is_student
        and user.verified_until is not None
        and user.verified_until < (today if today is not None else today_ist())
    ):
        return VerificationStatus.EXPIRED
    return status


def rejection_message(user: User) -> str:
    """The text the student reads on "Photos not accepted": the stored message, else a default.

    Plain text, written by staff; never includes who rejected. Not meaningful unless the user is
    ``REVOKED``.
    """
    if user.rejection_message:
        return user.rejection_message
    return DEFAULT_REJECTION_MESSAGES[user.rejection_code or RejectionCode.OTHER]


def _long_date(value: date) -> str:
    return f"{value.day} {value:%B %Y}"


def _unverified() -> ApiError:
    return ApiError(403, ErrorCode.ACCOUNT_UNVERIFIED, ACCOUNT_UNVERIFIED_MESSAGE)


def assert_verified_student(user: User, today: date | None = None) -> None:
    """Raise ``403 ACCOUNT_UNVERIFIED`` unless ``user`` is a student who may book today.

    Requires: a student, ``effective_status == APPROVED`` and ``onboarding_complete``. An
    ``EXPIRED`` student with a ``verified_until`` is told "Your access ended on 30 June 2027.";
    every other case gets "Your ID check isn't approved yet.". Does not look at a booking date;
    use ``assert_can_book`` for that.
    """
    when = today if today is not None else today_ist()
    if not user.is_student:
        raise _unverified()
    status = effective_status(user, when)
    if status == VerificationStatus.EXPIRED and user.verified_until is not None:
        raise ApiError(
            403,
            ErrorCode.ACCOUNT_UNVERIFIED,
            f"Your access ended on {_long_date(user.verified_until)}.",
        )
    if status != VerificationStatus.APPROVED or not onboarding_complete(user):
        raise _unverified()


def assert_can_book(user: User, booking_date: date, today: date | None = None) -> None:
    """Raise ``403 ACCOUNT_UNVERIFIED`` unless ``user`` may book a slot on ``booking_date``.

    ``assert_verified_student`` plus ``booking_date <= verified_until`` (booking-engine.md §2
    step 5). Used by ``POST /bookings`` (#51) and the staff manual booking, which pass the
    student being booked for. Call it after the ``users`` row is locked and re-read, so a
    concurrent revoke or ``verified_until`` shortening is seen; the ``require_verified_student``
    route dependency is only the early, unlocked check.

    Staff booking for themselves (ADR-017, 19 Dec 2026) have no ID check and never expire, so
    only the account is checked: an ``@ahduni.edu.in`` one passes, a personal-account Super admin
    gets ``403 FORBIDDEN_ROLE`` (``PERSONAL_ACCOUNT_BOOKING_MESSAGE``).
    """
    if user.is_staff:
        if not may_book_as_staff(user.email):
            raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, PERSONAL_ACCOUNT_BOOKING_MESSAGE)
        return
    assert_verified_student(user, today)
    verified_until = user.verified_until
    if verified_until is None or booking_date > verified_until:
        until = f" on {_long_date(verified_until)}" if verified_until else ""
        raise ApiError(
            403,
            ErrorCode.ACCOUNT_UNVERIFIED,
            f"Your access ends{until}, so you can't book after that.",
        )


def may_book(user: User, today: date | None = None) -> bool:
    """``GET /me`` ``can_book``: whether ``user`` may book courts for themselves today.

    A student who passes ``assert_verified_student`` (approved, onboarded, not expired), or a
    staff member with an ``@ahduni.edu.in`` account (ADR-017). Accepting the current rules is
    separate (``terms.must_accept``); the booking date's own checks run at booking time.
    """
    if user.is_staff:
        return may_book_as_staff(user.email)
    try:
        assert_verified_student(user, today)
    except ApiError:
        return False
    return True


MANUAL_SOURCE: Final = "manual"
# A one-off end date (e.g. a one-semester exchange student) may reach as far as the longest
# renewal period Booking rules allow (verification_validity_months 1..60); decided 13 Dec 2026.
MAX_VERIFIED_UNTIL_MONTHS: Final = 60
EXPIRY_OUT_OF_RANGE_MESSAGE: Final = "Pick an expiry date from today to 5 years ahead."


class VerifiedUntilProposal(NamedTuple):
    """The ``verified_until`` an approval with no typed date stores, and where it comes from."""

    verified_until: date
    source: ProposedUntilSource


class ResolvedVerifiedUntil(NamedTuple):
    """The date an approval stores and where it came from (``validity_months`` | ``manual``)."""

    verified_until: date
    source: str


def add_months(start: date, months: int) -> date:
    """``start`` plus ``months`` calendar months, clamped to the month's last day.

    31 Jan + 1 month is 28 (or 29) Feb; no external date library is needed.
    """
    year, month_index = divmod(start.month - 1 + months, 12)
    year += start.year
    month = month_index + 1
    return date(year, month, min(start.day, calendar.monthrange(year, month)[1]))


def compute_verified_until(settings: SystemSettings, today: date) -> VerifiedUntilProposal:
    """The ``verified_until`` an approval on ``today`` (IST) gets by default (ADR-012; #46, #148).

    Pure: no database access. It is ``today`` plus ``settings.verification_validity_months``
    (1..60, 6 by default, never ``NULL``) calendar months with the end-of-month clamp, so an
    approval on 31 Aug lasts until 28 Feb (29 Feb in a leap year). Programme length and an
    academic year end are never used.
    """
    return VerifiedUntilProposal(
        add_months(today, settings.verification_validity_months),
        ProposedUntilSource.VALIDITY_MONTHS,
    )


def resolve_verified_until(
    requested: date | None, proposal: VerifiedUntilProposal, today: date
) -> ResolvedVerifiedUntil:
    """The date to store: the approver's ``requested`` date, else the computed ``proposal``.

    A requested date must be from ``today`` to ``MAX_VERIFIED_UNTIL_MONTHS`` (60) months ahead
    (end-of-month clamp, so from 29 Feb the last day is 28 Feb five years on); anything else
    raises ``400 VERIFICATION_EXPIRY_REQUIRED`` "Pick an expiry date from today to 5 years
    ahead.".
    With no requested date the proposal is always used.
    """
    if requested is not None:
        if requested < today or requested > add_months(today, MAX_VERIFIED_UNTIL_MONTHS):
            raise ApiError(400, ErrorCode.VERIFICATION_EXPIRY_REQUIRED, EXPIRY_OUT_OF_RANGE_MESSAGE)
        return ResolvedVerifiedUntil(requested, MANUAL_SOURCE)
    return ResolvedVerifiedUntil(proposal.verified_until, proposal.source.value)


def set_verified_until(user: User, new_date: date | None) -> None:
    """Set ``user.verified_until``; clear ``expiry_reminder_sent_at`` if the date changes (#80).

    The expiry reminder goes out once per ``verified_until`` and again only when the date
    changes, so every code path that sets, changes or clears the date (single and bulk approve,
    re-approval, extend or shorten, ID-photo deletion, staff promotion and removal, the CLI
    Super admin grant) calls this and never assigns the column directly
    (``tests/unit/test_verified_until_writes.py`` checks). Setting the same date again keeps the
    stamp, so no second reminder; clearing the date always clears the stamp. Does not flush or
    commit.
    """
    if new_date is None or new_date != user.verified_until:
        user.expiry_reminder_sent_at = None
    user.verified_until = new_date
