"""The privacy notice a Super admin publishes (21 Dec 2026).

``GET /privacy`` (anyone, signed in or not) returns the current notice; ``GET``/``POST
/admin/privacy`` (Super admins only, ``MANAGE_SETUP``) show and publish it. A notice identical to
the current one publishes nothing (``200``, no audit row) and asks nobody anything. Like new
terms, a new privacy notice asks everyone (students, and staff who book for themselves) to agree
again on ``/terms`` before their next booking or photo upload (product owner, 22 Dec 2026,
amending ADR-019); publishing rewrites no user row, people are asked by comparison (see
``app.services.terms.agreement_due``).
"""

from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import today_ist
from app.models.enums import AuditAction, AuditTarget
from app.models.privacy_version import PrivacyVersion
from app.models.user import User
from app.repositories import privacy_versions as privacy_repo
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION, AdminPrivacy, PrivacyNotice
from app.services.admin_terms import next_version
from app.services.audit import record_audit

__all__ = [
    "PRIVACY_VERSION_CHANGED_MESSAGE",
    "get_admin_privacy",
    "get_privacy",
    "publish_privacy",
]

PRIVACY_VERSION_CHANGED_MESSAGE: Final = (
    "Someone else published a new privacy notice since you opened this page. Reload to see it; "
    "your changes stay in the editor."
)


async def _admin_view(session: AsyncSession, row: PrivacyVersion | None) -> AdminPrivacy:
    if row is None:
        return AdminPrivacy(
            version=BUILT_IN_PRIVACY_VERSION, body=None, published_at=None, published_by_name=None
        )
    return AdminPrivacy(
        version=row.version,
        body=row.body,
        published_at=row.published_at,
        published_by_name=await privacy_repo.publisher_name(session, row),
    )


async def get_privacy(session: AsyncSession) -> PrivacyNotice:
    """The current notice for everyone (no publisher name)."""
    row = await privacy_repo.latest(session)
    if row is None:
        return PrivacyNotice(version=BUILT_IN_PRIVACY_VERSION, body=None, published_at=None)
    return PrivacyNotice(version=row.version, body=row.body, published_at=row.published_at)


async def get_admin_privacy(session: AsyncSession) -> AdminPrivacy:
    """The current notice as the editor sees it."""
    return await _admin_view(session, await privacy_repo.latest(session))


async def publish_privacy(
    session: AsyncSession, *, actor: User, body: str, based_on_version: str
) -> tuple[AdminPrivacy, bool]:
    """Publish ``body`` (cleaned by the schema) as the new current notice.

    Returns the current notice and whether a version was created (``False`` when ``body`` equals
    the published one: nothing written). Under the publish lock: ``409 PRIVACY_VERSION_CHANGED``
    when the current version is not ``based_on_version``; else one new row and one
    ``PRIVACY_PUBLISHED`` audit row (target ``privacy_notice``, the version; before and after
    hold the version and the full text), then commit.
    """
    await privacy_repo.lock_publishing(session)
    latest = await privacy_repo.latest(session)
    if latest is not None and latest.body == body:
        return await _admin_view(session, latest), False
    current_version = BUILT_IN_PRIVACY_VERSION if latest is None else latest.version
    if current_version != based_on_version:
        raise ApiError(409, ErrorCode.PRIVACY_VERSION_CHANGED, PRIVACY_VERSION_CHANGED_MESSAGE)
    version = next_version(await privacy_repo.all_versions(session), today_ist().isoformat())
    row = await privacy_repo.add(session, version=version, body=body, published_by=actor)
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.PRIVACY_PUBLISHED,
        target_type=AuditTarget.PRIVACY_NOTICE,
        target_id=version,
        before={"version": current_version, "body": None if latest is None else latest.body},
        after={"version": version, "body": body},
    )
    await session.commit()
    return (
        AdminPrivacy(
            version=row.version,
            body=row.body,
            published_at=row.published_at,
            published_by_name=actor.full_name,
        ),
        True,
    )
