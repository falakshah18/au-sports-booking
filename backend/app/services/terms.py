"""The terms and conditions students accept after every ID approval and renewal (#150).

Sports office decision of 14 Dec 2026 (ADR-014): a student accepts the terms and conditions when
their ID check is approved, again at every renewal, and cannot book until they have. Every
approval, by any route, uses up the acceptance on file (``users.terms_accepted_at`` and
``users.terms_version`` are cleared together), so the student reads and accepts the current
version once per approval period, after the approval (``POST /me/terms``, ``403
TERMS_NOT_ACCEPTED`` from ``POST /bookings`` until then). Students still waiting for their ID
check, rejected, revoked or expired are not asked: they accept after their next approval.

The text is versioned (G27, R3, #89): the built-in text below is the first version, current until
a Super admin publishes one from the app (``app.services.admin_terms``, Booking rules). Published
versions are stored in ``terms_versions`` and every reader goes through
``load_current_terms(session)``, which falls back to the built-in text while nothing is published.
An acceptance is stored per version: publishing changed rules means a new version, and
acceptances of an older one stop counting.

Apart from ``load_current_terms`` (one read), plain functions over a ``User`` row, like
``app.services.verification``: no commit.
"""

from dataclasses import dataclass
from datetime import date
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import VerificationStatus
from app.models.user import User
from app.repositories import terms_versions as terms_repo
from app.services.verification import effective_status

__all__ = [
    "ELIGIBILITY_RULE",
    "LOCKED_RULES",
    "TERMS_RULES",
    "TERMS_VERSION",
    "TERMS_VERSION_MAX_LENGTH",
    "Terms",
    "current_terms",
    "load_current_terms",
    "must_accept_terms",
    "terms_current",
    "use_up_terms",
]

TERMS_VERSION_MAX_LENGTH: Final = 20
"""``users.terms_version`` is ``VARCHAR(20)`` (migration 0017)."""

TERMS_VERSION: Final = "2026-12-17"
"""The version of ``TERMS_RULES``. Change it with the rules, so everyone accepts again.

17 Dec 2026: two built-in rules were reworded (no no-show, accept after every approval), so this is
a new version; migration 0025 also clears every stored acceptance.
"""

ELIGIBILITY_RULE: Final = (
    "Alumni, past students and past faculty are not allowed to play; outside members and family "
    "are not allowed to play."
)
"""R3, word for word. Locked (decided 16 Dec 2026, #89): alumni can't book, only current students
(and current faculty and staff, through the student flow). Super admins can't edit or remove it:
every published version starts with it (``app.services.admin_terms``)."""

LOCKED_RULES: Final[tuple[str, ...]] = (ELIGIBILITY_RULE,)
"""Rules every published version starts with, in this order; not part of the editable list."""

TERMS_RULES: Final[tuple[str, ...]] = (
    "Only current Ahmedabad University students, faculty and staff whose ID check is approved "
    "may book and play.",
    ELIGIBILITY_RULE,
    "Book only for yourself, and bring your AU ID card: staff may ask to see it at the court.",
    "Keep to the booking rules shown in the app: how many bookings a day, when you can book and "
    "until when you can cancel.",
    "Come on time.",
    "If you can't come, cancel in the app so someone else can play.",
    "The sports office may block a court or cancel a booking for an event, repairs or safety. "
    "We email you when that happens.",
    "If you break these rules, the sports office can stop your access.",
    "You accept these terms again each time your ID check is approved or renewed.",
)
"""Plain sentences, shown as a list on the terms page (never HTML)."""


@dataclass(frozen=True, slots=True)
class Terms:
    """One version of the terms: what ``GET /terms`` serves and what a student accepts."""

    version: str
    rules: tuple[str, ...]


_CURRENT: Final = Terms(version=TERMS_VERSION, rules=TERMS_RULES)


def current_terms() -> Terms:
    """The built-in first version, current until a Super admin publishes one (R3).

    Code that serves or checks what students accept must use ``load_current_terms`` instead.
    """
    return _CURRENT


async def load_current_terms(session: AsyncSession) -> Terms:
    """The version students accept now: the latest published one, else the built-in text."""
    row = await terms_repo.latest(session)
    if row is None:
        return _CURRENT
    return Terms(version=row.version, rules=tuple(row.rules))


def terms_current(user: User, version: str) -> bool:
    """``user`` has accepted ``version`` (the current one): what booking needs."""
    return user.terms_accepted_at is not None and user.terms_version == version


def must_accept_terms(user: User, version: str, today: date | None = None) -> bool:
    """Whether the student must accept ``version`` (the current one) before they can book.

    ``GET /me`` ``terms.must_accept``. True only for a student whose *effective* status is
    ``APPROVED`` (so not for one past ``verified_until``, who is ``EXPIRED``) and who has not
    accepted ``version``: every approval or renewal clears the acceptance, and publishing a new
    version makes the old one stale. Never for staff, and not for a student who is waiting for
    their ID check, rejected, revoked or expired: they are asked after their next approval.
    """
    return (
        user.is_student
        and effective_status(user, today) == VerificationStatus.APPROVED
        and not terms_current(user, version)
    )


def use_up_terms(user: User) -> None:
    """Clear the acceptance on file (both columns together, ``ck_users_terms_accepted_together``).

    Every approval of a student calls this: the terms are accepted after the approval, so the
    acceptance of the previous period (or of an earlier approval) no longer counts. Does not flush.
    """
    user.terms_accepted_at = None
    user.terms_version = None
