"""Unit tests for /api/v1/health and /api/v1/health/live endpoints."""

import asyncio
import logging
import time
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest

from app.api.deps import get_session
from app.core.config import AppConfig
from app.main import create_app


class _HealthySession:
    async def execute(self, _statement: Any) -> int:
        return 1


class _FailingSession:
    async def execute(self, _statement: Any) -> int:
        raise OSError("connection refused to postgres://secret:pass@db.internal:5432/sports")


class _HangingSession:
    async def execute(self, _statement: Any) -> int:
        await asyncio.sleep(10)
        return 1


async def test_health_live_returns_200_without_db() -> None:
    app = create_app(AppConfig(APP_ENV="development", DATABASE_URL=None))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/health/live")
        openapi = await client.get("/api/v1/openapi.json")

    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
    assert resp.headers.get("cache-control") == "no-store"
    paths = openapi.json()["paths"]
    assert "/api/v1/health/live" not in paths
    assert "/api/v1/health" not in paths


async def test_health_ready_returns_200_when_db_ok() -> None:
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=None))

    async def _override_session() -> AsyncIterator[Any]:
        yield _HealthySession()

    app.dependency_overrides[get_session] = _override_session

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/health")

    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "checks": {"database": "ok"}}
    assert resp.headers.get("cache-control") == "no-store"


async def test_health_ready_returns_503_when_database_url_unset(
    caplog: pytest.LogCaptureFixture,
) -> None:
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=None))

    with caplog.at_level(logging.WARNING, logger="app.api.v1.health"):
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app),
                base_url="http://testserver",
            ) as client,
        ):
            ready_resp = await client.get("/api/v1/health")
            live_resp = await client.get("/api/v1/health/live")

    assert ready_resp.status_code == 503
    assert ready_resp.json() == {"status": "unavailable", "checks": {"database": "error"}}
    assert ready_resp.headers.get("cache-control") == "no-store"
    assert live_resp.status_code == 200
    assert live_resp.json() == {"status": "ok"}
    assert any("RuntimeError" in rec.getMessage() for rec in caplog.records)


async def test_health_ready_returns_503_on_oserror_without_leaking_dsn(
    caplog: pytest.LogCaptureFixture,
) -> None:
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=None))

    async def _override_session() -> AsyncIterator[Any]:
        yield _FailingSession()

    app.dependency_overrides[get_session] = _override_session

    with caplog.at_level(logging.WARNING, logger="app.api.v1.health"):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            ready_resp = await client.get("/api/v1/health")
            live_resp = await client.get("/api/v1/health/live")

    assert ready_resp.status_code == 503
    assert ready_resp.json() == {"status": "unavailable", "checks": {"database": "error"}}
    assert ready_resp.headers.get("cache-control") == "no-store"
    assert live_resp.status_code == 200
    assert live_resp.json() == {"status": "ok"}

    assert any("OSError" in rec.getMessage() for rec in caplog.records)
    assert all("secret:pass" not in rec.getMessage() for rec in caplog.records)
    assert all("db.internal" not in rec.getMessage() for rec in caplog.records)


async def test_health_ready_returns_503_when_dependency_raises_oserror_before_yield(
    caplog: pytest.LogCaptureFixture,
) -> None:
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=None))

    async def _override_session() -> AsyncIterator[Any]:
        raise OSError("connection refused to postgres://secret:pass@db.internal:5432/sports")
        yield  # pragma: no cover

    app.dependency_overrides[get_session] = _override_session

    with caplog.at_level(logging.WARNING, logger="app.api.v1.health"):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            ready_resp = await client.get("/api/v1/health")

    assert ready_resp.status_code == 503
    assert ready_resp.json() == {"status": "unavailable", "checks": {"database": "error"}}
    assert ready_resp.headers.get("cache-control") == "no-store"
    assert any("OSError" in rec.getMessage() for rec in caplog.records)
    assert all("secret:pass" not in rec.getMessage() for rec in caplog.records)
    assert all("db.internal" not in rec.getMessage() for rec in caplog.records)


async def test_health_ready_times_out_within_two_seconds(
    caplog: pytest.LogCaptureFixture,
) -> None:
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=None))

    async def _override_session() -> AsyncIterator[Any]:
        yield _HangingSession()

    app.dependency_overrides[get_session] = _override_session

    with caplog.at_level(logging.WARNING, logger="app.api.v1.health"):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            started = time.monotonic()
            ready_resp = await client.get("/api/v1/health")
            elapsed = time.monotonic() - started
            live_resp = await client.get("/api/v1/health/live")

    assert ready_resp.status_code == 503
    assert ready_resp.json() == {"status": "unavailable", "checks": {"database": "error"}}
    assert ready_resp.headers.get("cache-control") == "no-store"
    assert 1.8 <= elapsed < 4.0
    assert live_resp.status_code == 200
    assert live_resp.json() == {"status": "ok"}
    assert any("TimeoutError" in rec.getMessage() for rec in caplog.records)
