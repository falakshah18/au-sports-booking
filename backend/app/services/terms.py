"""The terms and conditions students accept before they send ID photos, at every renewal (#150).

Sports office decision of 18 Dec 2026 (ADR-014, which it amends): the rules are part of the
application. A student accepts the current rules BEFORE the ID photos step: on first sign-in, every
time they send photos again (after a rejection) and every time they renew (re-verify after their
access ended). Approval does not clear the acceptance and does not send the student back to the
rules: an approved student goes straight to booking. ``POST /me/terms`` records the acceptance
(``users.terms_accepted_at`` and ``users.terms_version``); ``POST /me/onboarding`` is refused
(``403 TERMS_NOT_ACCEPTED``) while ``terms_acceptance_due``, and so is ``POST /bookings`` for a
student who has not accepted the current version (defence in depth). The 14 Dec rule that the terms
are accepted after every approval is withdrawn.

"Every time" needs no extra column: an acceptance only covers the application it was made for.
A rejected or expired student whose acceptance is older than their last upload, rejection or
approval (``id_card_uploaded_at``, ``rejected_at``, ``approved_at``) accepts again before they can
send new photos (``terms_acceptance_due``). A student who is waiting or approved is only asked
again when the rules change (a new version). Staff booking for a student at the desk skips the
check (``app.services.manual_booking``).

Approval never waits for new rules (open item 23, product owner, 19 Dec 2026): staff approve,
bulk approve and renew at the desk whenever the student accepted the rules for this application,
in whatever version was current then (``terms_accepted_for_approval``). Only booking needs the
current version (``terms_current``).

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
from datetime import date, datetime, time, timedelta
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.enums import VerificationStatus
from app.models.user import User
from app.repositories import terms_versions as terms_repo
from app.services.verification import effective_status

__all__ = [
    "LOCKED_RULES",
    "TERMS_RULES",
    "TERMS_VERSION",
    "TERMS_VERSION_MAX_LENGTH",
    "Terms",
    "current_terms",
    "load_current_terms",
    "terms_acceptance_due",
    "terms_accepted_for_approval",
    "terms_current",
]

TERMS_VERSION_MAX_LENGTH: Final = 20
"""``users.terms_version`` is ``VARCHAR(20)`` (migration 0017)."""

TERMS_VERSION: Final = "2026-12-19"
"""The version of ``TERMS_RULES``. Change it with the rules, so everyone accepts again.

