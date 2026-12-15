"""Queries on ``terms_versions`` (R3, #89): no business rules, no commits."""

from typing import Final

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.terms_version import TermsVersion
from app.models.user import User

TERMS_PUBLISH_LOCK_KEY: Final = 0x5445524D
"""``pg_advisory_xact_lock`` key that serialises publications ("TERM" in ASCII hex)."""
_LOCK_PUBLISH = text("SELECT pg_advisory_xact_lock(:key)")


async def latest(session: AsyncSession) -> TermsVersion | None:
    """The most recently published version (the current one), or ``None`` before the first."""
    stmt = select(TermsVersion).order_by(TermsVersion.id.desc()).limit(1)
    return (await session.scalars(stmt)).first()


async def lock_publishing(session: AsyncSession) -> None:
    """Hold the publish lock until the transaction ends, so two publications never pick the
    same version or both compare with the same "current" text."""
    await session.execute(_LOCK_PUBLISH, {"key": TERMS_PUBLISH_LOCK_KEY})


async def all_versions(session: AsyncSession) -> set[str]:
    """Every published version string (for picking an unused one)."""
    return set((await session.scalars(select(TermsVersion.version))).all())


async def add(
    session: AsyncSession, *, version: str, rules: list[str], published_by: User
) -> TermsVersion:
    """Insert a new version (flushed, not committed)."""
    row = TermsVersion(version=version, rules=rules, published_by=published_by.id)
    session.add(row)
    await session.flush()
    return row


async def publisher_name(session: AsyncSession, row: TermsVersion) -> str | None:
    """The full name of whoever published ``row`` (``None`` for the built-in text, a removed
    account or a personal-data deletion)."""
    if row.published_by is None:
        return None
    stmt = select(User.full_name).where(User.id == row.published_by)
    return (await session.scalars(stmt)).first()
