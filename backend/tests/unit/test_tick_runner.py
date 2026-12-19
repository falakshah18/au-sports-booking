"""One wake-up of the worker's duties (ADR-016): run due daily jobs, then send due emails.

Cloud Scheduler calls ``POST /api/v1/internal/tick`` once a minute instead of an always-on
worker. The runner must never run two passes at once in one process, must remember an SMTP or
quota pause between wake-ups (a pause is minutes long, wake-ups are a minute apart), must stop
sending before the request deadline, and a failing job must not stop the emails.
"""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest

from app.worker.outbox import TickResult
from app.worker.tick import TickRunner

T0 = datetime(2026, 12, 19, 8, 0, tzinfo=UTC)


class Clock:
    def __init__(self) -> None:
        self.now = T0
        self.mono = 0.0

    def wall(self) -> datetime:
        return self.now

    def monotonic(self) -> float:
        return self.mono


def runner(
    results: list[TickResult],
    *,
    jobs: list[str] | Exception | None = None,
    clock: Clock | None = None,
    budget: float = 40.0,
    per_tick_seconds: float = 0.0,
) -> tuple[TickRunner, list[int], Clock]:
    clock = clock or Clock()
    calls: list[int] = []
    queue = list(results)

    async def run_jobs() -> list[str]:
        if isinstance(jobs, Exception):
            raise jobs
        return jobs or []

    async def outbox_tick() -> TickResult:
        calls.append(1)
        clock.mono += per_tick_seconds
        return queue.pop(0) if queue else TickResult(0, 5)

    return (
        TickRunner(
            run_jobs=run_jobs,
            outbox_tick=outbox_tick,
            poll_interval_seconds=5,
            budget_seconds=budget,
            now=clock.wall,
            monotonic=clock.monotonic,
        ),
        calls,
        clock,
    )


async def test_runs_the_due_jobs_then_sends_until_nothing_is_due() -> None:
    tick, calls, _ = runner([TickResult(10, 0), TickResult(3, 5)], jobs=["expire_verifications"])
    report = await tick.run()
    assert report.jobs_run == ["expire_verifications"]
    assert report.emails_processed == 13
    assert len(calls) == 2
    assert not report.busy
    assert not report.email_paused


async def test_stops_sending_at_the_deadline_and_leaves_the_rest_for_the_next_wake_up() -> None:
    tick, calls, _ = runner([TickResult(10, 0)] * 10, budget=25, per_tick_seconds=10)
    report = await tick.run()
    assert len(calls) == 3  # 10 s, 20 s, 30 s: past the 25 s budget after the third batch
    assert report.emails_processed == 30


async def test_a_pause_is_remembered_across_wake_ups_and_ends_on_time() -> None:
    # An SMTP login failure pauses sending for 15 minutes; Scheduler wakes it every minute.
    tick, calls, clock = runner([TickResult(1, 900), TickResult(2, 5)])
    first = await tick.run()
    assert first.email_paused
    assert len(calls) == 1

    clock.now = T0 + timedelta(minutes=1)
    second = await tick.run()
    assert second.email_paused
    assert len(calls) == 1, "no SMTP attempt while paused"

    clock.now = T0 + timedelta(minutes=15, seconds=1)
    third = await tick.run()
    assert not third.email_paused
    assert third.emails_processed == 2
    assert len(calls) == 2


async def test_the_daily_jobs_still_run_while_email_is_paused() -> None:
    tick, _, clock = runner([TickResult(1, 3600)], jobs=["purge_personal_data"])
    await tick.run()
    clock.now = T0 + timedelta(minutes=2)
    report = await tick.run()
    assert report.jobs_run == ["purge_personal_data"]
    assert report.email_paused


async def test_a_failing_job_pass_does_not_stop_the_emails(
    caplog: pytest.LogCaptureFixture,
) -> None:
    tick, calls, _ = runner([TickResult(2, 5)], jobs=RuntimeError("database down"))
    report = await tick.run()
    assert report.jobs_run == []
    assert report.emails_processed == 2
    assert len(calls) == 1
    assert any(r.message == "job.tick_failed" for r in caplog.records)
    # Only the class name is logged, never the message (it can quote data).
    assert all("database down" not in r.getMessage() for r in caplog.records)


async def test_a_failing_email_pass_is_logged_and_the_wake_up_still_answers(
    caplog: pytest.LogCaptureFixture,
) -> None:
    async def run_jobs() -> list[str]:
        return []

    async def outbox_tick() -> TickResult:
        raise ConnectionError("db gone")

    tick = TickRunner(run_jobs=run_jobs, outbox_tick=outbox_tick, poll_interval_seconds=5)
    report = await tick.run()
    assert report.emails_processed == 0
    assert any(r.message == "email.tick_failed" for r in caplog.records)


async def test_a_second_wake_up_while_one_is_running_is_skipped() -> None:
    release = asyncio.Event()
    started = asyncio.Event()

    async def run_jobs() -> list[str]:
        started.set()
        await release.wait()
        return ["slow_job"]

    async def outbox_tick() -> TickResult:
        return TickResult(0, 5)

    tick = TickRunner(run_jobs=run_jobs, outbox_tick=outbox_tick, poll_interval_seconds=5)
    first = asyncio.create_task(tick.run())
    await started.wait()
    second = await tick.run()
    assert second.busy
    assert second.jobs_run == []
    release.set()
    assert (await first).jobs_run == ["slow_job"]
    # Free again afterwards.
    assert not (await tick.run()).busy


async def test_throttled_by_the_send_budget_is_not_a_pause() -> None:
    # budget 0 (20 a minute reached): the outbox says "poll again" (5 s), not a long pause.
    tick, calls, clock = runner([TickResult(0, 5), TickResult(4, 5)])
    first = await tick.run()
    assert not first.email_paused
    clock.now = T0 + timedelta(minutes=1)
    second = await tick.run()
    assert second.emails_processed == 4
    assert len(calls) == 2
