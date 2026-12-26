"""Queries for the personal-data retention job (ADR-011, #151): reads, locks and writes only.

No business rules and no commits: ``app/services/personal_data_retention.py`` owns those.
"""

import uuid
from collections.abc import Collection
from dataclasses import dataclass
from datetime import date
from typing import Any, Final

from sqlalchemy import (
    ColumnElement,
    Date,
    Integer,
    String,
    and_,
    case,
    cast,
    delete,
    exists,
    func,
    not_,
    or_,
    select,
    update,
)
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import aliased

from app.models.admin_block import AdminBlock
from app.models.audit_log import AuditLog
from app.models.email_outbox import EmailOutbox
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.models.system_settings import SystemSettings
from app.models.user import TOMBSTONE_DOMAIN, User

__all__ = [
    "TOMBSTONE_DOMAIN",
    "PurgeCandidate",
    "anonymise_identity",
    "clear_photos",
    "clear_profiles",
    "delete_outbox_for",
    "lock_batch",
    "retention_clock_started_on",
]

_IST: Final = "Asia/Kolkata"
_TOMBSTONE_PATTERN: Final = f"%@{TOMBSTONE_DOMAIN}"


@dataclass(frozen=True, slots=True)
class PurgeCandidate:
    """What the job needs of one row before it changes it (never logged).

    ``anonymised`` rows already lost their identity in an earlier run; only photo files that could
    not be deleted then are left, and they are retried.
    """

    id: uuid.UUID
    email: str
    front_path: str | None
    back_path: str | None
    anonymised: bool


def _ist_date(column: Any) -> ColumnElement[Any]:
    return cast(func.timezone(_IST, column), Date)


def retention_clock_started_on() -> ColumnElement[date]:
    """SQL: the IST date a student's 6-month clock started (G28, G29).

    - ``EXPIRED`` (and an ``APPROVED`` row whose date has passed, before the nightly sweep):
      ``verified_until``, the last day of access.
    - ``REVOKED`` (a rejection or a stopped access): the IST date of ``rejected_at``, else
      ``verified_until``. There is no "revoked_at" column; a revocation that does not set
      ``rejected_at`` counts from ``verified_until``, which can only make deletion later.
    - ``PENDING`` (never approved, or a renewal waiting for its check): the last upload, else the
      last sign-in (a student who never sent photos), and never before ``verified_until``.
      Re-uploading after an expiry or a revocation makes a student ``PENDING`` with a fresh
      upload, so a renewal restarts the clock.

    Any of them falls back to the sign-up day when its dates are missing.
    """
    created = _ist_date(User.created_at)
    last_activity = func.coalesce(
        _ist_date(User.id_card_uploaded_at), _ist_date(User.last_sign_in_at), created
    )
    return case(
        (
            User.verification_status == VerificationStatus.PENDING,
            func.greatest(last_activity, User.verified_until, type_=Date),
        ),
        (
            User.verification_status == VerificationStatus.REVOKED,
            func.coalesce(_ist_date(User.rejected_at), User.verified_until, created),
        ),
        else_=func.coalesce(User.verified_until, created),
    )


def _acted_as_staff() -> ColumnElement[bool]:
    """SQL: the user did something only staff can do (a removed staff member is a student now).

    Their name must stay readable on the Activity log, so the job never anonymises them. An audit
    row a user wrote about themselves does not count: a student's own ``TERMS_ACCEPTED`` (#150) or
    a bootstrap's ``STAFF_BOOTSTRAPPED`` names the user as actor and as target.
    """
    other = aliased(User)
    return or_(
        exists().where(
            AuditLog.actor_id == User.id,
            not_(
                and_(
                    AuditLog.target_type == AuditTarget.USER,
                    AuditLog.target_id == cast(User.id, String),
                )
            ),
        ),
        exists().where(AdminBlock.created_by == User.id),
        exists().where(SystemSettings.updated_by == User.id),
        exists().where(or_(other.approved_by == User.id, other.rejected_by == User.id)),
    )


def _removed_from_staff_since(cutoff: date) -> ColumnElement[bool]:
    """SQL: removed from staff on or after ``cutoff``. Staff are never deleted, so their own dates
    can be years old on the day they are removed; until that day they were using the system, so
    their 6 months cannot have started earlier."""
    return exists().where(
        AuditLog.action_type == AuditAction.STAFF_REMOVED,
        AuditLog.target_type == AuditTarget.USER,
        AuditLog.target_id == cast(User.id, String),
        _ist_date(AuditLog.created_at) >= cutoff,
    )


