"""A burst of invite pictures must not stall the rest of the API.

``GET /invite/card.jpg`` is public and draws one picture at a time. Waiting threads came from the
shared worker pool, which every ``def`` dependency (``get_app_config``, ``get_now``) also needs,
so one anonymous burst held every signed-in request for seconds.
"""

import asyncio
import threading
from collections.abc import AsyncIterator

import anyio.to_thread
import httpx
import pytest

from app.api import invite
from app.db.session import get_session
from app.main import create_app
from tests.conftest import TEST_BASE_URL, make_test_config


class _NoDatabase:
    async def commit(self) -> None:
        return None


async def _no_session() -> AsyncIterator[_NoDatabase]:
    yield _NoDatabase()


async def test_pictures_waiting_to_be_drawn_hold_one_worker_thread(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    release = threading.Event()
    drawing = asyncio.Event()
    loop = asyncio.get_running_loop()

    def slow_picture(_host: str) -> bytes:
        loop.call_soon_threadsafe(drawing.set)
        release.wait(timeout=30)
        return b"jpeg"

    async def no_slot(*_args: object) -> tuple[None, bool]:
        return None, True

    monkeypatch.setattr(invite, "_slot_for", no_slot)
    monkeypatch.setattr(invite, "render_generic_jpeg", slow_picture)
    app = create_app(make_test_config())
    app.dependency_overrides[get_session] = _no_session
    pool = anyio.to_thread.current_default_thread_limiter()
    transport = httpx.ASGITransport(app=app)

    async with httpx.AsyncClient(transport=transport, base_url=TEST_BASE_URL) as client:
        burst = [
            asyncio.create_task(client.get("/invite/card.jpg"))
            for _ in range(int(pool.total_tokens) + 10)
        ]
        try:
            await asyncio.wait_for(drawing.wait(), timeout=10)
            await asyncio.sleep(0.5)  # let the rest of the burst reach the drawing step
            # What every signed-in request needs: a free thread for its ``def`` dependencies.
            assert await asyncio.wait_for(anyio.to_thread.run_sync(int), timeout=2) == 0
            assert pool.borrowed_tokens <= 1
        finally:
            release.set()
            answers = await asyncio.gather(*burst)

    assert {answer.status_code for answer in answers} == {200}
    assert {answer.content for answer in answers} == {b"jpeg"}
