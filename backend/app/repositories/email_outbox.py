"""Queue (``enqueue_email``) and claim (``claim_next_due``) ``email_outbox`` rows (ADR-005).

Flushes only: the calling service or the worker owns the transaction and commits."""

import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta

from pydantic import BaseModel, ValidationError
from sqlalchemy import ColumnElement, case, delete, func, select
from sqlalchemy.dialects.postgresql import distinct_on
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.jsonb import to_jsonb_object
from app.models.email_outbox import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.models.job_run import JobRun


def validate_typed_payload(template: EmailTemplate, payload: Mapping[str, object]) -> None:
    """Check ``payload`` against the template's typed payload (``app/services/email/payloads.py``)
    before it is persisted, so a wrong call site fails in tests. The error names the template
    only, never a value (names, reasons)."""
    from app.services.email import payloads

    models: dict[EmailTemplate, type[BaseModel]] = {
        EmailTemplate.VERIFICATION_APPROVED: payloads.VerificationApprovedPayload,
        EmailTemplate.VERIFICATION_REVOKED: payloads.VerificationRevokedPayload,
        EmailTemplate.VERIFICATION_EXPIRING: payloads.VerificationExpiringPayload,
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN: payloads.BookingCancelledByAdminPayload,
    }
    try:
        models[template].model_validate(payload)
    except ValidationError:
        raise ValueError(f"Invalid payload for {template.value}.") from None


async def enqueue_email(
    session: AsyncSession,
    *,
    to_email: str,
    template: EmailTemplate,
    payload: Mapping[str, object],
) -> EmailOutbox:
    """Add a ``PENDING`` email to the caller's transaction and flush it.

    Call it in the same transaction as the change that triggers the email, so both commit or
    neither does. ``payload`` holds only the template's variables; dates, datetimes (as IST),
    UUIDs and enum members are stored as JSON strings.
    """
    template = EmailTemplate(template)
    validate_typed_payload(template, payload)
    email = EmailOutbox(
        to_email=to_email,
        template=template,
        payload=to_jsonb_object(payload),
    )
    session.add(email)
    await session.flush()
    return email


# Send order (#74): time-critical cancellations first, so a start-of-term bulk approval cannot
# delay them. Templates not listed sort last.
TEMPLATE_PRIORITY: dict[EmailTemplate, int] = {
    EmailTemplate.BOOKING_CANCELLED_BY_ADMIN: 1,
    EmailTemplate.VERIFICATION_REVOKED: 2,
    EmailTemplate.VERIFICATION_APPROVED: 3,
    EmailTemplate.VERIFICATION_EXPIRING: 4,
}
_LOWEST_PRIORITY = 99


@dataclass(frozen=True)
class SentCounts:
    """How many emails were sent in the last minute and in the last 24 hours."""

    last_minute: int
    last_24h: int


