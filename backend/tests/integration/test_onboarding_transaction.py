"""POST /api/v1/me/onboarding holds no database connection while its photos wait for, or use,
the one decode slot (round 2 of the ID photo review, b-3 and b-4, 25 Dec 2026).

Before the fix the request's read transaction (the session check, the terms and the privacy
notice) stayed open through both waits and both decodes. Every waiting upload held one of the
pool's 15 connections, so on a busy start of term other requests on the instance waited for one
until the pool gave up, and Postgres ends a transaction idle for 30 s
(``idle_in_transaction_session_timeout``): an upload that waited its full 15 s for the slot on both
sides failed with a 500 after both photos were processed. The read transaction now ends before
the first wait, and the row lock re-reads everything it checks (the student's state, the current
terms and privacy notice) in a new one.

The app here runs on its own pooled engine against committed rows (``committed_db``), as it does
in production, not on the test's shared connection.
"""

import asyncio
import json
import threading
import time
import uuid
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, cast

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import QueuePool
from starlette.types import ASGIApp

from app.auth.session import CSRF_COOKIE, SESSION_COOKIE, create_session_token, new_csrf_token
from app.core.config import AppConfig
from app.core.time import now_utc
from app.db.session import create_session_factory
from app.main import create_app
from app.models import User
from app.models.enums import VerificationStatus
from app.models.privacy_version import PrivacyVersion
from app.models.terms_version import TermsVersion
from app.models.user import tombstone_email
from app.services import id_card_images, onboarding
from app.services.terms import TERMS_VERSION
from tests import imaging
from tests.conftest import TEST_BASE_URL, TEST_COOKIE_DOMAIN, CommittedDb, make_test_config
from tests.factories import make_settings, make_student

pytestmark = [pytest.mark.db, pytest.mark.slow]

PATH = "/api/v1/me/onboarding"


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


def stored_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


def photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
    }


@asynccontextmanager
async def pooled_app(
    config: AppConfig,
    migrated_engine: AsyncEngine,
    *,
    idle_in_transaction_ms: int | None = None,
    pool_size: int = 1,
    max_overflow: int = 0,
    pool_timeout: float = 2,
) -> AsyncIterator[tuple[FastAPI, AsyncEngine]]:
    """The app on a real connection pool, as ``app.db.session`` builds it. By default a pool of
    one (no overflow), so a connection held by one request is felt at once by the next."""
    server_settings = {}
    if idle_in_transaction_ms is not None:
        server_settings["idle_in_transaction_session_timeout"] = str(idle_in_transaction_ms)
    engine = create_async_engine(
        migrated_engine.url,
        pool_size=pool_size,
        max_overflow=max_overflow,
        pool_timeout=pool_timeout,
        connect_args={"server_settings": server_settings},
    )
    app = create_app(config)
    app.state.config = config
    app.state.session_factory = create_session_factory(engine)
    try:
        yield app, engine
    finally:
        await engine.dispose()


def checked_out(engine: AsyncEngine) -> int:
    """Connections the engine's pool has lent out right now."""
    return cast(QueuePool, engine.pool).checkedout()


def signed_in(app: ASGIApp, config: AppConfig, user_id: uuid.UUID) -> httpx.AsyncClient:
    token, jti = create_session_token(user_id, config)
    csrf_token = new_csrf_token(jti, config)
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=TEST_BASE_URL,
        headers={"X-CSRF-Token": csrf_token, "Origin": config.CORS_ORIGINS[0]},
    )
    client.cookies.set(SESSION_COOKIE, token, domain=TEST_COOKIE_DOMAIN)
    client.cookies.set(CSRF_COOKIE, csrf_token, domain=TEST_COOKIE_DOMAIN)
    return client


async def new_student(committed_db: CommittedDb) -> uuid.UUID:
    """A committed ``PENDING`` student without photos who accepted the current terms just now."""
    async with committed_db.session() as session:
        await make_settings(session)
        student = await make_student(
            session,
            status=VerificationStatus.PENDING,
            with_id_card=False,
            terms_accepted_at=now_utc(),
        )
        await session.commit()
        return student.id


async def stored_row(committed_db: CommittedDb, user_id: uuid.UUID) -> User:
    async with committed_db.session() as session:
        user = await session.get(User, user_id)
        assert user is not None
        return user


