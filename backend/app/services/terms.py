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
bulk approve and renew at the desk ("Extend access" included) whenever the student has any
agreement to the rules on file, in any version and from any time (``terms_accepted_for_approval``).
Only a student with no agreement at all is held. Booking needs the current version
(``terms_current``).

The text is versioned (G27, R3, #89): the built-in text below is the first version, current until
a Super admin publishes one from the app (``app.services.admin_terms``, Booking rules). Published
versions are stored in ``terms_versions`` and every reader goes through
``load_current_terms(session)``, which falls back to the built-in text while nothing is published.
An acceptance is stored per version: publishing changed rules means a new version, and
acceptances of an older one stop counting.

The privacy notice is agreed to on the same step (product owner, 22 Dec 2026, amending ADR-019,
which said nobody re-accepts it): ``POST /me/terms`` also records the privacy version the student
was shown (``users.privacy_accepted_at`` and ``users.privacy_version``, migration 0028). Every
time a Super admin publishes a new notice, everyone who plays (students, and staff who book for
themselves) agrees again before their next booking or photo upload, whatever their status:
``agreement_due`` is "the terms are due, or the privacy notice agreed to is not the current one"
(``privacy_current``). The current version is the latest ``privacy_versions`` row, else
``built-in`` (``load_current_privacy_version``). As with the terms, the desk never waits for it:
approval and renewal at the desk need only an agreement on file (``terms_accepted_for_approval``).

Apart from ``load_current_terms`` and ``load_current_privacy_version`` (one read each), plain
functions over a ``User`` row, like ``app.services.verification``: no commit.
"""

from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.enums import VerificationStatus
from app.models.user import User
from app.repositories import privacy_versions as privacy_repo
from app.repositories import terms_versions as terms_repo
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.services.verification import effective_status

__all__ = [
    "LOCKED_RULES",
    "TERMS_RULES",
    "TERMS_VERSION",
    "TERMS_VERSION_MAX_LENGTH",
    "Terms",
    "agreement_due",
    "current_terms",
    "load_current_privacy_version",
    "load_current_terms",
    "privacy_current",
    "terms_acceptance_due",
    "terms_accepted_for_approval",
    "terms_current",
]

TERMS_VERSION_MAX_LENGTH: Final = 20
"""``users.terms_version`` is ``VARCHAR(20)`` (migration 0017)."""

TERMS_VERSION: Final = "2026-12-21"
"""The version of ``TERMS_RULES``. Change it with the rules, so everyone accepts again.

21 Dec 2026: the rules were rewritten to follow the Sports Handbook 2026-27 (eligibility, ID card,
one-hour bookings, attire and footwear, food and intoxicants, conduct, care of equipment and
booking records, belongings, closures and wet courts), so this is a new version.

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
    "Sports facilities are for current Ahmedabad University students and employees only. You "
    "can book once your ID check is approved. Outsiders are not allowed in the sports "
    "complex.",
    "Book only for yourself, using your own University account, and carry your University ID "
    "card at all times: staff may ask to see it.",
    "Each booking is for one hour. Keep to the booking limits shown in the app: how many "
    "bookings you can make a day, when booking opens and until when you can cancel.",
    "Arrive on time. If you cannot come, cancel in the app so that others can use the court.",
    "Wear proper sports attire and suitable sports shoes. Use non-marking shoes on indoor "
    "courts; shoes with spikes or heels are not allowed on courts.",
    "Follow the rules of the game and of each facility. Food is not allowed on the courts and "
    "grounds; only non-PET water bottles are permitted.",
    "Liquor, cigarettes, drugs and other intoxicants are prohibited in the sports complex.",
    "Vandalism, physical altercations, unsafe conduct and inappropriate behaviour are not "
    "tolerated and are dealt with under the University's discipline policy.",
    "Use facilities and equipment with care. Misuse or damage may lead to penalties, "
    "including paying the replacement cost. The app records who booked each court and when, "
    "and the Sports Office may use these records if damage or an incident is reported.",
    "The University is not responsible for the loss or theft of personal belongings. Use the "
    "lockers in the University Centre.",
    "The Sports Office may block a court or cancel a booking for team training, competitions, "
    "events, maintenance or safety, and will email you when this happens. Courts are closed "
    "when the surface is wet.",
    "If you break these rules, the University may suspend your access to the sports facilities.",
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


async def load_current_privacy_version(session: AsyncSession) -> str:
    """The privacy notice version everyone agrees to now: the latest published one, else
    ``built-in`` (the app's own text, shown until the first publication)."""
    return await privacy_repo.latest_version(session) or BUILT_IN_PRIVACY_VERSION


def privacy_current(user: User, version: str) -> bool:
    """``user`` has agreed to ``version`` (the current one) of the privacy notice."""
    return user.privacy_accepted_at is not None and user.privacy_version == version


def agreement_due(
    user: User, terms_version: str, privacy_version: str, today: date | None = None
) -> bool:
    """Whether the user must agree on ``/terms`` (``POST /me/terms``) before photos or booking.

    ``GET /me`` ``terms.must_accept``. True while the terms are due (``terms_acceptance_due``:
    new rules, or a new application) or the privacy notice they agreed to is not the current one
    (``privacy_current``: never agreed, or a Super admin published a new notice since), whatever
    their status (product owner, 22 Dec 2026).
    """
    return terms_acceptance_due(user, terms_version, today) or not privacy_current(
        user, privacy_version
    )


def terms_current(user: User, version: str) -> bool:
    """``user`` has accepted ``version`` (the current one): what booking needs, together with
    ``privacy_current``. Approval and desk renewal need only an acceptance on file (item 23)."""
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

    ``GET /me`` ``terms.must_accept``; ``POST /me/onboarding`` is refused while it is true.
    Always when they have not accepted ``version`` (never accepted, or an older one: publishing
    new rules asks everyone again, whatever their status). An ``APPROVED`` student, or
    one who is ``PENDING`` with photos on file (waiting for the check, who may swap them within the
    same application), is not asked again for the version they have accepted. Everyone else is
    asked every time, even for the same version: a student who has not sent photos yet, a
    ``REVOKED`` one (rejected) and an ``EXPIRED`` one (renewing) must have accepted after their
    last upload, approval or rejection, so a re-upload and a renewal each start with the rules
    (decision of 18 Dec 2026). A new student has no such event: their first acceptance counts. An
    acceptance at the very instant of the event counts as after it (the real clock never ties;
    a frozen test clock does).

    Staff booking for themselves (ADR-017, 19 Dec 2026) owe it only when they have not accepted
    the current version: they send no photos, and the rules are asked only when they go to book.
    """
    if user.is_staff:
        return not terms_current(user, version)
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


def terms_accepted_for_approval(user: User) -> bool:
    """Whether ``user`` has an agreement to the rules on file, which is all the desk needs.

    ``False`` means ``400 INVALID_ONBOARDING`` for a single approval and "Extend access", and an
    ``INCOMPLETE`` skip in a bulk approval. Product owner, 19 Dec 2026: any agreement on file is
    enough, whatever its version and whenever it was made, for every status:

    - a rules version published AFTER the student agreed never blocks the desk (open item 23);
      the booking gate (``terms_current``) asks the student for the current version instead;
    - renewing a student whose access ended (``EXPIRED``, e.g. "Extend access" with no new
      photos) needs no new agreement made after the access ended. A renewal with new photos still
      starts with the rules, because the upload asks for them (``terms_acceptance_due``).

    Everyone must have an agreement on file (the app asks everyone the first time), so a student
    with none at all (photos sent before the rules gate existed: migration 0025 cleared every
    acceptance) is still held until they agree in the app. Approval never writes one for them.
    """
    return user.terms_accepted_at is not None