async def claim_next_due(session: AsyncSession, *, now: datetime) -> EmailOutbox | None:
    """Lock and return the next due ``PENDING`` row, or ``None`` when nothing is due.

    ``FOR UPDATE SKIP LOCKED``: a row another worker holds is skipped, never waited for, so two
    workers never claim the same row. The lock lasts until the caller's transaction ends, so the
    caller sends and records the outcome in that same transaction.
    """
    priority = case(
        *((EmailOutbox.template == template, rank) for template, rank in TEMPLATE_PRIORITY.items()),
        else_=_LOWEST_PRIORITY,
    )
    statement = (
        select(EmailOutbox)
        .where(EmailOutbox.status == EmailStatus.PENDING, EmailOutbox.next_attempt_at <= now)
        .order_by(priority, EmailOutbox.next_attempt_at, EmailOutbox.created_at)
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    return (await session.execute(statement)).scalar_one_or_none()


# Taken by every send (transaction-scoped), so the sent counts read under it are exact. An
# arbitrary constant; nothing else in the app takes advisory locks.
SEND_BUDGET_LOCK_KEY = 0x41555F4F5554424F


async def lock_send_budget(session: AsyncSession) -> None:
    """Wait for any other worker's send to finish, then hold the send lock until commit.

    Without it, two workers could each read "one email left today", both send, and pass the
    daily (or per-minute) limit. The lock lasts as long as the caller's transaction, which
    includes the send and the ``SENT`` update, so a count read after it sees every earlier send.
    It also ends if the worker dies. Sends are one at a time across workers, which the limits
    (about 20 a minute) make no slower in practice.
    """
    await session.execute(select(func.pg_advisory_xact_lock(SEND_BUDGET_LOCK_KEY)))


async def count_sent(session: AsyncSession, *, now: datetime) -> SentCounts:
    """Count ``SENT`` rows with ``sent_at`` in the last minute and the last 24 hours."""
    minute_ago = now - timedelta(minutes=1)
    day_ago = now - timedelta(hours=24)
    last_minute = func.count().filter(EmailOutbox.sent_at > minute_ago)
    statement = select(last_minute, func.count()).where(
        EmailOutbox.status == EmailStatus.SENT, EmailOutbox.sent_at > day_ago
    )
    minute_count, day_count = (await session.execute(statement)).one()
    return SentCounts(last_minute=minute_count, last_24h=day_count)


async def count_due(session: AsyncSession, *, now: datetime) -> int:
    """Count ``PENDING`` rows whose ``next_attempt_at`` has passed (emails waiting)."""
    statement = (
        select(func.count())
        .select_from(EmailOutbox)
        .where(EmailOutbox.status == EmailStatus.PENDING, EmailOutbox.next_attempt_at <= now)
    )
    return (await session.execute(statement)).scalar_one()


def mark_sent(email: EmailOutbox, *, now: datetime) -> None:
    """Record a send the server accepted (the caller commits)."""
    email.status = EmailStatus.SENT
    email.sent_at = now
    email.attempts += 1
    email.last_error = None


def mark_retry(email: EmailOutbox, *, next_attempt_at: datetime, error: str) -> None:
    """Record a temporary failure: one more attempt, tried again at ``next_attempt_at``."""
    email.attempts += 1
    email.last_error = error
    email.next_attempt_at = next_attempt_at


def mark_failed(email: EmailOutbox, *, error: str) -> None:
    """Record a failure that ends in ``FAILED``, the terminal state (counts as an attempt)."""
    email.attempts += 1
    email.last_error = error
    email.status = EmailStatus.FAILED


def defer(email: EmailOutbox, *, until: datetime, error: str) -> None:
    """Put the row back for ``until`` without counting an attempt (quota or auth pause)."""
    email.last_error = error
    email.next_attempt_at = until


async def delete_finished_older_than(session: AsyncSession, *, now: datetime, days: int) -> int:
    """Delete ``SENT`` and ``FAILED`` rows created more than ``days`` days before ``now``.

    ``PENDING`` rows are never deleted. Flushes only; returns the number of rows deleted.
    """
    result = await session.execute(
        delete(EmailOutbox)
        .where(
            EmailOutbox.status.in_((EmailStatus.SENT, EmailStatus.FAILED)),
            EmailOutbox.created_at < now - timedelta(days=days),
        )
        .execution_options(synchronize_session=False)
    )
    return int(result.rowcount)  # type: ignore[attr-defined]


# --- Failure visibility (#81) ------------------------------------------------------------------


@dataclass(frozen=True)
class QueueCounts:
    """Numbers for the summary: ``oldest_due_at`` is the oldest ``next_attempt_at`` already due."""

    pending: int
    due_now: int
    oldest_due_at: datetime | None
    failed_last_7_days: int


async def queue_counts(session: AsyncSession, *, now: datetime) -> QueueCounts:
    """Count the queue in one query (rows are never loaded)."""
    pending = EmailOutbox.status == EmailStatus.PENDING
    due = pending & (EmailOutbox.next_attempt_at <= now)
    failed_recent = (EmailOutbox.status == EmailStatus.FAILED) & (
        EmailOutbox.created_at > now - timedelta(days=7)
    )
    statement = select(
        func.count().filter(pending),
        func.count().filter(due),
        func.min(EmailOutbox.next_attempt_at).filter(due),
        func.count().filter(failed_recent),
    )
    row = (await session.execute(statement)).one()
    return QueueCounts(
        pending=row[0], due_now=row[1], oldest_due_at=row[2], failed_last_7_days=row[3]
    )


@dataclass(frozen=True)
class OutboxFilters:
    """Filters of the email list; ``created_from`` inclusive, ``created_before`` exclusive."""

    status: EmailStatus | None = None
    template: EmailTemplate | None = None
    created_from: datetime | None = None
    created_before: datetime | None = None


def _where(filters: OutboxFilters) -> list[ColumnElement[bool]]:
    clauses: list[ColumnElement[bool]] = []
    if filters.status is not None:
        clauses.append(EmailOutbox.status == filters.status)
    if filters.template is not None:
        clauses.append(EmailOutbox.template == filters.template)
    if filters.created_from is not None:
        clauses.append(EmailOutbox.created_at >= filters.created_from)
    if filters.created_before is not None:
        clauses.append(EmailOutbox.created_at < filters.created_before)
    return clauses


async def list_emails(
    session: AsyncSession, filters: OutboxFilters, *, offset: int, limit: int
) -> tuple[list[EmailOutbox], int]:
    """One page of rows, newest first, and the total that matches ``filters``.

    Loads whole rows including ``payload``; callers must map them to a response that leaves it out.
    """
    where = _where(filters)
    total = (
        await session.execute(select(func.count()).select_from(EmailOutbox).where(*where))
    ).scalar_one()
    statement = (
        select(EmailOutbox)
        .where(*where)
        .order_by(EmailOutbox.created_at.desc(), EmailOutbox.id)
        .offset(offset)
        .limit(limit)
    )
    return list((await session.execute(statement)).scalars()), total


async def get_for_update(session: AsyncSession, email_id: uuid.UUID) -> EmailOutbox | None:
    """Lock and return one row (so a retry cannot race the worker's claim), or ``None``."""
    statement = select(EmailOutbox).where(EmailOutbox.id == email_id).with_for_update()
    return (await session.execute(statement)).scalar_one_or_none()


def reset_for_retry(email: EmailOutbox, *, now: datetime) -> bool:
    """Put a ``FAILED`` row back to ``PENDING`` (attempts 0, due now). ``False``: not ``FAILED``.

    ``last_error`` is kept until the next attempt overwrites it. The caller commits.
    """
    if email.status != EmailStatus.FAILED:
        return False
    email.status = EmailStatus.PENDING
    email.attempts = 0
    email.next_attempt_at = now
    return True


async def failed_ids(
    session: AsyncSession, *, created_from: datetime | None = None
) -> list[uuid.UUID]:
    """The ids of ``FAILED`` rows (created at or after ``created_from``), oldest first."""
    statement = select(EmailOutbox.id).where(EmailOutbox.status == EmailStatus.FAILED)
    if created_from is not None:
        statement = statement.where(EmailOutbox.created_at >= created_from)
    return list((await session.execute(statement.order_by(EmailOutbox.created_at))).scalars())


async def latest_job_runs(session: AsyncSession) -> list[JobRun]:
    """The newest ``job_runs`` row (by ``run_date``) of each job, by job name."""
    statement = (
        select(JobRun)
        .ext(distinct_on(JobRun.job_name))
        .order_by(JobRun.job_name, JobRun.run_date.desc())
    )
    return list((await session.execute(statement)).scalars())