def around_each_photo(
    monkeypatch: pytest.MonkeyPatch, before: Callable[[str], Any] | None = None
) -> list[str]:
    """Run ``before(side)`` (awaited if async) as each photo goes to the decode slot."""
    real = id_card_images.process_id_card_async  # what onboarding imported
    sides: list[str] = []

    async def watched(data: bytes, side: id_card_images.Side) -> id_card_images.ProcessedImage:
        sides.append(side)
        if before is not None:
            outcome = before(side)
            if asyncio.iscoroutine(outcome):
                await outcome
        return await real(data, side)

    monkeypatch.setattr(onboarding, "process_id_card_async", watched)
    return sides


@pytest.mark.parametrize("rate_limit", [False, True], ids=["plain", "rate-limited"])
async def test_no_connection_is_held_while_the_photos_wait_for_and_use_the_decode_slot(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
    rate_limit: bool,
) -> None:
    """With the rate limit on (as in production) its counter commits first, on the same session."""
    test_config = make_test_config(ID_CARD_STORAGE_DIR=storage, RATE_LIMIT_ENABLED=rate_limit)
    student_id = await new_student(committed_db)
    async with pooled_app(test_config, migrated_engine) as (app, engine):
        held: list[tuple[str, int]] = []
        around_each_photo(
            monkeypatch, lambda side: held.append((f"{side} wait", checked_out(engine)))
        )
        real_decode = id_card_images.process_id_card

        def decode(data: bytes, side: id_card_images.Side) -> id_card_images.ProcessedImage:
            held.append((f"{side} decode", checked_out(engine)))
            return real_decode(data, side)

        monkeypatch.setattr(id_card_images, "process_id_card", decode)
        async with signed_in(app, test_config, student_id) as client:
            resp = await client.post(PATH, data={"consent": "true"}, files=photos())

        assert resp.status_code == 200, resp.text
        assert held == [
            ("front wait", 0),
            ("front decode", 0),
            ("back wait", 0),
            ("back decode", 0),
        ]
        assert checked_out(engine) == 0
    body = resp.json()
    assert body["verification_status"] == VerificationStatus.PENDING.value
    assert body["onboarding_complete"] is True
    row = await stored_row(committed_db, student_id)
    assert row.id_card_front_path and row.id_card_back_path
    assert len(stored_files(storage)) == 2


