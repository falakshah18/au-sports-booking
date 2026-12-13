"""Email problems for Super admins: ``/api/v1/admin/email-outbox`` (api-design.md; #81).

No field carries ``payload``, a body or the raw ``last_error``: ``last_error_summary`` is a plain
sentence chosen from the error type (``app/services/email_outbox_admin.py``).
"""

import uuid
from datetime import date, datetime

from pydantic import BaseModel, ConfigDict

from app.models.enums import EmailStatus, EmailTemplate

__all__ = ["EmailOutboxItem", "EmailOutboxList", "EmailOutboxSummary", "JobRunSummary"]


class _ResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class JobRunSummary(_ResponseModel):
    """The latest ``job_runs`` row of one daily job (#78).

    ``stats`` keeps only the numbers the job reported (anything else is left out); ``last_error``
    is never sent.
    """

    job_name: str
    last_run_date: date
    status: str
    finished_at: datetime | None
    stats: dict[str, int | float] | None


class EmailOutboxSummary(_ResponseModel):
    """Queue health. ``failed_last_7_days`` counts ``FAILED`` rows created in the last 7 days."""

    pending: int
    due_now: int
    oldest_due_at: datetime | None
    sent_last_24h: int
    daily_limit: int
    failed_last_7_days: int
    jobs: list[JobRunSummary]


class EmailOutboxItem(_ResponseModel):
    """One queued email. Datetimes are ISO 8601 in IST."""

    id: uuid.UUID
    to_email: str
    template: EmailTemplate
    status: EmailStatus
    attempts: int
    last_error_summary: str | None
    created_at: datetime
    sent_at: datetime | None
    next_attempt_at: datetime


class EmailOutboxList(_ResponseModel):
    """A page of emails, newest first."""

    items: list[EmailOutboxItem]
    total: int
    page: int
    page_size: int