async def lock_batch(
    session: AsyncSession,
    *,
    cutoff: date,
    after: uuid.UUID | None,
    limit: int,
    protected_emails: Collection[str] = (),
) -> list[PurgeCandidate]:
    """Lock the next ``limit`` rows with work to do, in ``id`` order after ``after``.

    A row has work when it is a student whose clock started before ``cutoff``, who never acted as
    staff, was not removed from staff since ``cutoff`` and whose email is not in
    ``protected_emails`` (``SUPER_ADMIN_EMAILS``), or when it was anonymised before but still has
    photo paths (files that could not be deleted then).

    ``FOR UPDATE SKIP LOCKED``: a student in the middle of a request (a renewal upload, a booking)
    is skipped and the next run decides; the WHERE is evaluated under the lock, so a renewal that
    commits first wins. ``FOR UPDATE`` rather than ``FOR NO KEY UPDATE`` because the email (a
    unique key) changes. Paging by ``id`` means one run never looks at a row twice.
    """
    anonymised = User.email.like(_TOMBSTONE_PATTERN)
    due: list[ColumnElement[bool]] = [
        not_(anonymised),
        retention_clock_started_on() < cutoff,
        not_(_acted_as_staff()),
        not_(_removed_from_staff_since(cutoff)),
    ]
    if protected_emails:
        due.append(User.email.not_in(sorted(protected_emails)))
    stmt = (
        select(
            User.id,
            User.email,
            User.id_card_front_path,
            User.id_card_back_path,
            anonymised.label("anonymised"),
        )
        .where(
            User.role == Role.STUDENT,
            or_(
                and_(*due),
                and_(
                    anonymised,
                    or_(User.id_card_front_path.is_not(None), User.id_card_back_path.is_not(None)),
                ),
            ),
        )
        .order_by(User.id)
        .limit(limit)
        .with_for_update(skip_locked=True, of=User)
    )
    if after is not None:
        stmt = stmt.where(User.id > after)
    return [PurgeCandidate(*row) for row in (await session.execute(stmt)).all()]


async def delete_outbox_for(session: AsyncSession, emails: list[str]) -> int:
    """Delete every ``email_outbox`` row addressed to ``emails`` (any status); returns the count."""
    if not emails:
        return 0
    result = await session.execute(
        delete(EmailOutbox)
        .where(EmailOutbox.to_email.in_(emails))
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount)  # type: ignore[attr-defined]


async def anonymise_identity(session: AsyncSession, user_id: uuid.UUID) -> int:
    """Delete the student's name and email, in ``users`` and in the audit rows (G29, G36).

    Calls the SQL function ``anonymise_student_identity()``, which runs as the owner role (the
    app role may not change ``audit_logs``), reads the email and name itself, removes them from
    the details of the audit rows about the student and sets the tombstone email. Returns how
    many audit rows changed. The row must be a student not yet anonymised (else ``42501``).
    """
    result = await session.execute(select(func.anonymise_student_identity(user_id, type_=Integer)))
    return int(result.scalar_one())


async def clear_profiles(session: AsyncSession, ids: list[uuid.UUID]) -> int:
    """Clear the rest of the profile of the students ``ids`` (their identity is already gone).

    Cleared: programme, years, rejection text, reminder stamp, last sign-in and the terms
    acceptance (``terms_accepted_at`` / ``terms_version``, #150) and the privacy one
    (``privacy_accepted_at`` / ``privacy_version``, migration 0028). Kept: the row (``bookings`` and
    ``audit_logs`` point at it), role, status, the dates ``verified_until`` / ``approved_at`` /
    ``rejected_at`` / ``created_at`` (no personal data), the staff ids in ``approved_by`` /
    ``rejected_by``, and the photo columns, which ``clear_photos()`` clears once the files are
    gone.
    """
    result = await session.execute(
        update(User)
        .where(User.id.in_(ids))
        .values(
            program_id=None,
            admission_year=None,
            graduation_year=None,
            rejection_code=None,
            rejection_message=None,
            expiry_reminder_sent_at=None,
            last_sign_in_at=None,
            terms_accepted_at=None,
            terms_version=None,
            privacy_accepted_at=None,
            privacy_version=None,
        )
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount)  # type: ignore[attr-defined]


async def clear_photos(session: AsyncSession, ids: list[uuid.UUID]) -> int:
    """Clear the photo paths, upload time and consent of ``ids`` (their files are gone)."""
    result = await session.execute(
        update(User)
        .where(User.id.in_(ids))
        .values(
            id_card_front_path=None,
            id_card_back_path=None,
            id_card_uploaded_at=None,
            id_card_consent_at=None,
        )
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount)  # type: ignore[attr-defined]
