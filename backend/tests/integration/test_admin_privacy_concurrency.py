"""Real-transaction races on ``POST /api/v1/admin/privacy`` (21 Dec 2026).

Two Super admins publishing at the same moment must never pick the same version (no ``500`` from
``uq_privacy_versions_version``), never both publish the same text and never lose an audit row.
The publish advisory lock serialises them: each request is held after reading the current version
until the other has read too, which without the lock would let both read the same state. Of two
different publications based on the same version, one is published and the other is refused with
``409 PRIVACY_VERSION_CHANGED``.
"""

import asyncio
import contextlib
from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.session import CSRF_COOKIE, SESSION_COOKIE, create_session_token, new_csrf_token
from app.core.config import AppConfig
from app.db.session import get_session
from app.main import create_app
from app.models import AuditLog, User
from app.models.enums import AuditAction, Role
from app.models.privacy_version import PrivacyVersion
from app.repositories import privacy_versions as privacy_repo
from tests.conftest import (
    TEST_BASE_URL,
    TEST_COOKIE_DOMAIN,
    CommittedDb,
    FreezeTime,
    run_concurrently,
)
from tests.factories import make_settings, make_staff

pytestmark = [pytest.mark.db, pytest.mark.slow]

PATH = "/api/v1/admin/privacy"
PUBLIC = "/api/v1/privacy"
RACE_WINDOW_SECONDS = 1.0


def _client_for(user: User, app: FastAPI) -> httpx.AsyncClient:
    config: AppConfig = app.state.config
    token, jti = create_session_token(user.id, config)
    csrf = new_csrf_token(jti, config)
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=TEST_BASE_URL,
        headers={"Origin": config.CORS_ORIGINS[0], "X-CSRF-Token": csrf},
    )
    client.cookies.set(SESSION_COOKIE, token, domain=TEST_COOKIE_DOMAIN)
    client.cookies.set(CSRF_COOKIE, csrf, domain=TEST_COOKIE_DOMAIN)
    return client


def _app_on_committed_db(committed_db: CommittedDb, test_config: AppConfig) -> FastAPI:
    app = create_app(test_config)

    async def _session() -> AsyncIterator[Any]:
        async with committed_db.session() as session:
            yield session

    app.dependency_overrides[get_session] = _session
    return app


def _hold_after_reading_current(monkeypatch: pytest.MonkeyPatch) -> None:
    """Each publication waits, after reading the current version, until the other read too."""
    original = privacy_repo.latest
    arrived = 0
    both_read = asyncio.Event()

    async def read_then_wait(session: AsyncSession) -> PrivacyVersion | None:
        nonlocal arrived
        found = await original(session)
        arrived += 1
        if arrived == 2:
            both_read.set()
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(both_read.wait(), timeout=RACE_WINDOW_SECONDS)
        return found

    monkeypatch.setattr(privacy_repo, "latest", read_then_wait)


async def _two_super_admins(committed_db: CommittedDb) -> tuple[User, User]:
    async with committed_db.session() as setup:
        await make_settings(setup)
        first = await make_staff(setup, role=Role.SUPER_ADMIN)
        second = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()
    return first, second


async def _versions_and_audits(committed_db: CommittedDb) -> tuple[list[str], int]:
    async with committed_db.session() as check:
        versions = list(
            (await check.scalars(select(PrivacyVersion.version).order_by(PrivacyVersion.id))).all()
        )
        audits = await check.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.action_type == AuditAction.PRIVACY_PUBLISHED.value)
        )
    return versions, audits or 0


def _responses(outcomes: list[httpx.Response | BaseException]) -> list[httpx.Response]:
    for outcome in outcomes:
        assert isinstance(outcome, httpx.Response), f"Unexpected error: {outcome!r}"
    return [outcome for outcome in outcomes if isinstance(outcome, httpx.Response)]


async def _publish(
    app: FastAPI, caller: User, body: str, based_on: str = "built-in"
) -> httpx.Response:
    async with _client_for(caller, app) as client:
        return await client.post(PATH, json={"body": body, "based_on_version": based_on})


