"""Super admin bootstrap helpers: the startup warning and the break-glass grant (#29).

``SUPER_ADMIN_EMAILS`` itself is applied at first sign-in (``app/services/auth.py``). The CLI
grant exists because that list only affects brand-new rows (docs/03-architecture/auth.md).
"""

import logging
from dataclasses import dataclass
from enum import StrEnum
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import Role, VerificationStatus
from app.models.user import User, normalize_email
from app.repositories import users as users_repo
from app.services.audit import AuditAction, AuditTarget, record_audit
from app.services.auth import AU_EMAIL_DOMAIN, is_au_account
from app.services.verification import set_verified_until

__all__ = [
    "CLI_SOURCE",
    "GrantOutcome",
    "GrantResult",
    "InvalidAuEmailError",
    "grant_super_admin",
    "warn_if_no_super_admin",
]

logger = logging.getLogger(__name__)

CLI_SOURCE: Final = "cli"


class InvalidAuEmailError(ValueError):
    """The address is not an ``@ahduni.edu.in`` email."""


class GrantOutcome(StrEnum):
    """What ``grant_super_admin`` did to the ``users`` table."""

    CREATED = "created"
    PROMOTED = "promoted"
    UNCHANGED = "unchanged"


@dataclass(frozen=True, slots=True)
class GrantResult:
    """Outcome of a grant: the row, what happened, and the changed fields before and after."""

    user: User
    outcome: GrantOutcome
    before: dict[str, str | None]
    after: dict[str, str | None]


def _snapshot(user: User) -> dict[str, str | None]:
    return {
        "role": user.role.value,
        "verification_status": user.verification_status.value,
        "verified_until": user.verified_until.isoformat() if user.verified_until else None,
    }


async def warn_if_no_super_admin(session: AsyncSession, super_admin_emails: list[str]) -> bool:
    """Log a WARNING and return True when there is no Super admin and no bootstrap list.

    Without either, nobody can reach Staff & roles; the fix is ``SUPER_ADMIN_EMAILS`` (for a
    brand-new email) or ``python -m app.cli grant-super-admin <email>``. No addresses are logged.
    """
    if super_admin_emails or await users_repo.super_admin_exists(session):
        return False
    logger.warning(
        "No super_admin exists and SUPER_ADMIN_EMAILS is empty: nobody can manage staff. Set "
        "SUPER_ADMIN_EMAILS or run `python -m app.cli grant-super-admin <email>`."
    )
    return True


async def grant_super_admin(session: AsyncSession, email: str) -> GrantResult:
    """Make ``email`` a Super admin (break-glass), audit it, and commit.

    Creates a pre-created-style row (no name, never signed in) when none exists, or sets an
    existing row to ``super_admin`` / ``APPROVED`` / ``verified_until = NULL``. The audit row is
    ``SUPER_ADMIN_GRANTED_CLI`` with no actor and ``details.source = "cli"``; it is written even
    when nothing changed, because every use is audited. Raises ``InvalidAuEmailError`` for an
    address outside ``@ahduni.edu.in``, before anything is written.
    """
    normalized = normalize_email(email)
    if not is_au_account(normalized, AU_EMAIL_DOMAIN):
        raise InvalidAuEmailError(f"{email!r} is not an @{AU_EMAIL_DOMAIN} address.")

    user = await users_repo.get_user_by_email(session, normalized, for_no_key_update=True)
    before: dict[str, str | None] | None = None
    if user is None:
        user = await users_repo.add_staff_user(session, email=normalized, role=Role.SUPER_ADMIN)
        outcome = GrantOutcome.CREATED
    else:
        before = _snapshot(user)
        user.role = Role.SUPER_ADMIN
        user.verification_status = VerificationStatus.APPROVED
        set_verified_until(user, None)
        await session.flush()
        outcome = GrantOutcome.UNCHANGED if _snapshot(user) == before else GrantOutcome.PROMOTED
    after = _snapshot(user)
    await record_audit(
        session,
        actor=None,
        action=AuditAction.SUPER_ADMIN_GRANTED_CLI,
        target_type=AuditTarget.USER,
        target_id=user.id,
        before=before,
        after=after,
        extra={"source": CLI_SOURCE},
    )
    await session.commit()
    return GrantResult(user=user, outcome=outcome, before=before or {}, after=after)
