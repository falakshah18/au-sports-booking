"""Rules & regulations a Super admin publishes (R3, decided 14 Dec 2026; #89).

``GET /admin/terms`` shows the version students accept now; ``POST /admin/terms`` publishes a new
list of rules as a new version. A new version means every student, approved ones included, sees
the rules again at their next sign-in: ``GET /me`` ``terms.must_accept`` becomes ``true``, and
sending photos or booking is refused until they accept (``POST /me/terms``). Apart from that,
students accept the current version before sending their ID photos (the first time, after a
rejection and at a renewal) and an approval does not clear the acceptance (ADR-014, amended 18 Dec
2026; ``app.services.terms``).
Rules identical to the current ones publish nothing (``200``, no audit row), so a double click
never makes everyone accept twice.

Rules in ``LOCKED_RULES`` (empty since #291, 19 Dec 2026: Super admins edit every rule) are not
part of the editable list (``AdminTerms.locked_rules``) and every published version would start
with them.
"""

from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import today_ist
from app.models.enums import AuditAction, AuditTarget
from app.models.terms_version import TermsVersion
from app.models.user import User
from app.repositories import terms_versions as terms_repo
from app.schemas.terms import AdminTerms
from app.services.audit import record_audit
from app.services.terms import LOCKED_RULES, Terms, current_terms

__all__ = [
    "TERMS_VERSION_CHANGED_MESSAGE",
    "editable_rules",
    "get_admin_terms",
    "next_version",
    "publish_terms",
]

TERMS_VERSION_CHANGED_MESSAGE: Final = (
    "Someone else published new rules since you opened this page. Reload to see them; your "
    "changes stay in the editor."
)


def editable_rules(rules: list[str] | tuple[str, ...]) -> list[str]:
    """A version's rules without the locked ones: what the editor shows and edits."""
    return [rule for rule in rules if rule not in LOCKED_RULES]


def next_version(taken: set[str], on_date: str) -> str:
    """The version for a publication on ``on_date`` (``YYYY-MM-DD`` in IST): the date itself, or
    ``<date>.2``, ``<date>.3``... when that date's version exists. No daily cap (a cap would be a
    ``500``): ten characters, a dot and up to nine digits fit ``VARCHAR(20)``."""
    if on_date not in taken:
        return on_date
    number = 2
    while f"{on_date}.{number}" in taken:
        number += 1
    return f"{on_date}.{number}"


async def _admin_view(session: AsyncSession, row: TermsVersion | None) -> AdminTerms:
    """``row`` (the latest version) as the editor sees it; the built-in text when ``None``."""
    if row is None:
        builtin = current_terms()
        return AdminTerms(
            version=builtin.version,
            locked_rules=list(LOCKED_RULES),
            rules=editable_rules(builtin.rules),
            published_at=None,
            published_by_name=None,
        )
    return AdminTerms(
        version=row.version,
        locked_rules=list(LOCKED_RULES),
        rules=editable_rules(row.rules),
        published_at=row.published_at,
        published_by_name=await terms_repo.publisher_name(session, row),
    )


async def get_admin_terms(session: AsyncSession) -> AdminTerms:
    """The current version; the built-in text (no publisher, no date) before the first publish."""
    return await _admin_view(session, await terms_repo.latest(session))


async def publish_terms(
    session: AsyncSession, *, actor: User, rules: list[str], based_on_version: str
) -> tuple[AdminTerms, bool]:
    """Publish the editable ``rules`` (cleaned by the schema, locked ones already left out) as the
    new current version, which stores the locked rules first and then ``rules``.

    Returns the current terms and whether a new version was created (``False`` when ``rules``
    equal the current editable ones and the current version has every locked rule: nothing is
    written). One transaction under the publish lock writes the version and one
    ``TERMS_PUBLISHED`` audit row (target ``terms``, the version; before and after hold the
    version and every rule students read) and commits.

    Concurrent edits (decided 16 Dec 2026, #89): when the current version is not
    ``based_on_version`` (the one the editor was opened on), someone else published since, and the
    publication is refused with ``409 TERMS_VERSION_CHANGED`` and nothing written, so nobody's
    rules are silently replaced. Identical rules are still the ``200`` no-op whatever the base (a
    retry after a lost response replaces nothing).
    """
    await terms_repo.lock_publishing(session)
    latest = await terms_repo.latest(session)
    current = current_terms() if latest is None else Terms(latest.version, tuple(latest.rules))
    has_locked = all(rule in current.rules for rule in LOCKED_RULES)
    if rules == editable_rules(current.rules) and has_locked:
        return await _admin_view(session, latest), False
    if current.version != based_on_version:
        raise ApiError(409, ErrorCode.TERMS_VERSION_CHANGED, TERMS_VERSION_CHANGED_MESSAGE)
    published = [*LOCKED_RULES, *rules]
    taken = await terms_repo.all_versions(session) | {current_terms().version}
    version = next_version(taken, today_ist().isoformat())
    row = await terms_repo.add(session, version=version, rules=published, published_by=actor)
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.TERMS_PUBLISHED,
        target_type=AuditTarget.TERMS,
        target_id=version,
        before={"version": current.version, "rules": list(current.rules)},
        after={"version": version, "rules": published},
    )
    await session.commit()
    return (
        AdminTerms(
            version=row.version,
            locked_rules=list(LOCKED_RULES),
            rules=editable_rules(row.rules),
            published_at=row.published_at,
            published_by_name=actor.full_name,
        ),
        True,
    )
