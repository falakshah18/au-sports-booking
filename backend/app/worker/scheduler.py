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

A non-batched job holds ``pg_try_advisory_lock`` on a dedicated connection and commits its
``RUNNING`` row before calling the function. The function's work and the ``SUCCEEDED`` update then
commit together in one transaction. A job that commits in several batches sets
``commits_in_batches=True``: the scheduler commits ``RUNNING`` first and lets the function commit
as it goes. Both modes renew the ``RUNNING`` lease and verify that the lock is still held. A stale
``RUNNING`` row is retried only after ``RETRY_DELAY``; retries are capped at ``MAX_ATTEMPTS`` a day.

On an exception a separate transaction records ``FAILED``; transactional job work is rolled back,
while prior commits made by a batched job remain. ``last_error`` and failure logs contain only the
exception class, avoiding personal data or credentials that may appear in messages. Logs:
``job.started``, ``job.finished`` (``stats``, ``duration_ms``) and ``job.failed``.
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

from sqlalchemy import func, select, text, update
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
RUNNING_LEASE_HEARTBEAT_SECONDS = TICK_SECONDS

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
        heartbeat = asyncio.create_task(self._heartbeat_loop())
        try:
            while not self._stop.is_set():
                try:
                    await self.tick()
                except Exception as exc:
                    # Database trouble must not kill the worker; the next tick tries again.
                    logger.error("job.tick_failed", extra={"error_type": type(exc).__name__})
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._stop.wait(), timeout=self._tick_seconds)
        finally:
            heartbeat.cancel()
            await asyncio.gather(heartbeat, return_exceptions=True)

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

    async def _heartbeat_loop(self) -> None:
        """Keep the process heartbeat current even while a job is taking a long time."""
        while not self._stop.is_set():
            self._touch_heartbeat()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._stop.wait(), timeout=self._tick_seconds)

    def _touch_heartbeat(self) -> None:
        if self._heartbeat_path is None:
            return
        try:
            self._heartbeat_path.touch()
        except OSError as exc:
            logger.error("job.heartbeat_failed", extra={"error_type": type(exc).__name__})

    async def _run_job(self, job: Job, today: date) -> bool:
        """Run ``job`` unless another worker has it or it is no longer due; True if it ran."""
        if job.commits_in_batches:
            return await self._run_batched(job, today)
        return await self._run_in_transaction(job, today)

    async def _run_in_transaction(self, job: Job, today: date) -> bool:
        return await self._run_with_advisory_lock(job, today, commits_in_batches=False)

    async def _run_batched(self, job: Job, today: date) -> bool:
        return await self._run_with_advisory_lock(job, today, commits_in_batches=True)

    async def _run_with_advisory_lock(
        self, job: Job, today: date, *, commits_in_batches: bool
    ) -> bool:
        key = advisory_lock_key(job.name)
        async with self._engine.connect() as lock_conn:
            if not await lock_conn.scalar(select(func.pg_try_advisory_lock(key))):
                return False
            try:
                lock_pid = await lock_conn.scalar(select(func.pg_backend_pid()))
                if lock_pid is None:
                    raise RuntimeError("Could not identify the scheduler lock connection.")
                await lock_conn.commit()
                if commits_in_batches:
                    return await self._run_batched_locked(job, today, int(lock_pid), key)
                return await self._run_transaction_locked(job, today, int(lock_pid), key)
            finally:
                try:
                    unlocked = await lock_conn.scalar(select(func.pg_advisory_unlock(key)))
                    await lock_conn.commit()
                    if not unlocked:
                        logger.warning("job.lock_release_failed", extra={"job": job.name})
                except Exception as exc:
                    # A dead PostgreSQL connection has already released its session lock.
                    logger.error(
                        "job.lock_release_failed",
                        extra={"job": job.name, "error_type": type(exc).__name__},
                    )

    async def _run_transaction_locked(self, job: Job, today: date, lock_pid: int, key: int) -> bool:
        started_at = now_utc()
        began = time_module.monotonic()
        running_committed = False
        try:
            async with self._session_factory() as session:
                async with session.begin():
                    if not await _is_due(session, job, today):
                        return False
                    if await _fail_exhausted_run(session, job, today):
                        return False
                    attempts = await _mark_running(session, job, today, started_at)
                running_committed = True
                _log_started(job, today, attempts)
                async with session.begin():
                    stats = await self._run_with_lease(session, job, today, lock_pid, key)
                    await _mark_succeeded(session, job, today, stats)
        except Exception as exc:
            await self._record_failure(
                job,
                today,
                exc,
                started_at,
                increment=not running_committed,
                began=began,
            )
            return True
        _log_finished(job, today, stats, began)
        return True

    async def _run_batched_locked(self, job: Job, today: date, lock_pid: int, key: int) -> bool:
        started_at = now_utc()
        began = time_module.monotonic()
        try:
            async with self._session_factory() as session:
                async with session.begin():
                    if not await _is_due(session, job, today):
                        return False
                    if await _fail_exhausted_run(session, job, today):
                        return False
                    attempts = await _mark_running(session, job, today, started_at)
                _log_started(job, today, attempts)
                stats = await self._run_with_lease(session, job, today, lock_pid, key)
                await session.rollback()  # drop anything the job left uncommitted
                async with session.begin():
                    await _mark_succeeded(session, job, today, stats)
        except Exception as exc:
            await self._record_failure(job, today, exc, started_at, increment=False, began=began)
            return True
        _log_finished(job, today, stats, began)
        return True

    async def _run_with_lease(
        self, session: AsyncSession, job: Job, today: date, lock_pid: int, key: int
    ) -> dict[str, Any]:
        """Stop a batched callback if its advisory-lock connection disappears."""
        stop_heartbeat = asyncio.Event()

        async def invoke() -> dict[str, Any]:
            return await job.func(session, today)

        job_task: asyncio.Task[dict[str, Any]] = asyncio.create_task(invoke())
        heartbeat_task: asyncio.Task[None] = asyncio.create_task(
            self._renew_running_lease(job, today, lock_pid, key, stop_heartbeat)
        )
        try:
            done, _ = await asyncio.wait(
                {job_task, heartbeat_task}, return_when=asyncio.FIRST_COMPLETED
            )
            if heartbeat_task in done:
                await heartbeat_task  # re-raise any lock/lease failure
                raise RuntimeError("The scheduler lease heartbeat stopped unexpectedly.")
            return await job_task
        finally:
            stop_heartbeat.set()
            if not heartbeat_task.done():
                heartbeat_task.cancel()
            if not job_task.done():
                job_task.cancel()
            await asyncio.gather(job_task, heartbeat_task, return_exceptions=True)

    async def _renew_running_lease(
        self, job: Job, today: date, lock_pid: int, key: int, stop: asyncio.Event
    ) -> None:
        """Refresh the RUNNING timestamp and confirm the advisory lock at each heartbeat."""
        unsigned_key = key & ((1 << 64) - 1)
        params = {
            "pid": lock_pid,
            "classid": unsigned_key >> 32,
            "objid": unsigned_key & 0xFFFFFFFF,
            "job_name": job.name,
            "run_date": today,
        }
        lock_is_held = text(
            """SELECT EXISTS (
                   SELECT 1 FROM pg_locks
                   WHERE locktype = 'advisory' AND granted AND pid = :pid
                     AND database = (SELECT oid FROM pg_database
                                     WHERE datname = current_database())
                     AND classid = :classid AND objid = :objid AND objsubid = 1
               )"""
        )
        while True:
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(stop.wait(), timeout=RUNNING_LEASE_HEARTBEAT_SECONDS)
            if stop.is_set():
                return
            async with self._session_factory() as session, session.begin():
                if not await session.scalar(lock_is_held, params):
                    raise RuntimeError("The scheduler lost its PostgreSQL advisory lock.")
                result = await session.execute(
                    update(JobRun)
                    .where(
                        JobRun.job_name == job.name,
                        JobRun.run_date == today,
                        JobRun.status == JobRunStatus.RUNNING,
                    )
                    .values(started_at=now_utc())
                    .execution_options(synchronize_session=False)
                )
                if result.rowcount != 1:  # type: ignore[attr-defined]
                    raise RuntimeError("The scheduler RUNNING lease could not be renewed.")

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
    """True when today's job is new or eligible for a retry.

    A ``FAILED`` row is retried after ``RETRY_DELAY`` if attempts remain. A ``RUNNING`` row is
    treated as abandoned only after its heartbeat has been stale for the same delay.
    """
    row = await session.scalar(
        select(JobRun)
        .where(JobRun.job_name == job.name, JobRun.run_date == today)
        .execution_options(populate_existing=True)
    )
    if row is None:
        return True
    if row.status is JobRunStatus.SUCCEEDED:
        return False
    if row.status is JobRunStatus.RUNNING:
        return now_utc() >= row.started_at + RETRY_DELAY
    finished_at = row.finished_at or row.started_at
    return row.attempts < MAX_ATTEMPTS and now_utc() >= finished_at + RETRY_DELAY


async def _fail_exhausted_run(session: AsyncSession, job: Job, today: date) -> bool:
    """Mark a stale RUNNING row FAILED when its persisted attempts are exhausted."""
    row = await session.scalar(
        select(JobRun)
        .where(JobRun.job_name == job.name, JobRun.run_date == today)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if row is None or row.status is not JobRunStatus.RUNNING or row.attempts < MAX_ATTEMPTS:
        return False
    row.status = JobRunStatus.FAILED
    row.finished_at = now_utc()
    row.last_error = f"Abandoned after {row.attempts} attempts"
    await session.flush()
    logger.error(
        "job.abandoned",
        extra={"job": job.name, "run_date": today.isoformat(), "attempts": row.attempts},
    )
    return True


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
