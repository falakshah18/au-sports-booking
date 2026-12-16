"""Real-transaction races on ``POST /api/v1/admin/terms`` (R3, #89).

Two Super admins publishing at the same moment must never pick the same version (no ``500`` from
``uq_terms_versions_version``), never both publish the same text (every student would agree
twice) and never lose an audit row. The publish advisory lock serialises them; each request is
held after reading the current version until the other has read too, which without the lock
would let both read the same "current" state. Since 16 Dec 2026 every publication names the version
its editor was based on (``based_on_version``): of two different publications based on the same
version, one is published and the other is refused with ``409 TERMS_VERSION_CHANGED``.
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
from app.models import AuditLog, TermsVersion, User
from app.models.enums import AuditAction, Role
from app.repositories import terms_versions as terms_repo
from app.services.terms import TERMS_VERSION
from tests.conftest import (
    TEST_BASE_URL,
    TEST_COOKIE_DOMAIN,
    CommittedDb,
    FreezeTime,
    run_concurrently,
)
from tests.factories import make_settings, make_staff

pytestmark = [pytest.mark.db, pytest.mark.slow]

PATH = "/api/v1/admin/terms"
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
    original = terms_repo.latest
    arrived = 0
    both_read = asyncio.Event()

    async def read_then_wait(session: AsyncSession) -> TermsVersion | None:
        nonlocal arrived
        found = await original(session)
        arrived += 1
        if arrived == 2:
            both_read.set()
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(both_read.wait(), timeout=RACE_WINDOW_SECONDS)
        return found

    monkeypatch.setattr(terms_repo, "latest", read_then_wait)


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
            (await check.scalars(select(TermsVersion.version).order_by(TermsVersion.id))).all()
        )
        audits = await check.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.action_type == AuditAction.TERMS_PUBLISHED.value)
        )
    return versions, audits or 0


def _responses(outcomes: list[httpx.Response | BaseException]) -> list[httpx.Response]:
    for outcome in outcomes:
        assert isinstance(outcome, httpx.Response), f"Unexpected error: {outcome!r}"
    return [outcome for outcome in outcomes if isinstance(outcome, httpx.Response)]


async def _publish(app: FastAPI, caller: User, rules: list[str]) -> httpx.Response:
    async with _client_for(caller, app) as client:
        # Both editors were opened on the built-in version (decided 16 Dec 2026: based_on_version).
        return await client.post(PATH, json={"rules": rules, "based_on_version": TERMS_VERSION})


async def test_two_different_publications_based_on_the_same_version_publish_one(
    committed_db: CommittedDb,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    frozen_time("2026-12-15T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    _hold_after_reading_current(monkeypatch)

    resps = _responses(
        await run_concurrently(
            _publish(app, first, ["Wear sportswear."]),
            _publish(app, second, ["Bring your own racket."]),
        )
    )

    # The second (in lock order) is based on a version that is no longer current: 409, never a
    # silent overwrite of the first admin's rules (decided 16 Dec 2026, #89).
    assert sorted(r.status_code for r in resps) == [201, 409], [r.text for r in resps]
    (refused,) = [r for r in resps if r.status_code == 409]
    assert refused.json()["error_code"] == "TERMS_VERSION_CHANGED"
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-15"]
    assert audits == 1


async def test_the_same_publication_twice_at_once_publishes_once(
    committed_db: CommittedDb,
    test_config: AppConfig,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    """Two Super admins (or one double click from two tabs) sending the same rules."""
    frozen_time("2026-12-15T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)
    _hold_after_reading_current(monkeypatch)
    rules = ["Wear sportswear."]

    resps = _responses(
        await run_concurrently(_publish(app, first, rules), _publish(app, second, rules))
    )

    assert sorted(r.status_code for r in resps) == [200, 201], [r.text for r in resps]
    assert {r.json()["version"] for r in resps} == {"2026-12-15"}
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-15"]
    assert audits == 1


async def test_ten_publications_from_the_same_version_publish_one_and_never_answer_500(
    committed_db: CommittedDb, test_config: AppConfig, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-15T10:00:00+05:30")
    first, second = await _two_super_admins(committed_db)
    app = _app_on_committed_db(committed_db, test_config)

    resps = _responses(
        await run_concurrently(
            *(_publish(app, (first, second)[n % 2], [f"Rule {n}."]) for n in range(10))
        )
    )

    assert sorted(r.status_code for r in resps) == [201] + [409] * 9, [r.text for r in resps]
    versions, audits = await _versions_and_audits(committed_db)
    assert versions == ["2026-12-15"]
    assert audits == 1
