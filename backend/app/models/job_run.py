"""One row per daily job and IST day: the scheduler's run log and its exactly-once guard (#78)."""

from datetime import date, datetime
from typing import Any

from sqlalchemy import BigInteger, CheckConstraint, SmallInteger, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, enum_column
from app.models.enums import JobRunStatus


class JobRun(Base):
    """The outcome of ``job_name`` on ``run_date`` (an IST calendar date).

    ``SUCCEEDED`` means the job is done for that day; ``FAILED`` rows are retried until
    ``attempts`` reaches the limit (``app/worker/scheduler.py``). ``last_error`` stores only the
    exception class; exception messages can contain personal data or credentials.
    """

    __tablename__ = "job_runs"
    __table_args__ = (
        UniqueConstraint("job_name", "run_date", name="uq_job_runs_job_name_run_date"),
        CheckConstraint("status IN ('RUNNING', 'SUCCEEDED', 'FAILED')", name="status"),
        CheckConstraint("attempts >= 0", name="attempts_non_negative"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    job_name: Mapped[str] = mapped_column(String(64))
    run_date: Mapped[date]
    status: Mapped[JobRunStatus] = mapped_column(enum_column(JobRunStatus, 10))
    attempts: Mapped[int] = mapped_column(SmallInteger)
    started_at: Mapped[datetime]
    finished_at: Mapped[datetime | None]
    stats: Mapped[dict[str, Any] | None] = mapped_column(JSONB)
    last_error: Mapped[str | None] = mapped_column(Text)
