"""Liveness and readiness healthcheck endpoints for Docker, Nginx, and monitoring."""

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

logger = logging.getLogger(__name__)

HEALTH_CHECK_TIMEOUT_SECONDS = 2.0
NO_STORE_HEADERS = {"Cache-Control": "no-store"}

router = APIRouter()


async def _ping_database(request: Request) -> None:
    """Acquire an async session (respecting dependency overrides) and run `SELECT 1`."""
    override = request.app.dependency_overrides.get(get_session)
    raw_gen = override() if override is not None else get_session(request)
    session_gen = cast(AsyncGenerator[AsyncSession], raw_gen)
    async with aclosing(session_gen):
        session = await anext(session_gen)
        await session.execute(text("SELECT 1"))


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
    """Service and PostgreSQL readiness probe (`SELECT 1` with 2-second timeout)."""
    try:
        await asyncio.wait_for(
            _ping_database(request),
            timeout=HEALTH_CHECK_TIMEOUT_SECONDS,
        )
    except Exception as exc:
        logger.warning("health readiness check failed: %s", type(exc).__name__)
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"status": "unavailable", "checks": {"database": "error"}},
            headers=NO_STORE_HEADERS,
        )

    logger.debug("health readiness check ok")
    return JSONResponse(
        status_code=status.HTTP_200_OK,
        content={"status": "ok", "checks": {"database": "ok"}},
        headers=NO_STORE_HEADERS,
    )
