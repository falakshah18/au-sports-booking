"""One wake-up of the worker's duties, for a caller that wakes it (ADR-016).

In production there is no always-on worker: Cloud Scheduler calls ``POST /api/v1/internal/tick``
once a minute, and the api instance that answers runs one pass here: the daily jobs that are due
(``Scheduler.tick``), then the email outbox until nothing is due, the send budget is used up, or
the time budget for this request runs out. ``python -m app.worker`` (Compose, CI, e2e) still runs
the same two loops continuously; both use the same ``Scheduler`` and ``OutboxWorker``, so the
locking rules (advisory locks, ``FOR UPDATE SKIP LOCKED``, the send budget lock) are unchanged and
the two can even run side by side.

What a long-running loop kept in memory and a wake-up must remember instead:

- **A pause.** An SMTP login failure pauses sending for 15 minutes and a quota error for an hour.
  The loop slept that long; here the pause end is kept on the runner (one per api process), so
  the next wake-ups skip sending instead of trying the mailbox again every minute. A new
  instance forgets it and tries once, as a restarted worker did.
- **One pass at a time.** A wake-up that arrives while the previous one is still running in this
  process is skipped (``busy``); the database locks keep other processes safe.
"""

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.config import AppConfig
from app.core.time import now_utc
from app.db.session import create_session_factory
from app.services.email.sender import EmailSender
from app.worker.jobs import build_jobs
from app.worker.outbox import OutboxSettings, OutboxWorker, TickResult
from app.worker.scheduler import Scheduler

logger = logging.getLogger("app.worker")

# Cloud Run's request timeout is 300 s (deploy.sh). Emails stop being sent after this long so the
# answer always goes back in time; what is left goes out on the next wake-up a minute later.
SEND_BUDGET_SECONDS = 40.0


@dataclass(frozen=True)
class TickReport:
    """What one wake-up did (the JSON answer of ``POST /internal/tick``)."""

    jobs_run: list[str] = field(default_factory=list)
    emails_processed: int = 0
    email_paused: bool = False
    busy: bool = False


class TickRunner:
    """Runs one pass of the daily jobs and the email outbox; see the module docstring."""

    def __init__(
        self,
        *,
        run_jobs: Callable[[], Awaitable[list[str]]],
        outbox_tick: Callable[[], Awaitable[TickResult]],
        poll_interval_seconds: float,
        budget_seconds: float = SEND_BUDGET_SECONDS,
        now: Callable[[], datetime] = now_utc,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        self._run_jobs = run_jobs
        self._outbox_tick = outbox_tick
        self._poll_interval = poll_interval_seconds
        self._budget = budget_seconds
        self._now = now
        self._monotonic = monotonic
        self._lock = asyncio.Lock()
        self._paused_until: datetime | None = None

    async def run(self) -> TickReport:
        """One pass; ``busy`` (and nothing done) if a pass is already running in this process."""
        if self._lock.locked():
            return TickReport(busy=True)
        async with self._lock:
            jobs_run = await self._jobs()
            if self._is_paused():
                return TickReport(jobs_run=jobs_run, email_paused=True)
            processed, paused = await self._send()
            return TickReport(jobs_run=jobs_run, emails_processed=processed, email_paused=paused)

    async def _jobs(self) -> list[str]:
        try:
            return await self._run_jobs()
        except Exception as exc:
            # Same as the loop: database trouble must not stop the emails; the next wake-up
            # tries the jobs again. Only the class name: messages can quote data.
            logger.error("job.tick_failed", extra={"error_type": type(exc).__name__})
            return []

    def _is_paused(self) -> bool:
        if self._paused_until is None:
            return False
        if self._now() < self._paused_until:
            return True
        self._paused_until = None
        return False

    async def _send(self) -> tuple[int, bool]:
        deadline = self._monotonic() + self._budget
        processed = 0
        while True:
            try:
                result = await self._outbox_tick()
            except Exception:
                # The rows are still PENDING; the next wake-up picks them up.
                logger.exception("email.tick_failed")
                return processed, False
            processed += result.processed
            if result.sleep_seconds > self._poll_interval:
                # An SMTP login or quota pause: remember it across wake-ups.
                self._paused_until = self._now() + timedelta(seconds=result.sleep_seconds)
                return processed, True
            if result.sleep_seconds > 0 or self._monotonic() >= deadline:
                # Nothing more is due, the send budget is used up, or this request's time is up.
                return processed, False


def build_tick_runner(engine: AsyncEngine, sender: EmailSender, config: AppConfig) -> TickRunner:
    """The runner the api uses: the real jobs and outbox on the api's own engine."""
    settings = OutboxSettings.from_config(config)
    outbox = OutboxWorker(create_session_factory(engine), sender, settings)
    # No heartbeat file: nothing watches one on Cloud Run (the worker's Docker healthcheck did).
    scheduler = Scheduler(engine, build_jobs(), heartbeat_path=None)
    return TickRunner(
        run_jobs=scheduler.tick,
        outbox_tick=outbox.tick,
        poll_interval_seconds=settings.poll_interval_seconds,
    )
