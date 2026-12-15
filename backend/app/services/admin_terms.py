"""Rules & regulations a Super admin publishes (R3, decided 14 Dec 2026; #89).

``GET /admin/terms`` shows the version students accept now; ``POST /admin/terms`` publishes a new
list of rules as a new version. A new version means every student sees the rules gate again at
their next sign-in: ``GET /me`` ``terms.must_accept`` becomes ``true``, booking is refused until
they accept (``POST /me/terms``) and approval/ onboarding ask for the new version (the existing
version logic of #150). Rules identical to the current ones publish nothing (``200``, no audit
row), so a double click never makes everyone accept twice.
"""

from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import today_ist
from app.models.enums import AuditAction, AuditTarget
from app.models.user import User
from app.repositories import terms_versions as terms_repo
from app.schemas.terms import AdminTerms
from app.services.audit import record_audit
from app.services.terms import current_terms

__all__ = ["get_admin_terms", "next_version", "publish_terms"]

_MAX_SAME_DAY: Final = 99


def next_version(taken: set[str], on_date: str) -> str:
    """The version for a publication on ``on_date`` (``YYYY-MM-DD`` in IST): the date itself, or
    ``<date>.2``, ``<date>.3``... when that date's version exists. Fits ``VARCHAR(20)``."""
    if on_date not in taken:
        return on_date
    for number in range(2, _MAX_SAME_DAY + 1):
        candidate = f"{on_date}.{number}"
        if candidate not in taken:
            return candidate
    raise ValueError("too many terms versions published on one day")  # pragma: no cover


async def get_admin_terms(session: AsyncSession) -> AdminTerms:
    """The current version; the built-in text (no publisher, no date) before the first publish."""
    row = await terms_repo.latest(session)
    if row is None:
        builtin = current_terms()
        return AdminTerms(
            version=builtin.version,
            rules=list(builtin.rules),
            published_at=None,
            published_by_name=None,
        )
    return AdminTerms(
        version=row.version,
        rules=list(row.rules),
        published_at=row.published_at,
        published_by_name=await terms_repo.publisher_name(session, row),
    )


async def publish_terms(
    session: AsyncSession, *, actor: User, rules: list[str]
) -> tuple[AdminTerms, bool]:
    """Publish ``rules`` (already cleaned by the schema) as the new current version.

    Returns the current terms and whether a new version was created (``False`` when ``rules``
    equal the current ones: nothing is written). One transaction under the publish lock writes
    the version and one ``TERMS_PUBLISHED`` audit row (target ``terms``, the version; before and
    after hold the version and the rules) and commits.
    """
    await terms_repo.lock_publishing(session)
    current = await get_admin_terms(session)
    if rules == current.rules:
        return current, False
    taken = await terms_repo.all_versions(session) | {current_terms().version}
    version = next_version(taken, today_ist().isoformat())
    row = await terms_repo.add(session, version=version, rules=rules, published_by=actor)
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.TERMS_PUBLISHED,
        target_type=AuditTarget.TERMS,
        target_id=version,
        before={"version": current.version, "rules": current.rules},
        after={"version": version, "rules": rules},
    )
    await session.commit()
    return (
        AdminTerms(
            version=row.version,
            rules=list(row.rules),
            published_at=row.published_at,
            published_by_name=actor.full_name,
        ),
        True,
    )
