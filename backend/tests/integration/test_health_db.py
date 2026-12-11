"""Integration tests for /api/v1/health against a live PostgreSQL database."""

import os
from urllib.parse import urlsplit

import httpx
import pytest
from pydantic import SecretStr

from app.core.config import AppConfig
from app.main import create_app


@pytest.mark.db
async def test_health_ready_against_postgres(test_config: AppConfig) -> None:
    database_url = os.environ.get("TEST_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if not database_url:
        pytest.skip("TEST_DATABASE_URL / DATABASE_URL is not set; needs a live PostgreSQL.")

    app = create_app(test_config.model_copy(update={"DATABASE_URL": SecretStr(database_url)}))

    # Runs the real lifespan and get_session (no dependency override).
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client,
    ):
        resp = await client.get("/api/v1/health")

    assert resp.status_code == 200
    assert resp.json() == {"status": "ok", "checks": {"database": "ok"}}
    assert resp.headers.get("cache-control") == "no-store"
    host = urlsplit(database_url).hostname
    assert host is None or host not in resp.text
