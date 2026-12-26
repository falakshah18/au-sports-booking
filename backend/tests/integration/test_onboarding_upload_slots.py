"""POST /api/v1/me/onboarding takes one of a few upload slots before it reads the photos
(25 Dec 2026).

An upload in progress holds its body (Starlette spools a file part over 1 MB to /tmp, which is
memory on Cloud Run) while it waits for the one decode slot. Once the route stopped holding a
pooled connection while the body arrives (d8d3cb3e), the pool no longer capped them by accident:
Cloud Run sends an instance up to 80 requests at once, and 80 uploads of 9.3 MB killed a 1 GiB
instance (measured on the production image). Now at most ``MAX_UPLOADS_IN_PROGRESS`` are in
progress per process. The next one is told at once to try again (``503 SERVICE_UNAVAILABLE``,
the decode wait's message) before a byte of its photos is read, and every way an upload ends
frees its slot.
"""

import asyncio
import errno
import logging
import time
import uuid
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import AsyncExitStack, asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncEngine
from starlette import formparsers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.api.v1 import me
from app.core.config import AppConfig
from app.core.time import now_utc
from app.middleware import body_size
from app.models.enums import VerificationStatus
from app.services import id_card_images
from tests import imaging
from tests.conftest import CommittedDb, make_test_config
from tests.factories import make_settings, make_student
from tests.integration.test_onboarding_transaction import (
    BOUNDARY,
    checked_out,
    multipart_body,
    pooled_app,
    signed_in,
    stored_files,
)

pytestmark = [pytest.mark.db, pytest.mark.slow]

PATH = "/api/v1/me/onboarding"
MULTIPART = f"multipart/form-data; boundary={BOUNDARY}"
SLOTS = me.MAX_UPLOADS_IN_PROGRESS
# The refused upload runs only its dependencies (session, settings): milliseconds, against the
# 15 s it could otherwise wait for the decode slot after receiving its photos.
AT_ONCE_SECONDS = 2.0


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


def photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
    }


async def new_students(committed_db: CommittedDb, count: int) -> list[uuid.UUID]:
    """Committed ``PENDING`` students without photos who accepted the current terms just now."""
    async with committed_db.session() as session:
        await make_settings(session)
        students = [
            await make_student(
                session,
                status=VerificationStatus.PENDING,
                with_id_card=False,
                terms_accepted_at=now_utc(),
            )
            for _ in range(count)
        ]
        await session.commit()
        return [student.id for student in students]


def assert_told_to_try_again(resp: httpx.Response) -> None:
    assert resp.status_code == 503, resp.text
    body = resp.json()
    assert body["error_code"] == "SERVICE_UNAVAILABLE"
    assert body["message"] == id_card_images.DECODE_BUSY_MESSAGE
    assert body["request_id"] == resp.headers["X-Request-ID"]
    assert "details" not in body  # not about either photo


async def slow_upload(
    client: httpx.AsyncClient, reading: asyncio.Event, release: asyncio.Event
) -> httpx.Response:
    """An upload whose phone sends half the body, then nothing until ``release``. ``reading`` is
    set once the route has taken the first half and asks for more: it is in progress."""
    body = multipart_body()
    half = len(body) // 2

    async def slowly() -> AsyncIterator[bytes]:
        yield body[:half]
        reading.set()
        await release.wait()
        yield body[half:]

    return await client.post(PATH, content=slowly(), headers={"Content-Type": MULTIPART})


@asynccontextmanager
async def uploads_in_progress(
    app: FastAPI, config: AppConfig, students: list[uuid.UUID]
) -> AsyncIterator[list[asyncio.Task[httpx.Response]]]:
    """One slow upload per student, all in progress (each reading its body) on entry. On exit
    their phones send the rest; the tasks then hold each upload's answer."""
    release = asyncio.Event()
    reading = [asyncio.Event() for _ in students]
    async with AsyncExitStack() as clients:
        tasks = [
            asyncio.create_task(
                slow_upload(
                    await clients.enter_async_context(signed_in(app, config, student)),
                    started,
                    release,
                )
            )
            for student, started in zip(students, reading, strict=True)
        ]
        try:
            await asyncio.wait_for(asyncio.gather(*(e.wait() for e in reading)), timeout=30)
            yield tasks
        finally:
            release.set()
            await asyncio.wait(tasks, timeout=60)


