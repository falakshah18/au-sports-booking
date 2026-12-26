"""The app's database connections: a busy pool answers ``503``, and JIT is off.

A booking burst on a slow database used up every pooled connection; a request that waited the
pool's 30 s for one then got a ``500``. It gets the documented ``503 SERVICE_UNAVAILABLE`` with
``Retry-After`` instead (error-handling.md).
"""

import logging
import uuid

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

from app.db.session import create_engine, create_session_factory
from app.models.user import User
from tests.conftest import ClientAs, require_test_database

pytestmark = pytest.mark.db


async def test_app_connections_run_with_jit_off() -> None:
    """JIT compile time dominated the heavy reports (the 25 Dec 2026 performance audit)."""
    engine = create_engine(require_test_database())
    try:
        async with engine.connect() as conn:
            assert (await conn.execute(text("SHOW jit"))).scalar_one() == "off"
    finally:
        await engine.dispose()


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/api/v1/me", None),
        (
            "POST",
            "/api/v1/bookings",
            {
                "venue_id": 1,
                "start_time": "2026-12-11T18:00:00+05:30",
                "end_time": "2026-12-11T19:00:00+05:30",
            },
        ),
    ],
)
async def test_no_free_pooled_connection_is_503_with_retry_after_not_500(
    test_app: FastAPI,
    client_as: ClientAs,
    caplog: pytest.LogCaptureFixture,
    method: str,
    path: str,
    body: dict[str, object] | None,
) -> None:
    engine = create_async_engine(
        require_test_database(),
        pool_size=1,
        max_overflow=0,
        pool_timeout=0.2,
        hide_parameters=True,
    )
    test_app.dependency_overrides.clear()  # the app's own get_session, on the one-slot pool
    test_app.state.session_factory = create_session_factory(engine)
    user = User(id=uuid.uuid4())
    client = client_as(user)
    try:
        with caplog.at_level(logging.INFO):
            async with engine.connect():  # someone else holds the only connection
                response: httpx.Response = await client.request(method, path, json=body)
        # Freed again, the same request reaches the database (this user has no row).
        after = await client.request(method, path, json=body)
    finally:
        await engine.dispose()

    assert response.status_code == 503, response.text
    assert response.headers["Retry-After"] == "5"
    assert response.headers["Cache-Control"] == "no-store"
    assert response.json() == {
        "error_code": "SERVICE_UNAVAILABLE",
        "message": "The service is temporarily unavailable. Please try again.",
        "request_id": response.headers["X-Request-ID"],
    }
    assert after.status_code == 401, after.text

    assert not [record for record in caplog.records if record.levelno >= logging.ERROR]
    warned = [r for r in caplog.records if r.name == "app.db.errors"]
    assert [r.levelno for r in warned] == [logging.WARNING]
    assert warned[0].exc_info is None  # no traceback, so no SQL or bound values
    assert str(user.id) not in warned[0].getMessage()
    assert "SELECT" not in caplog.text
