"""The scheduler's pure parts (#78): job validation, lock keys, the healthcheck and the schedule."""

import asyncio
import logging
import os
import time
from datetime import date
from datetime import time as clock_time
from pathlib import Path
from typing import cast

import pytest
from sqlalchemy.ext.asyncio import AsyncEngine

from app.worker.healthcheck import MAX_AGE_SECONDS, is_healthy
from app.worker.jobs import PURGE_OLD_OUTBOX_ROWS, build_jobs
from app.worker.scheduler import Job, Scheduler, advisory_lock_key, format_last_error


async def _noop(_session: object, _today: date) -> dict[str, int]:
    return {}


def test_advisory_lock_key_is_stable_distinct_and_fits_a_bigint() -> None:
    assert advisory_lock_key("expire_verifications") == advisory_lock_key("expire_verifications")
    assert advisory_lock_key("a") != advisory_lock_key("b")
    assert -(2**63) <= advisory_lock_key("anything") < 2**63


def test_job_rejects_bad_names_and_timezone_aware_times() -> None:
    with pytest.raises(ValueError, match="name"):
        Job("", clock_time(0, 5), _noop)
    with pytest.raises(ValueError, match="name"):
        Job("x" * 65, clock_time(0, 5), _noop)
    from datetime import UTC

    with pytest.raises(ValueError, match="timezone"):
        Job("ok", clock_time(0, 5, tzinfo=UTC), _noop)


def test_last_error_omits_exception_messages_that_may_contain_secrets() -> None:
    message = "student@example.edu token=not-for-logs"
    assert format_last_error(RuntimeError(message)) == "RuntimeError"
    assert message not in format_last_error(RuntimeError(message))
    assert len(format_last_error(type("E" * 1100, (Exception,), {})())) == 1000


def test_unexpected_tick_failure_log_omits_exception_message(
    caplog: pytest.LogCaptureFixture,
) -> None:
    stop = asyncio.Event()
    scheduler = Scheduler(cast(AsyncEngine, object()), [], stop_event=stop, tick_seconds=0.01)
    sensitive_value = "student@example.edu token=not-for-logs"

    async def fail_tick() -> list[str]:
        stop.set()
        raise RuntimeError(sensitive_value)

    scheduler.tick = fail_tick  # type: ignore[method-assign]
    with caplog.at_level(logging.ERROR, logger="app.worker.scheduler"):
        asyncio.run(scheduler.run())

    assert sensitive_value not in caplog.text
    [record] = caplog.records
    assert record.__dict__["error_type"] == "RuntimeError"
    assert record.exc_info is None


def test_heartbeat_failure_log_omits_exception_message(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    heartbeat = tmp_path / "worker-heartbeat"
    scheduler = Scheduler(cast(AsyncEngine, object()), [], heartbeat_path=heartbeat)
    sensitive_value = "student@example.edu token=not-for-logs"

    def fail_touch(_self: Path) -> None:
        raise OSError(sensitive_value)

    monkeypatch.setattr(Path, "touch", fail_touch)
    with caplog.at_level(logging.ERROR, logger="app.worker.scheduler"):
        scheduler._touch_heartbeat()

    assert sensitive_value not in caplog.text
    [record] = caplog.records
    assert record.__dict__["error_type"] == "OSError"
    assert record.exc_info is None


def test_schedule_has_unique_names_and_the_outbox_purge_at_three_ist() -> None:
    jobs = build_jobs()
    names = [job.name for job in jobs]
    assert len(names) == len(set(names))
    purge = next(job for job in jobs if job.name == PURGE_OLD_OUTBOX_ROWS)
    assert purge.run_at == clock_time(3, 0)


def test_healthcheck_fails_when_the_heartbeat_is_missing_or_stale(tmp_path: Path) -> None:
    heartbeat = tmp_path / "worker-heartbeat"
    assert not is_healthy(heartbeat)

    heartbeat.touch()
    assert is_healthy(heartbeat)

    stale = time.time() - MAX_AGE_SECONDS - 5
    os.utime(heartbeat, (stale, stale))
    assert not is_healthy(heartbeat)

    just_inside = time.time() - MAX_AGE_SECONDS + 10
    os.utime(heartbeat, (just_inside, just_inside))
    assert is_healthy(heartbeat)


def test_the_0005_jobs_run_expire_then_remind_then_sweep() -> None:
    # Expire first, so a student whose access has just ended is never reminded (#78, #79, #80).
    schedule = [(job.name, job.run_at, job.commits_in_batches) for job in build_jobs()]
    assert schedule == [
        ("expire_verifications", clock_time(0, 5), True),
        ("send_expiry_reminders", clock_time(0, 5), False),
        ("sweep_orphan_id_cards", clock_time(0, 5), False),
        (PURGE_OLD_OUTBOX_ROWS, clock_time(3, 0), False),
        # #151: after the 00:05 orphan sweep, in batches (one commit and audit row each).
        ("purge_expired_personal_data", clock_time(3, 15), True),
    ]