async def counted_upload(client: httpx.AsyncClient) -> tuple[httpx.Response, int, float]:
    """An upload, how many pieces of its body the api read, and how long the answer took."""
    body = multipart_body()
    pieces_read = 0

    async def in_pieces() -> AsyncIterator[bytes]:
        nonlocal pieces_read
        for start in range(0, len(body), 16_384):
            pieces_read += 1
            yield body[start : start + 16_384]

    started = time.monotonic()
    resp = await client.post(PATH, content=in_pieces(), headers={"Content-Type": MULTIPART})
    return resp, pieces_read, time.monotonic() - started


async def test_with_every_slot_taken_the_next_upload_is_told_at_once_to_try_again(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig, storage: Path
) -> None:
    """Eight phones are still sending their photos. The ninth student is answered before any
    of their photos is read, nothing of theirs is stored, and other requests still work."""
    *senders, late, other = await new_students(committed_db, SLOTS + 2)
    async with pooled_app(test_config, migrated_engine) as (app, engine):
        async with uploads_in_progress(app, test_config, senders) as in_progress:
            assert checked_out(engine) == 0  # waiting uploads hold no connection

            async with signed_in(app, test_config, late) as late_client:
                refused, pieces_read, took = await counted_upload(late_client)
            async with signed_in(app, test_config, other) as other_client:
                own_page = await other_client.get("/api/v1/me")

            assert not any(task.done() for task in in_progress)

        assert_told_to_try_again(refused)
        assert pieces_read == 0  # a byte of the refused photos was never received
        assert took < AT_ONCE_SECONDS
        assert own_page.status_code == 200, own_page.text
        assert [task.result().status_code for task in in_progress] == [200] * SLOTS
        assert len(stored_files(storage)) == 2 * SLOTS  # the refused student's are not there
        assert me._UPLOAD_SLOTS.value == SLOTS

        async with signed_in(app, test_config, late) as late_client:
            again = await late_client.post(PATH, data={"consent": "true"}, files=photos())
        assert again.status_code == 200, again.text  # "try again in a minute" works


# --- Every way an upload ends frees its slot ------------------------------------------------------

Sender = Callable[[FastAPI, AppConfig, uuid.UUID], Awaitable[httpx.Response]]


@dataclass(frozen=True)
class Ending:
    send: Sender
    status: int


