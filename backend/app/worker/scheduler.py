"""The daily-job scheduler (#78): IST run times, exactly once per day, with a run log.

An in-process asyncio loop that runs next to the outbox loop in ``python -m app.worker``. It wakes
every ``TICK_SECONDS`` and runs each registered ``Job`` that is due.

How to add a job (#79, #80, #119, #151): write ``async def my_job(session, today_ist) -> dict``
(stats, JSON-serialisable), then add one ``Job("my_job", time(0, 5), my_job)`` line to
``build_jobs()`` in ``app/worker/jobs.py``. Nothing else is needed. The function must be
idempotent and must catch up in one run (earlier missed days are never replayed).

A job is due when ``now_ist().time() >= run_at`` and ``job_runs`` has no ``SUCCEEDED`` row for
``(job_name, today_ist)``, so a worker that was down at 00:05 runs the job as soon as it starts.
Jobs due together run one after another in registration order.

Running a job, in one transaction: ``pg_try_advisory_xact_lock`` (false means another worker has
it: skip), re-check that the job is still due, upsert the ``RUNNING`` row, call the function,
mark ``SUCCEEDED`` and commit. The function must not commit or roll back: its work and the
``SUCCEEDED`` row commit together. A job that must commit in several batches sets
``commits_in_batches=True``: the scheduler then holds ``pg_try_advisory_lock`` on a dedicated
autocommit connection, commits the ``RUNNING`` row first, lets the function commit as it goes, and
releases the lock in ``finally``.

On an exception the job's work is rolled back and a separate transaction records ``FAILED`` with
``last_error``; the job is retried ``RETRY_DELAY`` later, at most ``MAX_ATTEMPTS`` attempts a day.
Logs: ``job.started``, ``job.finished`` (``stats``, ``duration_ms``) and ``job.failed``.
"""

import asyncio
import contextlib
import hashlib
import logging
import time as time_module
from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.time import now_ist, now_utc
from app.db.jsonb import to_jsonb_object
from app.db.session import create_session_factory
from app.models.enums import JobRunStatus
from app.models.job_run import JobRun

logger = logging.getLogger(__name__)

TICK_SECONDS = 30
RETRY_DELAY = timedelta(minutes=15)
MAX_ATTEMPTS = 3
HEARTBEAT_PATH = Path("/tmp/worker-heartbeat")  # noqa: S108
LAST_ERROR_MAX_CHARS = 1000
JOB_NAME_MAX_CHARS = 64

type JobFunc = Callable[[AsyncSession, date], Awaitable[dict[str, Any]]]


@dataclass(frozen=True)
class Job:
    """A daily job: ``func(session, today_ist)`` runs once per IST day from ``run_at`` on."""

    name: str
    run_at: time  # IST wall-clock time, naive
    func: JobFunc
    commits_in_batches: bool = False

    def __post_init__(self) -> None:
        if not self.name or len(self.name) > JOB_NAME_MAX_CHARS:
            raise ValueError(f"Job name must be 1 to {JOB_NAME_MAX_CHARS} characters.")
        if self.run_at.tzinfo is not None:
            raise ValueError("Job.run_at is an IST wall-clock time and must not carry a timezone.")


def advisory_lock_key(job_name: str) -> int:
    """Stable signed 64-bit advisory-lock key for ``job_name`` (the same in every process)."""
    digest = hashlib.sha256(f"au-sports-job:{job_name}".encode()).digest()
    return int.from_bytes(digest[:8], "big", signed=True)


def format_last_error(exc: BaseException) -> str:
    """Return only the exception class; messages can contain personal data or credentials."""
    return type(exc).__name__[:LAST_ERROR_MAX_CHARS]


