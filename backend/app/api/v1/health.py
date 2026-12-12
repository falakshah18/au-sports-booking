"""Liveness and readiness endpoints for Docker, nginx, and uptime monitoring.

Both endpoints are public. Their bodies hold only fixed strings (no versions,
hostnames, DSNs, or exception text), and a failed readiness check logs the
exception class name only.
"""

import asyncio
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from typing import cast

from fastapi import APIRouter, Request, status
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.core.errors import ERROR_STATUS, ErrorCode, build_error_payload, current_request_id

logger = logging.getLogger(__name__)

HEALTH_CHECK_TIMEOUT_SECONDS = 2.0
NO_STORE_HEADERS = {"Cache-Control": "no-store"}
_UNAVAILABLE_MESSAGE = "The service is temporarily unavailable. Please try again shortly."

# Timed-out probes still cancelling in the background; held so they are not
# garbage-collected before their session cleanup finishes.
_abandoned_probes: set[asyncio.Task[None]] = set()

router = APIRouter()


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


@router.get("/health", include_in_schema=False)
async def health_ready(request: Request) -> JSONResponse:
    """Service and PostgreSQL readiness probe (`SELECT 1` with a 2-second deadline)."""
    try:
        await _ping_database_with_deadline(request)
    except Exception as exc:
        logger.warning("health readiness check failed: %s", type(exc).__name__)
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