async def test_an_upload_slower_than_postgres_idle_transaction_limit_still_succeeds(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    test_config: AppConfig,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Production ends a transaction idle for 30 s; here it is 1 s and each photo takes 1.5 s
    (a wait for the slot and a decode). The upload used to fail with a 500 after both photos
    were processed."""
    student_id = await new_student(committed_db)
    real_decode = id_card_images.process_id_card

    def slow(data: bytes, side: id_card_images.Side) -> id_card_images.ProcessedImage:
        time.sleep(1.5)
        return real_decode(data, side)

    monkeypatch.setattr(id_card_images, "process_id_card", slow)
    async with (
        pooled_app(test_config, migrated_engine, idle_in_transaction_ms=1000) as (app, _),
        signed_in(app, test_config, student_id) as client,
    ):
        resp = await client.post(PATH, data={"consent": "true"}, files=photos())

    assert resp.status_code == 200, resp.text
    assert len(stored_files(storage)) == 2
    row = await stored_row(committed_db, student_id)
    assert row.id_card_uploaded_at is not None


async def test_other_requests_get_a_connection_while_an_upload_is_decoding(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    uploader = await new_student(committed_db)
    other = await new_student(committed_db)
    decoding, release = threading.Event(), threading.Event()
    real_decode = id_card_images.process_id_card

    def held_up(data: bytes, side: id_card_images.Side) -> id_card_images.ProcessedImage:
        decoding.set()
        release.wait(10)
        return real_decode(data, side)

    monkeypatch.setattr(id_card_images, "process_id_card", held_up)
    async with (
        pooled_app(test_config, migrated_engine) as (app, _),
        signed_in(app, test_config, uploader) as upload_client,
        signed_in(app, test_config, other) as other_client,
    ):
        upload = asyncio.create_task(
            upload_client.post(PATH, data={"consent": "true"}, files=photos())
        )
        try:
            for _ in range(500):
                if decoding.is_set():
                    break
                await asyncio.sleep(0.01)
            assert decoding.is_set()
            started = time.monotonic()
            me = await other_client.get("/api/v1/me")  # the pool's only connection
            waited = time.monotonic() - started
        finally:
            release.set()
        uploaded = await upload

    assert me.status_code == 200, me.text
    assert waited < 1.5  # it used to wait the pool's 2 s for a connection, then fail
    assert uploaded.status_code == 200, uploaded.text


async def _publish_terms(committed_db: CommittedDb) -> None:
    async with committed_db.session() as session:
        session.add(TermsVersion(version="2026-12-26", rules=["Wear sportswear."]))
        await session.commit()


async def _publish_privacy(committed_db: CommittedDb) -> None:
    async with committed_db.session() as session:
        session.add(PrivacyVersion(version="2026-12-26", body="## Who we are\nText."))
        await session.commit()


@pytest.mark.parametrize("publish", [_publish_terms, _publish_privacy], ids=["terms", "privacy"])
async def test_a_new_version_published_while_the_photos_decode_is_caught_under_the_row_lock(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    test_config: AppConfig,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
    publish: Callable[[CommittedDb], Any],
) -> None:
    """The acceptance went stale during the upload: the lock re-reads the current versions."""
    student_id = await new_student(committed_db)
    sides = around_each_photo(
        monkeypatch, lambda side: publish(committed_db) if side == "back" else None
    )
    async with (
        pooled_app(test_config, migrated_engine) as (app, _),
        signed_in(app, test_config, student_id) as client,
    ):
        resp = await client.post(PATH, data={"consent": "true"}, files=photos())

    assert sides == ["front", "back"]
    assert resp.status_code == 403, resp.text
    assert resp.json()["error_code"] == "TERMS_NOT_ACCEPTED"
    assert resp.json()["message"] == onboarding.TERMS_FIRST_MESSAGE
    assert stored_files(storage) == []
    row = await stored_row(committed_db, student_id)
    assert row.id_card_front_path is None and row.id_card_uploaded_at is None


async def test_a_rejection_while_the_photos_decode_is_caught_under_the_row_lock(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    test_config: AppConfig,
    storage: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The student's row is re-read under the lock, not taken from before the decode."""
    student_id = await new_student(committed_db)

    async def stopped_by_staff(side: str) -> None:
        if side != "back":
            return
        async with committed_db.session() as session:
            await session.execute(
                update(User)
                .where(User.id == student_id)
                .values(
                    verification_status=VerificationStatus.REVOKED,
                    allow_reupload=False,
                    rejected_at=now_utc(),
                )
            )
            await session.commit()

    around_each_photo(monkeypatch, stopped_by_staff)
    async with (
        pooled_app(test_config, migrated_engine) as (app, _),
        signed_in(app, test_config, student_id) as client,
    ):
        resp = await client.post(PATH, data={"consent": "true"}, files=photos())

    assert resp.status_code == 400, resp.text
    assert resp.json()["message"] == onboarding.REUPLOAD_NOT_ALLOWED_MESSAGE
    assert stored_files(storage) == []


# --- Receiving the photos (follow-up to b-3 and b-4, 25 Dec 2026) -------------------------------
# The route reads the multipart body itself (``request.form``), after its dependencies have read
# the session, the rate limit and the settings row: their transaction stayed open, idle, while a
# slow phone sent up to 10 MB, holding a pooled connection and dying at Postgres' 30 s limit.

BOUNDARY = "photo-upload-boundary"
BODY_PAUSE_SECONDS = 1.6


def multipart_body() -> bytes:
    parts = [
        f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}.jpg"\r\n'
        f"Content-Type: image/jpeg\r\n\r\n".encode()
        + imaging.encode((640, 480), "JPEG")
        + b"\r\n"
        for name in ("front_image", "back_image")
    ]
    consent = f'--{BOUNDARY}\r\nContent-Disposition: form-data; name="consent"\r\n\r\ntrue\r\n'
    return b"".join(parts) + consent.encode() + f"--{BOUNDARY}--\r\n".encode()


async def paused_post(
    client: httpx.AsyncClient, path: str, body: bytes, content_type: str, during: Callable[[], Any]
) -> httpx.Response:
    """POST ``body`` in two halves with a pause between them, running ``during()`` (awaited if
    async) in the pause, as a slow phone connection delivers it."""

    async def slowly() -> AsyncIterator[bytes]:
        half = len(body) // 2
        yield body[:half]
        await asyncio.sleep(BODY_PAUSE_SECONDS / 2)
        outcome = during()
        if asyncio.iscoroutine(outcome):
            await outcome
        await asyncio.sleep(BODY_PAUSE_SECONDS / 2)
        yield body[half:]

    return await client.post(path, content=slowly(), headers={"Content-Type": content_type})