class Scheduler:
    """Runs due ``jobs`` from a loop (``run``) or one pass at a time (``tick``)."""

    def __init__(
        self,
        engine: AsyncEngine,
        jobs: Sequence[Job],
        *,
        stop_event: asyncio.Event | None = None,
        heartbeat_path: Path | None = HEARTBEAT_PATH,
        tick_seconds: float = TICK_SECONDS,
    ) -> None:
        names = [job.name for job in jobs]
        if len(names) != len(set(names)):
            raise ValueError("Job names must be unique.")
        self._engine = engine
        self._session_factory = create_session_factory(engine)
        self._jobs = list(jobs)
        self._stop = stop_event or asyncio.Event()
        self._heartbeat_path = heartbeat_path
        self._tick_seconds = tick_seconds

    async def run(self) -> None:
        """Loop until the stop event is set: heartbeat, run what is due, sleep."""
        while not self._stop.is_set():
            self._touch_heartbeat()
            try:
                await self.tick()
            except Exception:
                # Database trouble must not kill the worker; the next tick tries again.
                logger.exception("job.tick_failed")
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=self._tick_seconds)

    async def tick(self) -> list[str]:
        """Run every due job once, in order; return the names of the jobs that actually ran."""
        now = now_ist()
        today = now.date()
        ran: list[str] = []
        for job in self._jobs:
            if self._stop.is_set():
                break
            if now.time() < job.run_at:
                continue
            async with self._session_factory() as session:
                due = await _is_due(session, job, today)
            if due and await self._run_job(job, today):
                ran.append(job.name)
        return ran

    def _touch_heartbeat(self) -> None:
        if self._heartbeat_path is None:
            return
        try:
            self._heartbeat_path.touch()
        except OSError:
            logger.exception("job.heartbeat_failed")

    async def _run_job(self, job: Job, today: date) -> bool:
        """Run ``job`` unless another worker has it or it is no longer due; True if it ran."""
        if job.commits_in_batches:
            return await self._run_batched(job, today)
        return await self._run_in_transaction(job, today)

    async def _run_in_transaction(self, job: Job, today: date) -> bool:
        started_at = now_utc()
        began = time_module.monotonic()
        try:
            async with self._session_factory() as session, session.begin():
                locked = await session.scalar(
                    select(func.pg_try_advisory_xact_lock(advisory_lock_key(job.name)))
                )
                if not locked or not await _is_due(session, job, today):
                    return False  # someone else has it, or finished it a moment ago
                attempts = await _mark_running(session, job, today, started_at)
                _log_started(job, today, attempts)
                stats = await job.func(session, today)
                await _mark_succeeded(session, job, today, stats)
        except Exception as exc:
            await self._record_failure(job, today, exc, started_at, increment=True, began=began)
            return True
        _log_finished(job, today, stats, began)
        return True

    async def _run_batched(self, job: Job, today: date) -> bool:
        key = advisory_lock_key(job.name)
        async with self._engine.connect() as raw:
            # Autocommit: no open transaction, so the idle-in-transaction timeout cannot end the
            # connection (and with it the lock) while the job works on other connections.
            lock_conn = await raw.execution_options(isolation_level="AUTOCOMMIT")
            if not await lock_conn.scalar(select(func.pg_try_advisory_lock(key))):
                return False
            try:
                return await self._run_batched_locked(job, today)
            finally:
                await lock_conn.scalar(select(func.pg_advisory_unlock(key)))

    async def _run_batched_locked(self, job: Job, today: date) -> bool:
        started_at = now_utc()
        began = time_module.monotonic()
        try:
            async with self._session_factory() as session:
                async with session.begin():
                    if not await _is_due(session, job, today):
                        return False
                    attempts = await _mark_running(session, job, today, started_at)
                _log_started(job, today, attempts)
                stats = await job.func(session, today)
                await session.rollback()  # drop anything the job left uncommitted
                async with session.begin():
                    await _mark_succeeded(session, job, today, stats)
        except Exception as exc:
            await self._record_failure(job, today, exc, started_at, increment=False, began=began)
            return True
        _log_finished(job, today, stats, began)
        return True

    async def _record_failure(
        self,
        job: Job,
        today: date,
        exc: Exception,
        started_at: datetime,
        *,
        increment: bool,
        began: float,
    ) -> None:
        """Record ``FAILED`` in its own transaction (the job's work has been rolled back).

        ``increment`` is true when the ``RUNNING`` upsert (which counts the attempt) was rolled
        back with the job; batched jobs committed it first, so their count is already right.
        """
        error = format_last_error(exc)
        finished_at = now_utc()
        try:
            async with self._session_factory() as session, session.begin():
                insert_stmt = insert(JobRun).values(
                    job_name=job.name,
                    run_date=today,
                    status=JobRunStatus.FAILED,
                    attempts=1,
                    started_at=started_at,
                    finished_at=finished_at,
                    last_error=error,
                )
                await session.execute(
                    insert_stmt.on_conflict_do_update(
                        constraint="uq_job_runs_job_name_run_date",
                        set_={
                            "status": JobRunStatus.FAILED,
                            "attempts": JobRun.attempts + 1 if increment else JobRun.attempts,
                            "started_at": started_at,
                            "finished_at": finished_at,
                            "last_error": error,
                        },
                    )
                )
        except Exception as record_exc:
            logger.error(
                "job.record_failed",
                extra={"job": job.name, "error_type": type(record_exc).__name__},
            )
        logger.error(
            "job.failed",
            extra={
                "job": job.name,
                "run_date": today.isoformat(),
                "duration_ms": _elapsed_ms(began),
                "last_error": error,
            },
        )


