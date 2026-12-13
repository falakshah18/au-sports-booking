"""Queries for the personal-data retention job (ADR-011, #151): reads, locks and writes only.

No business rules and no commits: ``app/services/personal_data_retention.py`` owns those.
"""

import uuid
from dataclasses import dataclass
from datetime import date
from typing import Final

from sqlalchemy import ColumnElement, Date, String, case, cast, delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.email_outbox import EmailOutbox
from app.models.enums import Role, VerificationStatus
from app.models.user import User

__all__ = [
    "TOMBSTONE_DOMAIN",
    "PurgeCandidate",
    "access_ended_on",
    "anonymise_users",
    "delete_outbox_for",
    "lock_due",
]

# Reserved by RFC 2606, so a tombstone address can never receive mail or clash with a real one.
TOMBSTONE_DOMAIN: Final = "deleted.invalid"
_IST: Final = "Asia/Kolkata"


@dataclass(frozen=True, slots=True)
class PurgeCandidate:
    """What the job needs of one student before the row is anonymised (never logged)."""

    id: uuid.UUID
    email: str
    front_path: str | None
    back_path: str | None


def _ist_date(column: ColumnElement[object]) -> ColumnElement[date]:
    return cast(func.timezone(_IST, column), Date)


def access_ended_on() -> ColumnElement[date]:
    """SQL: the last day the student had access, or the day it was withdrawn.

    ``EXPIRED`` (and an ``APPROVED`` row whose date has passed): ``verified_until``.
    ``REVOKED``: the IST date of ``rejected_at``, else ``verified_until``, else sign-up day.
    There is no "revoked_at" column, so a revocation that does not set ``rejected_at`` counts
    from ``verified_until``, which can only make deletion later, never earlier.
    """
    created = _ist_date(User.created_at)
    return case(
        (
            User.verification_status == VerificationStatus.REVOKED,
            func.coalesce(_ist_date(User.rejected_at), User.verified_until, created),
        ),
        else_=func.coalesce(User.verified_until, created),
    )


async def lock_due(session: AsyncSession, *, cutoff: date, limit: int) -> list[PurgeCandidate]:
    """Lock up to ``limit`` students whose access ended before ``cutoff`` and who are not purged.

    ``FOR UPDATE SKIP LOCKED``: a student being renewed right now is skipped (tomorrow's run
    decides), and the WHERE is re-checked after a wait, so a renewal that commits first wins.
    Staff and already-anonymised rows (tombstone email) never match.
    """
    stmt = (
        select(User.id, User.email, User.id_card_front_path, User.id_card_back_path)
        .where(
            User.role == Role.STUDENT,
            access_ended_on() < cutoff,
            User.email.not_like(f"%@{TOMBSTONE_DOMAIN}"),
            # Not PENDING (a renewal in progress). APPROVED is included only because its date can
            # have passed before the nightly sweep ran; access_ended_on() < cutoff then decides.
            User.verification_status != VerificationStatus.PENDING,
        )
        .order_by(User.id)
        .limit(limit)
        .with_for_update(skip_locked=True, of=User)
    )
    return [PurgeCandidate(*row) for row in (await session.execute(stmt)).all()]


async def delete_outbox_for(session: AsyncSession, emails: list[str]) -> int:
    """Delete every ``email_outbox`` row addressed to ``emails`` (any status); returns the count."""
    result = await session.execute(
        delete(EmailOutbox)
        .where(EmailOutbox.to_email.in_(emails))
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount)  # type: ignore[attr-defined]


async def anonymise_users(session: AsyncSession, ids: list[uuid.UUID]) -> int:
    """Clear the profile of the students ``ids`` and give each a tombstone email.

    Kept: the row itself (``bookings`` and ``audit_logs`` reference it), role, status and the
    dates ``verified_until`` / ``approved_at`` / ``rejected_at`` (no personal data; they keep
    the 6-month count stable), ``created_at`` and the staff ids in ``approved_by`` /
    ``rejected_by``.
    """
    tombstone = (
        func.concat("deleted-", func.replace(cast(User.id, String), "-", ""))
        + f"@{TOMBSTONE_DOMAIN}"
    )
    result = await session.execute(
        update(User)
        .where(User.id.in_(ids))
        .values(
            email=tombstone,
            full_name=None,
            program_id=None,
            admission_year=None,
            graduation_year=None,
            id_card_front_path=None,
            id_card_back_path=None,
            id_card_uploaded_at=None,
            id_card_consent_at=None,
            rejection_code=None,
            rejection_message=None,
            expiry_reminder_sent_at=None,
            last_sign_in_at=None,
        )
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount)  # type: ignore[attr-defined]
