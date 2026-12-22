"""Queries on ``privacy_versions`` (21 Dec 2026): no business rules, no commits."""

from typing import Final

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.privacy_version import PrivacyVersion
from app.models.user import User

PRIVACY_PUBLISH_LOCK_KEY: Final = 0x50524956
"""``pg_advisory_xact_lock`` key that serialises publications ("PRIV" in ASCII hex)."""
_LOCK_PUBLISH = text("SELECT pg_advisory_xact_lock(:key)")


async def latest(session: AsyncSession) -> PrivacyVersion | None:
    """The most recently published version (the current one), or ``None`` before the first."""
    stmt = select(PrivacyVersion).order_by(PrivacyVersion.id.desc()).limit(1)
    return (await session.scalars(stmt)).first()


async def latest_version(session: AsyncSession) -> str | None:
    """The current version string only (``GET /me`` and booking need no body), or ``None``."""
    stmt = select(PrivacyVersion.version).order_by(PrivacyVersion.id.desc()).limit(1)
    return (await session.scalars(stmt)).first()


async def lock_publishing(session: AsyncSession) -> None:
    """Hold the publish lock until the transaction ends."""
    await session.execute(_LOCK_PUBLISH, {"key": PRIVACY_PUBLISH_LOCK_KEY})


async def all_versions(session: AsyncSession) -> set[str]:
    """Every published version string (for picking an unused one)."""
    return set((await session.scalars(select(PrivacyVersion.version))).all())


async def add(
    session: AsyncSession, *, version: str, body: str, published_by: User
) -> PrivacyVersion:
    """Insert a new version (flushed, not committed)."""
    row = PrivacyVersion(version=version, body=body, published_by=published_by.id)
    session.add(row)
    await session.flush()
    return row


async def publisher_name(session: AsyncSession, row: PrivacyVersion) -> str | None:
    """The full name of whoever published ``row`` (``None`` for a removed account)."""
    if row.published_by is None:
        return None
    stmt = select(User.full_name).where(User.id == row.published_by)
    return (await session.scalars(stmt)).first()