async def stored(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    async with signed_in(app, config, student) as client:
        return await client.post(PATH, data={"consent": "true"}, files=photos())


async def photo_missing(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    files = photos()
    del files["back_image"]
    async with signed_in(app, config, student) as client:
        return await client.post(PATH, data={"consent": "true"}, files=files)


async def not_a_photo(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    files = {**photos(), "front_image": ("front.jpg", b"not a photo at all", "image/jpeg")}
    async with signed_in(app, config, student) as client:
        return await client.post(PATH, data={"consent": "true"}, files=files)


async def too_many_fields(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    """``request.form`` raises ``MultiPartException`` part way through the body."""
    fields = {"consent": ["true"] * (me.MAX_FORM_FIELDS + 1)}
    async with signed_in(app, config, student) as client:
        return await client.post(PATH, data=fields, files=photos())


async def body_over_the_cap(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    """A chunked body past the cap: the body-size middleware raises inside ``request.form``."""
    body = multipart_body()

    async def in_pieces() -> AsyncIterator[bytes]:
        for start in range(0, len(body), 4096):
            yield body[start : start + 4096]

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(body_size, "ONBOARDING_MAX_BODY_BYTES", len(body) // 2)
        async with signed_in(app, config, student) as client:
            return await client.post(PATH, content=in_pieces(), headers={"Content-Type": MULTIPART})


async def spool_full(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    """The spool disk is full: ``request.form`` raises ``OSError`` as it spools a photo."""

    def no_space(*args: Any, **kwargs: Any) -> Any:
        raise OSError(errno.ENOSPC, "No space left on device")

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(formparsers, "SpooledTemporaryFile", no_space)
        async with signed_in(app, config, student) as client:
            return await client.post(PATH, data={"consent": "true"}, files=photos())


async def decode_slot_busy(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    borrower = object()
    await id_card_images._LIMITER.acquire_on_behalf_of(borrower)
    try:
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(id_card_images, "DECODE_WAIT_SECONDS", 0.05)
            async with signed_in(app, config, student) as client:
                return await client.post(PATH, data={"consent": "true"}, files=photos())
    finally:
        id_card_images._LIMITER.release_on_behalf_of(borrower)


def gone_after_first_piece(app: ASGIApp) -> ASGIApp:
    """The server's view of a phone that drops off after sending the first piece of the body."""

    async def server(scope: Scope, receive: Receive, send: Send) -> None:
        pieces = 0

        async def receive_until_gone() -> Message:
            nonlocal pieces
            if pieces:
                return {"type": "http.disconnect"}
            pieces += 1
            return await receive()

        await app(scope, receive_until_gone, send)

    return server


async def phone_gone(app: FastAPI, config: AppConfig, student: uuid.UUID) -> httpx.Response:
    body = multipart_body()

    async def in_pieces() -> AsyncIterator[bytes]:
        for start in range(0, len(body), 4096):
            yield body[start : start + 4096]

    async with signed_in(gone_after_first_piece(app), config, student) as client:
        return await client.post(PATH, content=in_pieces(), headers={"Content-Type": MULTIPART})


ENDINGS = {
    "stored": Ending(stored, 200),
    "photo-missing": Ending(photo_missing, 400),
    "not-a-photo": Ending(not_a_photo, 400),
    "form-error": Ending(too_many_fields, 400),
    "body-over-cap": Ending(body_over_the_cap, 413),
    "spool-error": Ending(spool_full, 500),
    "decode-busy": Ending(decode_slot_busy, 503),
    "phone-gone": Ending(phone_gone, 400),
}


@pytest.mark.parametrize("ending", ENDINGS.values(), ids=ENDINGS.keys())
async def test_every_way_an_upload_ends_frees_its_slot(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    test_config: AppConfig,
    ending: Ending,
) -> None:
    """The same ending once per slot: one slot kept by each would leave none for the last."""
    *students, last = await new_students(committed_db, SLOTS + 1)
    async with pooled_app(test_config, migrated_engine) as (app, _):
        for student in students:
            resp = await ending.send(app, test_config, student)
            assert resp.status_code == ending.status, resp.text
            assert me._UPLOAD_SLOTS.value == SLOTS

        resp = await stored(app, test_config, last)

    assert resp.status_code == 200, resp.text


async def test_a_phone_that_drops_off_mid_upload_is_not_logged_as_a_server_error(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    test_config: AppConfig,
    caplog: pytest.LogCaptureFixture,
) -> None:
    """It is an everyday event on a phone, not a bug: no traceback, no 500 in the access log."""
    [student] = await new_students(committed_db, 1)
    caplog.set_level(logging.INFO)
    async with pooled_app(test_config, migrated_engine) as (app, _):
        resp = await phone_gone(app, test_config, student)

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    assert [r.getMessage() for r in caplog.records if r.levelno >= logging.ERROR] == []


# --- A burst ----------------------------------------------------------------------------------

BURST = 100


async def test_a_burst_of_uploads_lets_the_slots_in_and_turns_the_rest_away_unread(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig, storage: Path
) -> None:
    """A hundred phones start sending at once, on production's pool (5 + 10). Eight are let in;
    the other 92 are answered without a byte of their photos read, so they buffer nothing (the
    memory that killed the instance), and the eight are stored once their photos arrive."""
    *senders, other = await new_students(committed_db, BURST + 1)
    release = asyncio.Event()
    pieces_read = [0] * BURST
    reading = 0  # phones whose upload asked for the rest of its body: in progress
    answered = 0
    slots_full = asyncio.Event()
    rest_answered = asyncio.Event()

    async def phone(index: int, client: httpx.AsyncClient) -> httpx.Response:
        body = multipart_body()
        half = len(body) // 2

        async def slowly() -> AsyncIterator[bytes]:
            nonlocal reading
            pieces_read[index] += 1
            yield body[:half]
            reading += 1
            if reading == SLOTS:
                slots_full.set()
            await release.wait()
            pieces_read[index] += 1
            yield body[half:]

        return await client.post(PATH, content=slowly(), headers={"Content-Type": MULTIPART})

    def one_answered(_: object) -> None:
        nonlocal answered
        answered += 1
        if answered == BURST - SLOTS:
            rest_answered.set()

    production_pool = pooled_app(
        test_config, migrated_engine, pool_size=5, max_overflow=10, pool_timeout=30
    )
    async with production_pool as (app, engine), AsyncExitStack() as clients:
        tasks = [
            asyncio.create_task(
                phone(i, await clients.enter_async_context(signed_in(app, test_config, s)))
            )
            for i, s in enumerate(senders)
        ]
        for task in tasks:
            task.add_done_callback(one_answered)
        try:
            async with asyncio.timeout(60):
                await slots_full.wait()
                await rest_answered.wait()
            await asyncio.sleep(0.2)  # nothing else gets in late
            in_progress = [i for i, t in enumerate(tasks) if not t.done()]
            assert len(in_progress) == SLOTS
            assert reading == SLOTS
            assert checked_out(engine) == 0
            async with signed_in(app, test_config, other) as other_client:
                own_page = await other_client.get("/api/v1/me")
        finally:
            release.set()
            await asyncio.wait(tasks, timeout=60)

    assert own_page.status_code == 200, own_page.text
    for i, task in enumerate(tasks):
        if i in in_progress:
            assert task.result().status_code == 200, task.result().text
            assert pieces_read[i] == 2
        else:
            assert_told_to_try_again(task.result())
            assert pieces_read[i] == 0
    assert len(stored_files(storage)) == 2 * SLOTS
    assert me._UPLOAD_SLOTS.value == SLOTS


async def test_503_when_every_slot_is_taken_does_not_burn_onboarding_rate_limit(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, storage: Path
) -> None:
    """With RATE_LIMIT_ENABLED=True, a server-busy 503 refunds the student's hit so they keep
    their full 10 uploads/hour budget, while a subsequent 400 bad upload stays counted."""
    from sqlalchemy import select
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.models.rate_limit_counter import RateLimitCounter

    rate_config = make_test_config(ID_CARD_STORAGE_DIR=storage, RATE_LIMIT_ENABLED=True)
    *senders, late = await new_students(committed_db, SLOTS + 1)

    async def count_for(student_id: uuid.UUID) -> int:
        async with AsyncSession(migrated_engine) as session:
            return (
                await session.scalar(
                    select(RateLimitCounter.count).where(
                        RateLimitCounter.key == f"onboarding_upload:{student_id}"
                    )
                )
                or 0
            )

    async with pooled_app(rate_config, migrated_engine) as (app, _engine):
        async with (
            uploads_in_progress(app, rate_config, senders),
            signed_in(app, rate_config, late) as late_client,
        ):
            refused, pieces_read, _ = await counted_upload(late_client)
        assert_told_to_try_again(refused)
        assert pieces_read == 0
        assert await count_for(late) == 0

        # A real client error (400 missing consent) must stay counted.
        async with signed_in(app, rate_config, late) as late_client:
            bad = await late_client.post(PATH, data={"consent": "false"}, files=photos())
        assert bad.status_code == 400, bad.text
        assert await count_for(late) == 1

        # A decode-slot 503 must also refund the hit, leaving the count at 1.
        async def busy_decode(*_args: object, **_kwargs: object) -> None:
            from app.core.errors import ApiError, ErrorCode

            raise ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, id_card_images.DECODE_BUSY_MESSAGE)

        orig_process = me.submit_onboarding

        async def _busy_submit(*args: Any, **kwargs: Any) -> Any:
            await busy_decode()

        me.submit_onboarding = _busy_submit  # type: ignore[assignment]
        try:
            async with signed_in(app, rate_config, late) as late_client:
                decode_503 = await late_client.post(PATH, data={"consent": "true"}, files=photos())
        finally:
            me.submit_onboarding = orig_process
        assert_told_to_try_again(decode_503)
        assert await count_for(late) == 1
