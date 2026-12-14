"""App-level rate limits (#30): 429 + Retry-After, shared counts, window reset, kill switch."""

import logging
from collections.abc import Iterator
from datetime import timedelta
from typing import Annotated, Any

import httpx
import pytest
from fastapi import Depends, FastAPI
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.router import api_router
from app.auth.google import get_google_verifier
from app.core.config import AppConfig
from app.core.rate_limit import LIMITS, RateLimitedError, enforce, rate_limit
from app.models.user import User
from tests.conftest import (
    ClientAs,
    CommittedDb,
    FreezeTime,
    MakeUser,
    make_test_config,
)
from tests.fake_google import GOOGLE_PATH, FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

ORIGIN = {"Origin": "http://localhost:5173"}
BODY = {"id_token": "header.payload.signature"}
NOW = "2026-12-14T10:00:30+05:30"


@pytest.fixture
def test_config() -> AppConfig:
    return make_test_config(RATE_LIMIT_ENABLED=True)


@pytest.fixture
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


def _sign_in_app(test_app: FastAPI) -> None:
    test_app.dependency_overrides[get_google_verifier] = lambda: FakeGoogleVerifier(au_identity())


async def _sign_in(client: httpx.AsyncClient) -> httpx.Response:
    return await client.post(GOOGLE_PATH, json=BODY, headers=ORIGIN)


async def test_eleventh_sign_in_for_one_email_is_429_with_retry_after(
    _default_settings: None, test_app: FastAPI, client: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    _sign_in_app(test_app)
    frozen_time(NOW)
    for _ in range(10):
        assert (await _sign_in(client)).status_code == 200

    response = await _sign_in(client)

    assert response.status_code == 429
    assert response.json() == {
        "error_code": "RATE_LIMITED",
        "message": "Too many tries. Please wait a few seconds and try again.",
    }
    # 10:00:30 into a 10-minute window (10:00 to 10:10): 9.5 minutes left.
    assert response.headers["Retry-After"] == "570"
    assert "set-cookie" not in response.headers


async def test_a_new_window_resets_the_count(
    _default_settings: None, test_app: FastAPI, client: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    _sign_in_app(test_app)
    clock = frozen_time(NOW)
    for _ in range(11):
        await _sign_in(client)
    assert (await _sign_in(client)).status_code == 429

    clock.shift(timedelta(minutes=10))

    assert (await _sign_in(client)).status_code == 200


async def test_other_emails_are_not_affected(
    _default_settings: None, test_app: FastAPI, client: httpx.AsyncClient, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    _sign_in_app(test_app)
    for _ in range(11):
        await _sign_in(client)
    test_app.dependency_overrides[get_google_verifier] = lambda: FakeGoogleVerifier(
        au_identity(email="riya.s@ahduni.edu.in")
    )

    assert (await _sign_in(client)).status_code == 200


async def test_disabled_limit_never_answers_429(
    db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    config = make_test_config(RATE_LIMIT_ENABLED=False)
    for _ in range(LIMITS["booking_create"].max_requests + 5):
        await enforce(db_session, config, "booking_create", "u", key_type="user")
    row = await db_session.scalar(text("SELECT count(*) FROM rate_limit_counters"))
    assert row == 0


async def test_429_log_has_limit_and_key_type_but_no_email(
    _default_settings: None,
    test_app: FastAPI,
    client: httpx.AsyncClient,
    frozen_time: FreezeTime,
    caplog: pytest.LogCaptureFixture,
) -> None:
    _sign_in_app(test_app)
    frozen_time(NOW)
    for _ in range(10):
        await _sign_in(client)
    with caplog.at_level(logging.INFO, logger="app.core.rate_limit"):
        await _sign_in(client)

    record = next(r for r in caplog.records if r.getMessage() == "Rate limited")
    assert (record.limit, record.key_type) == ("auth_google_email", "email")  # type: ignore[attr-defined]
    assert "aarav" not in caplog.text


async def test_ip_limit_applies_before_any_token_check(
    test_app: FastAPI,
    client: httpx.AsyncClient,
    db_session: AsyncSession,
    frozen_time: FreezeTime,
) -> None:
    frozen_time(NOW)
    verifier = FakeGoogleVerifier(au_identity())
    test_app.dependency_overrides[get_google_verifier] = lambda: verifier
    limit = LIMITS["auth_google_ip"].max_requests
    for _ in range(limit):
        await enforce(
            db_session, test_app.state.config, "auth_google_ip", "127.0.0.1", key_type="ip"
        )

    response = await _sign_in(client)

    assert response.status_code == 429
    assert verifier.tokens == []


async def test_user_limit_dependency_is_per_user(
    test_app: FastAPI,
    client_as: ClientAs,
    make_user: MakeUser,
    frozen_time: FreezeTime,
) -> None:
    frozen_time(NOW)

    @test_app.post("/_limited")
    async def limited(  # pyright: ignore[reportUnusedFunction]
        _: Annotated[None, Depends(rate_limit("booking_create"))],
    ) -> dict[str, bool]:
        return {"ok": True}

    first: User = await make_user()
    second: User = await make_user()
    one, two = client_as(first), client_as(second)
    for _ in range(10):
        assert (await one.post("/_limited")).status_code == 200

    assert (await one.post("/_limited")).status_code == 429
    assert (await two.post("/_limited")).status_code == 200


def _limited(dependant: Dependant) -> bool:
    return any(
        "rate_limit.<locals>" in getattr(dep.call, "__qualname__", "") or _limited(dep)
        for dep in dependant.dependencies
    )


def _routes(router: Any) -> Iterator[APIRoute]:
    for route in router.routes:
        if hasattr(route, "original_router"):  # an included router
            yield from _routes(route.original_router)
        elif isinstance(route, APIRoute):
            yield route


def test_only_the_sign_in_upload_and_booking_routes_are_limited_so_far() -> None:
    """Polling endpoints are never limited; routes that do not exist yet join this set (#101)."""
    limited = {r.path for r in _routes(api_router) if _limited(r.dependant)}
    assert limited == {"/auth/google", "/me/onboarding", "/bookings"}


@pytest.mark.parametrize(
    ("path", "limit"),
    [("/api/v1/bookings", "booking_create"), ("/api/v1/me/onboarding", "onboarding_upload")],
)
async def test_booking_and_upload_are_limited_per_signed_in_user(
    path: str,
    limit: str,
    client_as: ClientAs,
    make_user: MakeUser,
    frozen_time: FreezeTime,
) -> None:
    frozen_time(NOW)
    one, two = client_as(await make_user()), client_as(await make_user())
    for _ in range(LIMITS[limit].max_requests):
        assert (await one.post(path)).status_code != 429

    refused = await one.post(path)

    assert refused.status_code == 429
    assert refused.json()["error_code"] == "RATE_LIMITED"
    assert (await two.post(path)).status_code != 429


@pytest.mark.slow
async def test_counts_are_shared_between_instances_on_one_database(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    config = make_test_config(RATE_LIMIT_ENABLED=True)
    for _ in range(6):  # "instance" A
        async with committed_db.session() as session:
            await enforce(session, config, "auth_google_email", "k", key_type="email")
    with pytest.raises(RateLimitedError) as caught:
        for _ in range(5):  # "instance" B, its own connection
            async with committed_db.session() as session:
                await enforce(session, config, "auth_google_email", "k", key_type="email")
    assert caught.value.retry_after == 570
    async with committed_db.session() as session:
        stored = await session.scalar(text("SELECT key FROM rate_limit_counters"))
    assert stored == "auth_google_email:k"
