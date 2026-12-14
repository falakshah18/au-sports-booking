"""The daily-job scheduler against real PostgreSQL with a frozen clock (#78).

Every test commits for real (``committed_db``) because the scheduler owns its transactions.
"""

import asyncio
import os
import time
from datetime import date, timedelta
from datetime import time as clock_time
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select, text

from app.models import EmailOutbox, JobRun
from app.models.enums import EmailStatus, EmailTemplate, JobRunStatus
from app.repositories.email_outbox import enqueue_email
from app.worker import jobs as jobs_module
from app.worker import scheduler as scheduler_module
from app.worker import sweep_orphan_id_cards as sweep_module
from app.worker.healthcheck import is_healthy
from app.worker.scheduler import (
    MAX_ATTEMPTS,
    RETRY_DELAY,
    Job,
    Scheduler,
    advisory_lock_key,
)
from tests.conftest import CommittedDb, FreezeTime, make_test_config, run_concurrently
from tests.fake_email import APPROVED_PAYLOAD

pytestmark = [pytest.mark.db, pytest.mark.slow]

DAY = "2026-12-14"


def at(hhmm: str, day: str = DAY) -> str:
    return f"{day}T{hhmm}:00+05:30"


class Recorder:
    """A job function that counts its calls."""

    def __init__(self, *, delay: float = 0, fail: bool = False) -> None:
        self.calls: list[date] = []
        self.delay = delay
        self.fail = fail

    async def __call__(self, session: Any, today: date) -> dict[str, Any]:
        self.calls.append(today)
        await enqueue_email(
            session,
            to_email=f"x{len(self.calls)}@ahduni.edu.in",
            template=EmailTemplate.VERIFICATION_APPROVED,
            payload=APPROVED_PAYLOAD,
        )
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.fail:
            raise RuntimeError("student@example.edu token=not-for-logs")
        return {"calls": len(self.calls), "day": today}


def scheduler(db: CommittedDb, *jobs: Job, **kwargs: Any) -> Scheduler:
    return Scheduler(db.engine, jobs, heartbeat_path=None, **kwargs)


async def runs(db: CommittedDb) -> list[JobRun]:
    async with db.session() as session:
        result = await session.execute(select(JobRun).order_by(JobRun.run_date, JobRun.job_name))
        return list(result.scalars())


async def outbox_count(db: CommittedDb) -> int:
    async with db.session() as session:
        return int(await session.scalar(select(func.count()).select_from(EmailOutbox)) or 0)