async def _is_due(session: AsyncSession, job: Job, today: date) -> bool:
    """True if there is no ``SUCCEEDED`` row today and a ``FAILED`` one may be retried.

    A ``FAILED`` row is retried once ``RETRY_DELAY`` has passed and attempts are left.

    A ``RUNNING`` row (a batched job's, or one left by a crash) counts as due: the advisory lock
    tells whether anyone really is running it.
    """
    row = await session.scalar(
        select(JobRun)
        .where(JobRun.job_name == job.name, JobRun.run_date == today)
        .execution_options(populate_existing=True)
    )
    if row is None or row.status is JobRunStatus.RUNNING:
        return True
    if row.status is JobRunStatus.SUCCEEDED:
        return False
    finished_at = row.finished_at or row.started_at
    return row.attempts < MAX_ATTEMPTS and now_utc() >= finished_at + RETRY_DELAY


async def _mark_running(session: AsyncSession, job: Job, today: date, started_at: datetime) -> int:
    """Upsert today's row as ``RUNNING`` with ``attempts + 1``; return the new attempt count."""
    insert_stmt = insert(JobRun).values(
        job_name=job.name,
        run_date=today,
        status=JobRunStatus.RUNNING,
        attempts=1,
        started_at=started_at,
    )
    attempts = await session.scalar(
        insert_stmt.on_conflict_do_update(
            constraint="uq_job_runs_job_name_run_date",
            set_={
                "status": JobRunStatus.RUNNING,
                "attempts": JobRun.attempts + 1,
                "started_at": started_at,
                "finished_at": None,
                "last_error": None,
            },
        ).returning(JobRun.attempts)
    )
    return int(attempts or 1)


async def _mark_succeeded(
    session: AsyncSession, job: Job, today: date, stats: dict[str, Any]
) -> None:
    row = await session.scalar(
        select(JobRun)
        .where(JobRun.job_name == job.name, JobRun.run_date == today)
        .execution_options(populate_existing=True)
    )
    assert row is not None  # noqa: S101 - _mark_running just wrote it in this transaction
    row.status = JobRunStatus.SUCCEEDED
    row.finished_at = now_utc()
    row.stats = to_jsonb_object(stats)
    row.last_error = None
    await session.flush()


def _elapsed_ms(began: float) -> int:
    return round((time_module.monotonic() - began) * 1000)


def _log_started(job: Job, today: date, attempts: int) -> None:
    logger.info(
        "job.started",
        extra={"job": job.name, "run_date": today.isoformat(), "attempts": attempts},
    )


def _log_finished(job: Job, today: date, stats: dict[str, Any], began: float) -> None:
    logger.info(
        "job.finished",
        extra={
            "job": job.name,
            "run_date": today.isoformat(),
            "stats": stats,
            "duration_ms": _elapsed_ms(began),
        },
    )
