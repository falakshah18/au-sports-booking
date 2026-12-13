"""Email problems for Super admins and ops: summary, list and retry (#81, ADR-005).

Used by ``/api/v1/admin/email-outbox`` (the router checks ``VIEW_AUDIT_LOG`` for reading and
``MANAGE_SETUP`` for the retry) and by the ops CLI (``app/worker/outbox_cli.py``).

``payload`` and the raw ``last_error`` never leave this module: the response carries
``last_error_summary``, a fixed sentence chosen from the error class that the worker stored at
the start of ``last_error`` (``format_last_error`` in ``app/worker/outbox.py``). The server's own
message is never shown.
"""

import uuid
from datetime import date, datetime, time, timedelta
from typing import Any, Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import IST, to_ist
from app.models.email_outbox import EmailOutbox
from app.models.enums import AuditAction, AuditTarget, EmailStatus, EmailTemplate
from app.models.user import User
from app.repositories import email_outbox as repo
from app.schemas.email_outbox import (
    EmailOutboxItem,
    EmailOutboxList,
    EmailOutboxSummary,
    JobRunSummary,
)
from app.services.audit import record_audit

__all__ = [
    "DATE_RANGE_INVALID",
    "ERROR_SUMMARIES",
    "UNKNOWN_ERROR_SUMMARY",
    "get_summary",
    "list_emails",
    "retry_email",
    "retry_failed",
    "summarize_error",
]

DATE_RANGE_INVALID: Final = "from_date must be on or before to_date."
UNKNOWN_ERROR_SUMMARY: Final = "Sending failed for an unexpected reason"
# The class name that starts ``last_error`` -> the sentence a Super admin reads.
ERROR_SUMMARIES: Final[dict[str, str]] = {
    "PermanentEmailError": "The mail server didn't accept this address",
    "TemporaryEmailError": "Couldn't reach the mail server",
    "QuotaExceededError": "The mailbox's daily limit was reached",
    "SmtpAuthError": "The mail server refused our sign-in",
    "EmailRenderError": "The email couldn't be built from its details",
    "UnknownTemplateError": "The email couldn't be built from its details",
}


def summarize_error(last_error: str | None) -> str | None:
    """A plain sentence for a stored ``last_error``; ``None`` when there was no error."""
    if not last_error:
        return None
    name = last_error.split(":", 1)[0].split(" ", 1)[0]
    return ERROR_SUMMARIES.get(name, UNKNOWN_ERROR_SUMMARY)


def _item(email: EmailOutbox) -> EmailOutboxItem:
    return EmailOutboxItem(
        id=email.id,
        to_email=email.to_email,
        template=email.template,
        status=email.status,
        attempts=email.attempts,
        last_error_summary=summarize_error(email.last_error),
        created_at=to_ist(email.created_at),
        sent_at=to_ist(email.sent_at) if email.sent_at is not None else None,
        next_attempt_at=to_ist(email.next_attempt_at),
    )


def day_start(day: date) -> datetime:
    """Midnight IST at the start of ``day``."""
    return datetime.combine(day, time.min, tzinfo=IST)


def _created_from(day: date | None) -> datetime | None:
    """The lower bound for ``created_at`` on or after ``day`` (IST); ``None`` means no bound.

    1 January of year 1 also means no bound: its IST midnight is before the first UTC instant
    Python can hold, so the driver could not send it (a 500 before this guard).
    """
    if day is None or day == date.min:
        return None
    return day_start(day)


def _counts_only(stats: dict[str, Any] | None) -> dict[str, int | float] | None:
    """The numbers of a job's ``stats``; anything else a job reported stays out of the API."""
    if stats is None:
        return None
    return {
        key: value
        for key, value in stats.items()
        if isinstance(value, int | float) and not isinstance(value, bool)
    }


async def get_summary(
    session: AsyncSession, *, now: datetime, daily_limit: int
) -> EmailOutboxSummary:
    """Queue numbers plus the latest run of each daily job."""
    counts = await repo.queue_counts(session, now=now)
    sent = await repo.count_sent(session, now=now)
    runs = await repo.latest_job_runs(session)
    return EmailOutboxSummary(
        pending=counts.pending,
        due_now=counts.due_now,
        oldest_due_at=to_ist(counts.oldest_due_at) if counts.oldest_due_at else None,
        sent_last_24h=sent.last_24h,
        daily_limit=daily_limit,
        failed_last_7_days=counts.failed_last_7_days,
        jobs=[
            JobRunSummary(
                job_name=run.job_name,
                last_run_date=run.run_date,
                status=run.status.value,
                finished_at=to_ist(run.finished_at) if run.finished_at else None,
                stats=_counts_only(run.stats),
            )
            for run in runs
        ],
    )


async def list_emails(
    session: AsyncSession,
    *,
    status: EmailStatus | None = None,
    template: EmailTemplate | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    page: int = 1,
    page_size: int = 25,
) -> EmailOutboxList:
    """One page, newest first. Dates are inclusive IST days of ``created_at`` (``422`` if
    reversed)."""
    if from_date is not None and to_date is not None and from_date > to_date:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, DATE_RANGE_INVALID)
    filters = repo.OutboxFilters(
        status=status,
        template=template,
        created_from=_created_from(from_date),
        created_before=(
            day_start(to_date) + timedelta(days=1)
            if to_date is not None and to_date != date.max
            else None
        ),
    )
    rows, total = await repo.list_emails(
        session, filters, offset=(page - 1) * page_size, limit=page_size
    )
    return EmailOutboxList(
        items=[_item(row) for row in rows], total=total, page=page, page_size=page_size
    )


async def retry_email(
    session: AsyncSession, *, actor: User | None, email_id: uuid.UUID, now: datetime
) -> EmailOutboxItem:
    """Put a ``FAILED`` email back to ``PENDING`` (attempts 0, due now) and audit it.

    Any other status returns the row unchanged and writes nothing. ``actor=None`` is the CLI.
    Raises ``404 NOT_FOUND`` for an unknown id. Commits.
    """
    email = await repo.get_for_update(session, email_id)
    if email is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, "We couldn't find that email.")
    await _retry_locked(session, email, actor=actor, now=now)
    item = _item(email)
    await session.commit()
    return item


async def _retry_locked(
    session: AsyncSession, email: EmailOutbox, *, actor: User | None, now: datetime
) -> bool:
    before = {"status": email.status, "attempts": email.attempts}
    if not repo.reset_for_retry(email, now=now):
        return False
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.EMAIL_RETRIED,
        target_type=AuditTarget.EMAIL_OUTBOX,
        target_id=email.id,
        before=before,
        after={"status": email.status, "attempts": email.attempts},
        extra={"template": email.template, **({"source": "cli"} if actor is None else {})},
    )
    return True


async def retry_failed(session: AsyncSession, *, since: date | None, now: datetime) -> int:
    """Retry every ``FAILED`` email created on or after ``since`` (IST); the number retried.

    System action (``actor_id`` NULL, ``details.source = "cli"``). Commits.
    """
    count = 0
    for email_id in await repo.failed_ids(session, created_from=_created_from(since)):
        email = await repo.get_for_update(session, email_id)
        if email is not None and await _retry_locked(session, email, actor=None, now=now):
            count += 1
    await session.commit()
    return count