async def test_two_different_publications_based_on_the_same_version_publish_one(
    committed_db: CommittedDb,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    frozen_time("2026-12-22T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    _hold_after_reading_current(monkeypatch)

    resps = _responses(
        await run_concurrently(
            _publish(app, first, "## One\nFirst text."),
            _publish(app, second, "## Two\nSecond text."),
        )
    )

    assert sorted(r.status_code for r in resps) == [201, 409], [r.text for r in resps]
    (refused,) = [r for r in resps if r.status_code == 409]
    assert refused.json()["error_code"] == "PRIVACY_VERSION_CHANGED"
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-22"]
    assert audits == 1


async def test_two_publications_on_top_of_the_latest_never_pick_the_same_version(
    committed_db: CommittedDb,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    """Both based on the version that is current when they start: the lock makes the second one
    see the first one's row, so it is a ``409`` and never a second "2026-12-22.2"."""
    frozen_time("2026-12-22T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    assert (await _publish(app, first, "Base text.")).status_code == 201
    _hold_after_reading_current(monkeypatch)

    resps = _responses(
        await run_concurrently(
            _publish(app, first, "Text A.", based_on="2026-12-22"),
            _publish(app, second, "Text B.", based_on="2026-12-22"),
        )
    )

    assert sorted(r.status_code for r in resps) == [201, 409], [r.text for r in resps]
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-22", "2026-12-22.2"]
    assert audits == 2


async def test_the_same_publication_twice_at_once_publishes_once(
    committed_db: CommittedDb,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    """A double click from two tabs: one ``201``, one ``200`` no-op, one row."""
    frozen_time("2026-12-22T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    _hold_after_reading_current(monkeypatch)
    body = "## Who we are\nThe Sports Office."

    resps = _responses(
        await run_concurrently(_publish(app, first, body), _publish(app, second, body))
    )

    assert sorted(r.status_code for r in resps) == [200, 201], [r.text for r in resps]
    assert {r.json()["version"] for r in resps} == {"2026-12-22"}
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-22"]
    assert audits == 1


async def test_ten_publications_from_the_same_version_publish_one_and_never_answer_500(
    committed_db: CommittedDb, test_config: AppConfig, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-22T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)

    resps = _responses(
        await run_concurrently(
            *(_publish(app, (first, second)[n % 2], f"Notice {n}.") for n in range(10))
        )
    )

    assert sorted(r.status_code for r in resps) == [201] + [409] * 9, [r.text for r in resps]
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-22"]
    assert audits == 1


async def test_readers_during_publications_see_a_whole_version_or_the_built_in_one(
    committed_db: CommittedDb, test_config: AppConfig, frozen_time: FreezeTime
) -> None:
    """``GET /privacy`` racing publications: every answer is a complete, published state."""
    frozen_time("2026-12-22T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    texts = {f"Notice {n}." for n in range(4)}

    async def read() -> httpx.Response:
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url=TEST_BASE_URL
        ) as anonymous:
            return await anonymous.get(PUBLIC)

    outcomes = _responses(
        await run_concurrently(
            *(_publish(app, (first, second)[n % 2], f"Notice {n}.") for n in range(4)),
            *(read() for _ in range(6)),
        )
    )

    for resp in outcomes:
        if resp.request.method == "GET":
            assert resp.status_code == 200, resp.text
            body = resp.json()
            assert (body["version"], body["body"]) == ("built-in", None) or (
                body["version"] == "2026-12-22" and body["body"] in texts
            )


async def test_the_race_is_real_without_the_lock(
    committed_db: CommittedDb,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    """The harness check: with the advisory lock taken away, both requests read "built-in", both
    pass the version check and both try to write "2026-12-22". Only the unique index is left to
    stop the second one, so the clean ``409 PRIVACY_VERSION_CHANGED`` above comes from the lock.

    ``uq_privacy_versions_version`` is caller-handled (``app.db.errors``, like the terms one): with
    the lock a clash cannot happen, so it has no API answer of its own and the loser here is an
    unmapped error, never the editor's reload message."""
    frozen_time("2026-12-22T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    _hold_after_reading_current(monkeypatch)

    async def no_lock(session: AsyncSession) -> None:
        return None

    monkeypatch.setattr(privacy_repo, "lock_publishing", no_lock)

    resps = _responses(
        await run_concurrently(
            _publish(app, first, "## One\nFirst text."),
            _publish(app, second, "## Two\nSecond text."),
        )
    )

    assert sorted(r.status_code for r in resps) == [201, 500], [r.text for r in resps]
    (loser,) = [r for r in resps if r.status_code != 201]
    # Stopped by the unique index, not by the version check (which is the lock's job).
    assert "PRIVACY_VERSION_CHANGED" not in loser.text, loser.text
    versions, audits = await _versions_and_audits(committed_db)
    assert (versions, audits) == (["2026-12-22"], 1)
