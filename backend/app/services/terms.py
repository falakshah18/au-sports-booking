"""The terms and conditions students accept at registration and at every renewal (#150).

Decision G27 (13 Dec 2026): a short versioned terms page (the booking rules, with a link to the
privacy notice that the page adds, #103) with its own checkbox, separate from the photo-storage
consent, stored as ``users.terms_accepted_at`` + ``users.terms_version`` and accepted again at each
renewal (decision #46).

The text and its version are hard-coded here for now. R3 (14 Dec 2026, a later PR) lets Super
admins publish the rules from the app: every reader goes through ``current_terms()``, so only that
function changes. An acceptance is stored per version: publishing changed rules means a new
version, and acceptances of an older one stop counting.

Plain functions over a ``User`` row, like ``app.services.verification``: no database access, no
commit.
"""

from dataclasses import dataclass
from datetime import date
from typing import Final

from app.models.enums import VerificationStatus
from app.models.user import User
from app.services.verification import effective_status

__all__ = [
    "TERMS_RULES",
    "TERMS_VERSION",
    "TERMS_VERSION_MAX_LENGTH",
    "Terms",
    "current_terms",
    "terms_acceptance_due",
    "terms_current",
]

TERMS_VERSION_MAX_LENGTH: Final = 20
"""``users.terms_version`` is ``VARCHAR(20)`` (migration 0017)."""

TERMS_VERSION: Final = "2026-12-14"
"""The version of ``TERMS_RULES``. Change it with the rules, so everyone accepts again."""

TERMS_RULES: Final[tuple[str, ...]] = (
    "Only current Ahmedabad University students, faculty and staff whose ID check is approved "
    "may book and play.",
    # R3, word for word.
    "Alumni, past students and past faculty are not allowed to play; outside members and family "
    "are not allowed to play.",
    "Book only for yourself, and bring your AU ID card: staff may ask to see it at the court.",
    "Keep to the booking rules shown in the app: how many bookings a day, when you can book and "
    "until when you can cancel.",
    "Come on time. If you don't come, staff can mark you as a no-show.",
    "If you can't come, cancel in the app so someone else can play.",
    "The sports office may block a court or cancel a booking for an event, repairs or safety. "
    "We email you when that happens.",
    "If you break these rules, the sports office can stop your access.",
    "You accept these terms again each time you renew your ID check.",
)
"""Plain sentences, shown as a list on the terms page (never HTML)."""


@dataclass(frozen=True, slots=True)
class Terms:
    """One version of the terms: what ``GET /terms`` serves and what a student accepts."""

    version: str
    rules: tuple[str, ...]


_CURRENT: Final = Terms(version=TERMS_VERSION, rules=TERMS_RULES)


def current_terms() -> Terms:
    """The version students accept now (hard-coded until R3 reads the published rules)."""
    return _CURRENT


def terms_current(user: User, version: str) -> bool:
    """``user`` has accepted ``version`` (the current one): what approval needs.

    Approval does not ask for a *fresh* acceptance: the tick at each renewal is asked when the
    student sends their details (``terms_acceptance_due``), and an approver renewing at the
    Reception Desk has no tick to ask for.
    """
    return user.terms_accepted_at is not None and user.terms_version == version


def terms_acceptance_due(user: User, version: str, today: date | None = None) -> bool:
    """Whether the student must tick the terms box before ``POST /me/onboarding`` is accepted.

    Never for staff. Always when they have not accepted ``version`` (never accepted, or an older
    version: R3's "a new version must be accepted"). Never while effectively ``APPROVED`` with the
    current version (they are not asked again on later visits). Always when ``EXPIRED``: a renewal
    asks again even for the same version (G27, #46). ``PENDING`` and ``REVOKED`` students are
    asked again only when their acceptance came before their last approval (``approved_at``): it
    was used by that approval, so re-applying after access was stopped, or after the photos were
    deleted, starts a new approval period. A first registration or a renewal that was rejected and
    is sent again keeps the acceptance it already has.
    """
    if not user.is_student:
        return False
    accepted_at = user.terms_accepted_at
    if accepted_at is None or user.terms_version != version:
        return True
    status = effective_status(user, today)
    if status == VerificationStatus.APPROVED:
        return False
    if status == VerificationStatus.EXPIRED:
        return True
    return user.approved_at is not None and accepted_at <= user.approved_at
