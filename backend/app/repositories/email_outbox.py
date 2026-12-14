"""Queue (``enqueue_email``) and claim (``claim_next_due``) ``email_outbox`` rows (ADR-005).

Flushes only: the calling service or the worker owns the transaction and commits."""

from collections.abc import Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta

from pydantic import BaseModel, ValidationError
from sqlalchemy import case, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.jsonb import to_jsonb_object
from app.models.email_outbox import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate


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
