"""Liveness and readiness endpoints for Docker, nginx, and uptime monitoring.

Both endpoints are public. Their bodies hold only fixed strings (no versions,
hostnames, DSNs, or exception text), and a failed readiness check logs the
exception class name only.

The readiness check's database result is reused for ``HEALTH_CACHE_SECONDS`` and
probes that arrive while a check runs wait for that one check (H-10, 25 Dec 2026):
the endpoint is public, so a flood of requests must not each open a connection to
the database. Each answer is still built for its own request (its request id).
"""

import asyncio
import logging
import time
from collections.abc import AsyncGenerator
from contextlib import aclosing
from dataclasses import dataclass
from typing import Final, cast

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.core.errors import ERROR_STATUS, ErrorCode, build_error_payload, current_request_id

logger = logging.getLogger(__name__)

HEALTH_CHECK_TIMEOUT_SECONDS = 2.0
# How long one database check answers for. The uptime check probes about once a minute, so it
# always gets a fresh result in practice; a flood gets at most one check per this many seconds.
HEALTH_CACHE_SECONDS: Final = 5.0
NO_STORE_HEADERS = {"Cache-Control": "no-store"}
_UNAVAILABLE_MESSAGE = "The service is temporarily unavailable. Please try again shortly."
# The clock the cache reads (a test moves it; patching time.monotonic itself would move asyncio's).
_clock = time.monotonic

# Timed-out probes still cancelling in the background; held so they are not
# garbage-collected before their session cleanup finishes.
_abandoned_probes: set[asyncio.Task[None]] = set()

router = APIRouter()


@dataclass
class _ReadinessState:
    """The last database check of one app (``app.state.readiness``)."""

    checked_at: float | None = None
    failure: str | None = None  # the exception class name, or None when the check passed
    running: asyncio.Task[str | None] | None = None


async def _ping_database(request: Request) -> None:
    """Open a session through `get_session` (honouring dependency overrides) and run `SELECT 1`.

    The session dependency is resolved here rather than with `Depends` so that a failure
    while opening the session is timed and turned into a 503 like any other DB failure,
    instead of escaping as a 500 before the endpoint runs.
    """
    override = request.app.dependency_overrides.get(get_session)
    raw_gen = override() if override is not None else get_session(request)
    session_gen = cast(AsyncGenerator[AsyncSession], raw_gen)
    async with aclosing(session_gen):
        session = await anext(session_gen)
        await session.execute(text("SELECT 1"))


def _forget_probe(task: asyncio.Task[None]) -> None:
    _abandoned_probes.discard(task)
    if not task.cancelled():
        task.exception()  # mark as retrieved; it was already reported as a timeout


async def _ping_database_with_deadline(request: Request) -> None:
    """Run the ping, raising `TimeoutError` once the deadline passes.

    `asyncio.wait_for` would also wait for the cancelled ping to finish its cleanup
    (rollback and connection release), which can hang on an unreachable database and
    push the response well past the deadline. Here the cancelled ping finishes in the
    background instead, so the endpoint always answers within the deadline.
    """
    probe = asyncio.create_task(_ping_database(request))
    try:
        done, _ = await asyncio.wait({probe}, timeout=HEALTH_CHECK_TIMEOUT_SECONDS)
    finally:
        if not probe.done():
            probe.cancel()
            _abandoned_probes.add(probe)
            probe.add_done_callback(_forget_probe)
    if probe not in done:
        raise TimeoutError
    probe.result()


@router.get("/health/live", include_in_schema=False)
async def health_live() -> JSONResponse:
    """Process liveness probe; never touches the database."""
    logger.debug("health liveness check ok")
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"status": "ok"},
        headers=NO_STORE_HEADERS,
    )


def _readiness_state(request: Request) -> _ReadinessState:
    state = getattr(request.app.state, "readiness", None)
    if not isinstance(state, _ReadinessState):
        state = _ReadinessState()
        request.app.state.readiness = state
    return state


async def _run_check(request: Request, state: _ReadinessState) -> str | None:
    """One database check; records and returns its failure (class name) or None."""
    failure: str | None = None
    try:
        await _ping_database_with_deadline(request)
    except Exception as exc:
        failure = type(exc).__name__
        logger.warning("health readiness check failed: %s", failure)
    finally:
        state.running = None
    state.failure = failure
    state.checked_at = _clock()
    return failure


async def _database_failure(request: Request) -> str | None:
    """The database check's failure, or None: the cached result while it is fresh, else the
    check already running, else a new one. A probe whose client goes away (cancelled) never
    cancels the shared check."""
    state = _readiness_state(request)
    if state.checked_at is not None and _clock() - state.checked_at < HEALTH_CACHE_SECONDS:
        return state.failure
    if state.running is None:
        state.running = asyncio.create_task(_run_check(request, state))
    return await asyncio.shield(state.running)


@router.get("/health", include_in_schema=False)
async def health_ready(request: Request) -> JSONResponse:
    """Service and PostgreSQL readiness probe (`SELECT 1` with a 2-second deadline), its
    database result reused for ``HEALTH_CACHE_SECONDS``."""
    if await _database_failure(request) is not None:
        return JSONResponse(
            status_code=ERROR_STATUS[ErrorCode.SERVICE_UNAVAILABLE],
            content={
                "status": "unavailable",
                "checks": {"database": "error"},
                **build_error_payload(
                    ErrorCode.SERVICE_UNAVAILABLE,
                    _UNAVAILABLE_MESSAGE,
                    request_id=current_request_id(request),
                ),
            },
            headers=NO_STORE_HEADERS,
        )

    logger.debug("health readiness check ok")
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"status": "ok", "checks": {"database": "ok"}},
        headers=NO_STORE_HEADERS,
    )