19 Dec 2026 (#86, #89): the sports rules (sportswear, own equipment) were added and the alumni
sentence was removed, so this is a new version; no migration is needed, because an acceptance of
an older version stops counting by itself. 18 Dec: the last built-in rule was reworded (accept
with every ID photo upload, not after every approval). 17 Dec: no no-show rule (migration 0025
also cleared every stored acceptance).
"""

LOCKED_RULES: Final[tuple[str, ...]] = ()
"""Rules every published version starts with, in this order; not part of the editable list.

Empty since #291 (19 Dec 2026, #89): the alumni / eligibility sentence is no longer in
the text students agree to, so Super admins edit every rule. Who may play is still enforced by
the ID check (R3), not by this text."""

TERMS_RULES: Final[tuple[str, ...]] = (
    "Only current Ahmedabad University students, faculty and staff whose ID check is approved "
    "may book and play.",
    "Book only for yourself, and bring your AU ID card: staff may ask to see it at the court.",
    "Keep to the booking rules shown in the app: how many bookings a day, when you can book and "
    "until when you can cancel.",
    "Come on time.",
    "If you can't come, cancel in the app so someone else can play.",
    "The sports office may block a court or cancel a booking for an event, repairs or safety. "
    "We email you when that happens.",
    "Wear sportswear when you play.",
    "You are responsible for your own equipment.",
    "If you break these rules, the sports office can stop your access.",
    "You accept these terms each time you send your ID card photos, including when you renew.",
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
    """``user`` has accepted ``version`` (the current one): what booking and approval need."""
    return user.terms_accepted_at is not None and user.terms_version == version


def last_application_event(user: User) -> datetime | None:
    """The latest of the last upload, approval, rejection and end of access.

    This is when the student's last application moved on, so an acceptance older than it was made
    for an earlier one. The end of access is the start (IST) of the day after ``verified_until``,
    only for a student whose access has ended: a renewal at the desk keeps ``approved_at``, so it
    is the expiry that makes the previous acceptance stale for the next renewal. ``None`` for a
    student with none of them (nothing sent yet).
    """
    events = [
        moment
        for moment in (user.id_card_uploaded_at, user.approved_at, user.rejected_at)
        if moment is not None
    ]
    if user.verified_until is not None and user.verification_status in (
        VerificationStatus.APPROVED,
        VerificationStatus.EXPIRED,
    ):
        # The first moment of the day after the last valid day; ``effective_status`` does the same.
        ended = datetime.combine(user.verified_until + timedelta(days=1), time.min, tzinfo=IST)
        events.append(ended)
    return max(events) if events else None


def terms_acceptance_due(user: User, version: str, today: date | None = None) -> bool:
    """Whether the student must accept ``version`` (the current one) before they send photos.

    ``GET /me`` ``terms.must_accept``; ``POST /me/onboarding`` is refused while it is true. Never
    for staff. Always when they have not accepted ``version`` (never accepted, or an older one:
    publishing new rules asks everyone again, whatever their status). An ``APPROVED`` student, or
    one who is ``PENDING`` with photos on file (waiting for the check, who may swap them within the
    same application), is not asked again for the version they have accepted. Everyone else is
    asked every time, even for the same version: a student who has not sent photos yet, a
    ``REVOKED`` one (rejected) and an ``EXPIRED`` one (renewing) must have accepted after their
    last upload, approval or rejection, so a re-upload and a renewal each start with the rules
    (decision of 18 Dec 2026). A new student has no such event: their first acceptance counts. An
    acceptance at the very instant of the event counts as after it (the real clock never ties;
    a frozen test clock does).
    """
    if not user.is_student:
        return False
    accepted_at = user.terms_accepted_at
    if accepted_at is None or user.terms_version != version:
        return True
    status = effective_status(user, today)
    if status == VerificationStatus.APPROVED:
        return False
    if status == VerificationStatus.PENDING and user.onboarding_complete:
        return False
    last_event = last_application_event(user)
    return last_event is not None and accepted_at < last_event


def terms_accepted_for_approval(user: User, today: date | None = None) -> bool:
    """Whether ``user`` has accepted the rules for what an approval of them decides.

    ``False`` means ``400 INVALID_ONBOARDING`` for a single approval and "Extend access", and an
    ``INCOMPLETE`` skip in a bulk approval. Open item 23 (product owner, 19 Dec 2026): a rules
    version published AFTER the student accepted never blocks the desk, so the version is not an
    input at all; the booking gate (``terms_current``) asks the student for the current version
    before they book instead. What is still needed is an acceptance for this application:

    - waiting (``PENDING``) or rejected (``REVOKED``, a rejection reversed by mistake): any
      acceptance on file. The upload is refused without one (``terms_acceptance_due``), so only
      photos sent before the rules gate existed (migration 0025 cleared every acceptance) can be
      waiting without one;
    - renewing a student whose access ended (``EXPIRED``, e.g. "Extend access" at the desk, with
      no new photos): an acceptance made after the access ended, like a renewal with new photos
      (decision of 18 Dec 2026, unchanged).

    An acceptance at the very instant of the event counts as after it, as in
    ``terms_acceptance_due``.
    """
    accepted_at = user.terms_accepted_at
    if accepted_at is None:
        return False
    if effective_status(user, today) != VerificationStatus.EXPIRED:
        return True
    last_event = last_application_event(user)
    return last_event is None or accepted_at >= last_event
