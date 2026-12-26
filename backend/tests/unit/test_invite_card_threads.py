"""A burst of invite pictures must not stall the rest of the API.

``GET /invite/card.jpg`` is public and draws one picture at a time. Waiting threads came from the
shared worker pool, which every ``def`` dependency (``get_app_config``, ``get_now``) also needs,
so one anonymous burst held every signed-in request for seconds.
"""

import asyncio
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import contextmanager

import anyio.to_thread
import httpx
import pytest
from PIL import Image

from app.api import invite
from app.db.session import get_session
from app.main import create_app
from app.services.invite_card import KeptPictures
from tests.conftest import TEST_BASE_URL, make_test_config


class _NoDatabase:
    async def commit(self) -> None:
        return None


async def _no_session() -> AsyncIterator[_NoDatabase]:
    yield _NoDatabase()


@contextmanager
def _slow_pictures(
    monkeypatch: pytest.MonkeyPatch,
) -> Iterator[tuple[asyncio.Event, threading.Event]]:
    """Both kinds of picture come from one cache whose "slow" one is stuck until ``release``. The
    link's ``venue`` names the slot; without it the link is for the generic picture."""
    release = threading.Event()
    drawing = asyncio.Event()
    loop = asyncio.get_running_loop()

    def draw(key: str) -> Image.Image:
        if key != "kept":
            loop.call_soon_threadsafe(drawing.set)
            release.wait(timeout=30)
        return Image.new("RGB", (8, 8))

    async def slot_from_link(*args: object) -> tuple[object, bool]:
        return args[4], True

    pictures: KeptPictures[str] = KeptPictures(draw, maxsize=4)
    monkeypatch.setattr(invite, "_slot_for", slot_from_link)
    monkeypatch.setattr(invite, "card_for", lambda slot, _base_url: slot)
    monkeypatch.setattr(invite, "render_invite_jpeg", pictures)
    monkeypatch.setattr(invite, "render_generic_jpeg", pictures)
    try:
        yield drawing, release
    finally:
        release.set()


def _client() -> httpx.AsyncClient:
    app = create_app(make_test_config())
    app.dependency_overrides[get_session] = _no_session
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=TEST_BASE_URL)


@pytest.mark.parametrize("link", ["/invite/card.jpg", "/invite/card.jpg?venue=slot"])
async def test_pictures_waiting_to_be_drawn_hold_one_worker_thread(
    link: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    pool = anyio.to_thread.current_default_thread_limiter()
    with _slow_pictures(monkeypatch) as (drawing, release):
        async with _client() as client:
            burst = [
                asyncio.create_task(client.get(link)) for _ in range(int(pool.total_tokens) + 10)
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
    assert len({answer.content for answer in answers}) == 1


async def test_a_kept_picture_does_not_wait_for_one_being_drawn(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    loop = asyncio.get_running_loop()
    with _slow_pictures(monkeypatch) as (drawing, release):
        async with _client() as client:
            first = await client.get("/invite/card.jpg?venue=kept")
            stuck = asyncio.create_task(client.get("/invite/card.jpg?venue=slow"))
            try:
                await asyncio.wait_for(drawing.wait(), timeout=10)
                asked = loop.time()
                again = await asyncio.wait_for(client.get("/invite/card.jpg?venue=kept"), timeout=2)
                # Timed as well: if the event loop itself were held, no timeout could fire.
                waited = loop.time() - asked
            finally:
                release.set()
                await stuck

    assert waited < 2
    assert again.status_code == 200
    assert again.content == first.content


def test_a_picture_asked_for_twice_at_once_is_drawn_once() -> None:
    drawn: list[str] = []
    drawing, release = threading.Event(), threading.Event()

    def draw(key: str) -> Image.Image:
        drawn.append(key)
        drawing.set()
        release.wait(timeout=10)
        return Image.new("RGB", (8, 8))

    pictures: KeptPictures[str] = KeptPictures(draw, maxsize=2)
    first = threading.Thread(target=pictures, args=("a",))
    second = threading.Thread(target=pictures, args=("a",))
    first.start()
    assert drawing.wait(timeout=10)
    second.start()
    second.join(timeout=0.3)  # by now it has found nothing kept and is waiting to draw
    release.set()
    first.join()
    second.join()

    assert drawn == ["a"]


def test_only_the_recently_used_pictures_are_kept() -> None:
    drawn: list[str] = []

    def draw(key: str) -> Image.Image:
        drawn.append(key)
        return Image.new("RGB", (8, 8))

    pictures: KeptPictures[str] = KeptPictures(draw, maxsize=2)
    for key in ("a", "b", "a", "c", "a", "b"):
        pictures(key)

    # "c" pushed out "b", the one used longest ago; "a" was drawn once.
    assert drawn == ["a", "b", "c", "b"]