@pytest.mark.parametrize("rate_limit", [False, True], ids=["plain", "rate-limited"])
async def test_photos_received_slower_than_postgres_idle_transaction_limit_are_stored(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    storage: Path,
    rate_limit: bool,
) -> None:
    """Production ends a transaction idle for 30 s; here it is 1 s and the body pauses 1.6 s. The
    upload used to fail with a 500 at its first query after the body arrived."""
    config = make_test_config(ID_CARD_STORAGE_DIR=storage, RATE_LIMIT_ENABLED=rate_limit)
    student_id = await new_student(committed_db)
    held: list[int] = []
    async with (
        pooled_app(config, migrated_engine, idle_in_transaction_ms=1000) as (app, engine),
        signed_in(app, config, student_id) as client,
    ):
        resp = await paused_post(
            client,
            PATH,
            multipart_body(),
            f"multipart/form-data; boundary={BOUNDARY}",
            lambda: held.append(checked_out(engine)),
        )

    assert resp.status_code == 200, resp.text
    assert held == [0]  # no connection held while the photos arrive
    body = resp.json()
    assert body["verification_status"] == VerificationStatus.PENDING.value
    assert body["onboarding_complete"] is True
    assert body["settings"]["opening_time"]  # the settings row read before the body, still loaded
    assert len(stored_files(storage)) == 2
    row = await stored_row(committed_db, student_id)
    assert row.id_card_uploaded_at is not None


async def test_other_requests_get_a_connection_while_photos_are_received(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig
) -> None:
    uploader = await new_student(committed_db)
    other = await new_student(committed_db)
    seen: list[int] = []
    async with (
        pooled_app(test_config, migrated_engine) as (app, _),
        signed_in(app, test_config, uploader) as upload_client,
        signed_in(app, test_config, other) as other_client,
    ):

        async def meanwhile() -> None:
            seen.append((await other_client.get("/api/v1/me")).status_code)

        resp = await paused_post(
            upload_client,
            PATH,
            multipart_body(),
            f"multipart/form-data; boundary={BOUNDARY}",
            meanwhile,
        )

    assert seen == [200]  # used to wait the pool's 2 s for the only connection, then fail
    assert resp.status_code == 200, resp.text


async def test_a_session_ended_while_the_photos_arrive_stores_nothing(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig, storage: Path
) -> None:
    """The student was checked before the body; their account is re-read under the row lock."""
    student_id = await new_student(committed_db)

    async def personal_data_deleted() -> None:
        async with committed_db.session() as session:
            await session.execute(
                update(User)
                .where(User.id == student_id)
                .values(email=tombstone_email(student_id), full_name=None)
            )
            await session.commit()

    async with (
        pooled_app(test_config, migrated_engine) as (app, _),
        signed_in(app, test_config, student_id) as client,
    ):
        resp = await paused_post(
            client,
            PATH,
            multipart_body(),
            f"multipart/form-data; boundary={BOUNDARY}",
            personal_data_deleted,
        )

    assert resp.status_code == 401, resp.text
    assert resp.json()["error_code"] == "UNAUTHENTICATED"
    assert stored_files(storage) == []


async def test_a_json_body_is_received_before_any_dependency_reads_the_session(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig
) -> None:
    """Every other route with a body declares it, and FastAPI reads a declared body before it
    solves the route's dependencies: no transaction is open while it arrives. POST /me/terms
    with a body slower than the idle limit stands for them all."""
    async with committed_db.session() as session:
        await make_settings(session)
        student = await make_student(
            session, status=VerificationStatus.PENDING, with_id_card=False, terms_accepted_at=None
        )
        await session.commit()
        student_id = student.id
    held: list[int] = []
    body = json.dumps(
        {"terms_accepted": True, "terms_version": TERMS_VERSION, "privacy_version": "built-in"}
    ).encode()
    async with (
        pooled_app(test_config, migrated_engine, idle_in_transaction_ms=1000) as (app, engine),
        signed_in(app, test_config, student_id) as client,
    ):
        resp = await paused_post(
            client,
            "/api/v1/me/terms",
            body,
            "application/json",
            lambda: held.append(checked_out(engine)),
        )

    assert resp.status_code == 200, resp.text
    assert held == [0]