async def test_runs_once_a_day_from_its_time(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder()
    sched = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    clock = frozen_time(at("00:04"))

    assert await sched.tick() == []
    clock.move_to(at("00:05"))
    assert await sched.tick() == ["daily"]
    for later in ("00:06", "10:00", "23:59"):
        clock.move_to(at(later))
        assert await sched.tick() == []
    assert len(job.calls) == 1

    clock.move_to(at("00:05", "2026-12-15"))
    assert await sched.tick() == ["daily"]
    assert len(job.calls) == 2

    rows = await runs(committed_db)
    assert [(r.run_date.isoformat(), r.status, r.attempts) for r in rows] == [
        ("2026-12-14", JobRunStatus.SUCCEEDED, 1),
        ("2026-12-15", JobRunStatus.SUCCEEDED, 1),
    ]
    assert rows[0].stats == {"calls": 1, "day": "2026-12-14"}
    assert rows[0].finished_at is not None
    assert rows[0].last_error is None


async def test_a_worker_started_late_catches_up_straight_away(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder()
    frozen_time(at("09:00"))

    assert await scheduler(committed_db, Job("daily", clock_time(0, 5), job)).tick() == ["daily"]
    assert len(job.calls) == 1


async def test_missed_days_are_not_replayed(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder()
    sched = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    frozen_time(at("09:00", "2026-12-14"))
    await sched.tick()
    frozen_time(at("09:00", "2026-12-18"))  # four days with the worker down
    await sched.tick()

    assert job.calls == [date(2026, 12, 14), date(2026, 12, 18)]


async def test_two_schedulers_in_parallel_call_the_job_once(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder(delay=0.3)
    first = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    second = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    frozen_time(at("00:05"))

    results = await run_concurrently(first.tick(), second.tick())

    assert sorted((r for r in results if isinstance(r, list)), key=len) == [[], ["daily"]]
    assert len(job.calls) == 1
    assert [r.attempts for r in await runs(committed_db)] == [1]


async def test_a_second_scheduler_that_loses_the_race_by_a_moment_does_not_rerun(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    """It checked "due" before the first one committed, then gets the lock: it re-checks."""
    job = Recorder()
    first = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    second = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    frozen_time(at("00:05"))
    await first.tick()

    assert await second._run_job(Job("daily", clock_time(0, 5), job), date(2026, 12, 14)) is False
    assert len(job.calls) == 1


async def test_a_failing_job_is_rolled_back_recorded_and_retried_three_times(
    committed_db: CommittedDb, frozen_time: FreezeTime, caplog: pytest.LogCaptureFixture
) -> None:
    job = Recorder(fail=True)
    sched = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    clock = frozen_time(at("00:05"))

    with caplog.at_level("INFO"):
        assert await sched.tick() == ["daily"]
    [row] = await runs(committed_db)
    assert (row.status, row.attempts, row.last_error) == (
        JobRunStatus.FAILED,
        1,
        "RuntimeError",
    )
    assert await outbox_count(committed_db) == 0  # the job's own work was rolled back
    assert {"job.started", "job.failed"} <= {r.getMessage() for r in caplog.records}
    assert "student@example.edu" not in caplog.text
    assert "not-for-logs" not in caplog.text

    clock.shift(timedelta(minutes=14))
    assert await sched.tick() == []  # not yet
    clock.shift(timedelta(minutes=1))
    assert await sched.tick() == ["daily"]
    clock.shift(timedelta(minutes=15))
    assert await sched.tick() == ["daily"]
    clock.shift(timedelta(hours=5))
    assert await sched.tick() == []  # three attempts used up for the day

    [row] = await runs(committed_db)
    assert (row.status, row.attempts) == (JobRunStatus.FAILED, MAX_ATTEMPTS)
    assert len(job.calls) == MAX_ATTEMPTS

    clock.move_to(at("00:05", "2026-12-15"))  # a new day starts afresh
    assert await sched.tick() == ["daily"]


async def test_a_job_that_fails_then_succeeds_ends_succeeded(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder(fail=True)
    sched = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    clock = frozen_time(at("00:05"))
    await sched.tick()
    job.fail = False
    clock.shift(timedelta(minutes=15))
    await sched.tick()

    [row] = await runs(committed_db)
    assert (row.status, row.attempts, row.last_error) == (JobRunStatus.SUCCEEDED, 2, None)
    assert await outbox_count(committed_db) == 1


async def test_jobs_due_together_run_in_registration_order_and_a_failure_does_not_stop_the_rest(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    order: list[str] = []

    def make(name: str, *, fail: bool = False) -> Job:
        async def func(_session: Any, _today: date) -> dict[str, Any]:
            order.append(name)
            if fail:
                raise RuntimeError(name)
            return {}

        return Job(name, clock_time(0, 5), func)

    sched = scheduler(
        committed_db, make("third"), make("first", fail=True), make("second"), make("later")
    )
    frozen_time(at("00:05"))
    await sched.tick()

    assert order == ["third", "first", "second", "later"]
    statuses = {r.job_name: r.status for r in await runs(committed_db)}
    assert statuses["first"] is JobRunStatus.FAILED
    assert statuses["second"] is JobRunStatus.SUCCEEDED


async def test_a_job_later_in_the_day_waits_for_its_time(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    early, late = Recorder(), Recorder()
    sched = scheduler(
        committed_db, Job("early", clock_time(0, 5), early), Job("late", clock_time(3, 0), late)
    )
    clock = frozen_time(at("01:00"))
    assert await sched.tick() == ["early"]
    clock.move_to(at("03:00"))
    assert await sched.tick() == ["late"]


async def test_a_batched_job_commits_itself_and_holds_the_lock_until_done(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    probe_results: list[bool] = []

    async def batched(session: Any, today: date) -> dict[str, Any]:
        for i in range(2):
            await enqueue_email(
                session,
                to_email=f"b{i}@ahduni.edu.in",
                template=EmailTemplate.VERIFICATION_APPROVED,
                payload=APPROVED_PAYLOAD,
            )
            await session.commit()
        # Another connection cannot take the job's lock while it works.
        async with committed_db.engine.connect() as conn:
            probe_results.append(
                bool(await conn.scalar(select(func.pg_try_advisory_lock(advisory_lock_key("big")))))
            )
        return {"batches": 2}

    job = Job("big", clock_time(0, 5), batched, commits_in_batches=True)
    first, second = scheduler(committed_db, job), scheduler(committed_db, job)
    frozen_time(at("00:05"))

    results = await run_concurrently(first.tick(), second.tick())

    assert sorted((r for r in results if isinstance(r, list)), key=len) == [[], ["big"]]
    assert probe_results == [False]
    assert await outbox_count(committed_db) == 2
    [row] = await runs(committed_db)
    assert (row.status, row.attempts, row.stats) == (JobRunStatus.SUCCEEDED, 1, {"batches": 2})
    # Released in `finally`: a new connection gets it and releases it cleanly.
    key = advisory_lock_key("big")
    async with committed_db.engine.connect() as conn:
        assert await conn.scalar(select(func.pg_try_advisory_lock(key)))
        assert await conn.scalar(select(func.pg_advisory_unlock(key)))
        await conn.commit()


async def test_a_failing_batched_job_keeps_committed_batches_and_counts_one_attempt(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    async def batched(session: Any, _today: date) -> dict[str, Any]:
        await enqueue_email(
            session,
            to_email="kept@ahduni.edu.in",
            template=EmailTemplate.VERIFICATION_APPROVED,
            payload=APPROVED_PAYLOAD,
        )
        await session.commit()
        raise RuntimeError("late")

    sched = scheduler(committed_db, Job("big", clock_time(0, 5), batched, commits_in_batches=True))
    clock = frozen_time(at("00:05"))
    await sched.tick()
    [row] = await runs(committed_db)
    assert (row.status, row.attempts, row.last_error) == (
        JobRunStatus.FAILED,
        1,
        "RuntimeError",
    )
    clock.shift(timedelta(minutes=15))
    await sched.tick()
    [row] = await runs(committed_db)
    assert row.attempts == 2
    async with committed_db.engine.connect() as conn:  # lock released after each failure
        key = advisory_lock_key("big")
        assert await conn.scalar(select(func.pg_try_advisory_lock(key)))
        assert await conn.scalar(select(func.pg_advisory_unlock(key)))
        await conn.commit()


@pytest.mark.parametrize("commits_in_batches", [False, True])
async def test_failure_recording_outage_does_not_retry_a_running_job_immediately(
    commits_in_batches: bool,
    committed_db: CommittedDb,
    frozen_time: FreezeTime,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    job = Recorder(fail=True)
    sched = scheduler(
        committed_db,
        Job("failed-write", clock_time(0, 5), job, commits_in_batches=commits_in_batches),
    )

    async def failed_write(*_args: Any, **_kwargs: Any) -> None:
        return None

    monkeypatch.setattr(sched, "_record_failure", failed_write)
    clock = frozen_time(at("00:05"))

    assert await sched.tick() == ["failed-write"]
    [row] = await runs(committed_db)
    assert (row.status, row.attempts) == (JobRunStatus.RUNNING, 1)
    assert await sched.tick() == []
    [row] = await runs(committed_db)
    assert (row.status, row.attempts) == (JobRunStatus.RUNNING, 1)

    job.fail = False
    clock.shift(RETRY_DELAY)
    assert await sched.tick() == ["failed-write"]
    [row] = await runs(committed_db)
    assert (row.status, row.attempts) == (JobRunStatus.SUCCEEDED, 2)


async def test_exhausted_stale_running_row_becomes_failed_without_a_fourth_attempt(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder()
    frozen_time(at("00:05"))
    async with committed_db.session() as session:
        session.add(
            JobRun(
                job_name="exhausted",
                run_date=date(2026, 12, 14),
                status=JobRunStatus.RUNNING,
                attempts=MAX_ATTEMPTS,
                started_at=clock_now() - RETRY_DELAY - timedelta(seconds=1),
            )
        )
        await session.commit()

    assert await scheduler(committed_db, Job("exhausted", clock_time(0, 5), job)).tick() == []
    [row] = await runs(committed_db)
    assert (row.status, row.attempts, row.last_error) == (
        JobRunStatus.FAILED,
        MAX_ATTEMPTS,
        f"Abandoned after {MAX_ATTEMPTS} attempts",
    )
    assert job.calls == []


@pytest.mark.parametrize("commits_in_batches", [False, True])
async def test_losing_lock_stops_callback_and_fresh_running_lease_blocks_retry(
    commits_in_batches: bool,
    committed_db: CommittedDb,
    frozen_time: FreezeTime,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(scheduler_module, "RUNNING_LEASE_HEARTBEAT_SECONDS", 0.05)
    calls = 0
    started = asyncio.Event()

    async def batched(_session: Any, _today: date) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        started.set()
        await asyncio.Event().wait()
        return {}

    job = Job("lost-lock", clock_time(0, 5), batched, commits_in_batches=commits_in_batches)
    first = scheduler(committed_db, job)
    second = scheduler(committed_db, job)
    frozen_time(at("00:05"))
    first_tick = asyncio.create_task(first.tick())
    await asyncio.wait_for(started.wait(), timeout=5)

    key = advisory_lock_key(job.name) & ((1 << 64) - 1)
    params = {"classid": key >> 32, "objid": key & 0xFFFFFFFF}
    async with committed_db.engine.connect() as admin:
        lock_pid = await admin.scalar(
            text("""SELECT pid FROM pg_locks
                    WHERE locktype = 'advisory' AND granted AND objsubid = 1
                      AND classid = :classid AND objid = :objid
                    LIMIT 1"""),
            params,
        )
        assert lock_pid is not None
        assert await admin.scalar(text("SELECT pg_terminate_backend(:pid)"), {"pid": lock_pid})

    assert await second.tick() == []  # RUNNING is protected by its fresh lease
    assert await asyncio.wait_for(first_tick, timeout=5) == ["lost-lock"]
    assert await second.tick() == []
    [row] = await runs(committed_db)
    assert (row.status, row.attempts) == (JobRunStatus.FAILED, 1)
    assert calls == 1


async def test_a_stale_running_row_from_a_crash_is_picked_up(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    job = Recorder()
    clock = frozen_time(at("00:05"))
    async with committed_db.session() as session:
        session.add(
            JobRun(
                job_name="daily",
                run_date=date(2026, 12, 14),
                status=JobRunStatus.RUNNING,
                attempts=1,
                started_at=clock_now(),
            )
        )
        await session.commit()
    sched = scheduler(committed_db, Job("daily", clock_time(0, 5), job))
    clock.shift(timedelta(minutes=1))

    assert await sched.tick() == []  # still inside the RUNNING lease
    clock.shift(RETRY_DELAY)
    assert await sched.tick() == ["daily"]
    [row] = await runs(committed_db)
    assert (row.status, row.attempts) == (JobRunStatus.SUCCEEDED, 2)


def clock_now() -> Any:
    from app.core.time import now_utc

    return now_utc()


async def test_job_runs_enforces_one_row_per_job_and_day(committed_db: CommittedDb) -> None:
    from sqlalchemy.exc import IntegrityError

    async with committed_db.session() as session:
        for _ in range(2):
            session.add(
                JobRun(
                    job_name="daily",
                    run_date=date(2026, 12, 14),
                    status=JobRunStatus.RUNNING,
                    attempts=1,
                    started_at=clock_now(),
                )
            )
        with pytest.raises(IntegrityError):
            await session.commit()


async def test_run_touches_the_heartbeat_during_a_long_job_and_stops_on_the_event(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    # No frozen clock: the heartbeat file's modification time is the operating system's.
    stop = asyncio.Event()
    started = asyncio.Event()
    release = asyncio.Event()
    heartbeat = tmp_path / "worker-heartbeat"

    async def long_job(_session: Any, _today: date) -> dict[str, Any]:
        started.set()
        await release.wait()
        return {}

    sched = Scheduler(
        committed_db.engine,
        [Job(f"heartbeat-{time.time_ns()}", clock_time(0, 0), long_job)],
        stop_event=stop,
        heartbeat_path=heartbeat,
        tick_seconds=0.05,
    )
    task = asyncio.create_task(sched.run())
    await asyncio.wait_for(started.wait(), timeout=5)
    await asyncio.sleep(0.3)
    assert is_healthy(heartbeat)
    stale = time.time() - 500
    os.utime(heartbeat, (stale, stale))
    assert not is_healthy(heartbeat)
    await asyncio.sleep(0.2)
    assert is_healthy(heartbeat)  # touched independently of the blocked scheduler tick
    stop.set()
    release.set()
    await asyncio.wait_for(task, timeout=5)


# --- purge_old_outbox_rows ---------------------------------------------------------------


async def _row(db: CommittedDb, name: str, status: EmailStatus, created_at: Any) -> None:
    async with db.session() as session:
        email = await enqueue_email(
            session,
            to_email=f"{name}@ahduni.edu.in",
            template=EmailTemplate.VERIFICATION_APPROVED,
            payload=APPROVED_PAYLOAD,
        )
        email.status = status
        email.created_at = created_at
        await session.commit()


async def test_purge_deletes_only_old_sent_and_failed_rows(
    committed_db: CommittedDb,
    frozen_time: FreezeTime,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(
        jobs_module, "get_config", lambda: make_test_config(EMAIL_OUTBOX_RETENTION_DAYS=30)
    )
    # At 03:00 the 00:05 ID card sweep is due too (it catches up); point it at an empty directory.
    monkeypatch.setattr(
        sweep_module, "get_config", lambda: make_test_config(ID_CARD_STORAGE_DIR=tmp_path)
    )
    frozen_time(at("03:00"))
    now = clock_now()
    old, edge, fresh = now - timedelta(days=31), now - timedelta(days=29), now - timedelta(days=1)
    await _row(committed_db, "old-sent", EmailStatus.SENT, old)
    await _row(committed_db, "old-failed", EmailStatus.FAILED, old)
    await _row(committed_db, "old-pending", EmailStatus.PENDING, old)
    await _row(committed_db, "edge-sent", EmailStatus.SENT, edge)
    await _row(committed_db, "fresh-failed", EmailStatus.FAILED, fresh)

    sched = scheduler(committed_db, *jobs_module.build_jobs())
    assert await sched.tick() == [
        "send_expiry_reminders",
        "sweep_orphan_id_cards",
        "purge_old_outbox_rows",
    ]

    async with committed_db.session() as session:
        left = set((await session.scalars(select(EmailOutbox.to_email))).all())
    assert left == {
        "old-pending@ahduni.edu.in",
        "edge-sent@ahduni.edu.in",
        "fresh-failed@ahduni.edu.in",
    }
    [row] = [r for r in await runs(committed_db) if r.job_name == "purge_old_outbox_rows"]
    assert (row.job_name, row.status, row.stats) == (
        "purge_old_outbox_rows",
        JobRunStatus.SUCCEEDED,
        {"deleted": 2},
    )


async def test_the_default_retention_is_ninety_days() -> None:
    assert make_test_config().EMAIL_OUTBOX_RETENTION_DAYS == 90
