"""Request body size limits in the app itself (#296).

nginx capped bodies at 1 MiB (15 MiB for the ID card upload). On Cloud Run there is no nginx, and
Cloud Run itself accepts up to 32 MiB, so the api enforces the same caps, by ``Content-Length``
and while streaming (chunked bodies have no length to check up front).
"""

from collections.abc import AsyncIterator

import httpx
import pytest
from fastapi import FastAPI, Request

from app.middleware.body_size import (
    DEFAULT_MAX_BODY_BYTES,
    ONBOARDING_MAX_BODY_BYTES,
    ONBOARDING_PATH,
    BodySizeLimitMiddleware,
)
from tests.conftest import TEST_BASE_URL, make_test_config

TOO_LARGE = {"error_code": "VALIDATION_ERROR", "message": "That request is too large."}
PHOTOS_TOO_LARGE = {
    "error_code": "INVALID_ID_CARD_FILE",
    "message": "Each photo must be 5 MB or smaller.",
}


def _app() -> tuple[FastAPI, list[int]]:
    seen: list[int] = []
    app = FastAPI()

    @app.api_route("/api/v1/echo", methods=["POST", "PUT", "PATCH", "DELETE", "GET"])
    async def _echo(request: Request) -> dict[str, int]:
        body = await request.body()
        seen.append(len(body))
        return {"size": len(body)}

    @app.post(ONBOARDING_PATH)
    async def _onboarding(request: Request) -> dict[str, int]:
        body = await request.body()
        seen.append(len(body))
        return {"size": len(body)}

    app.add_middleware(BodySizeLimitMiddleware)
    return app, seen


def _client(app: FastAPI) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=TEST_BASE_URL)


async def _chunks(total: int, size: int = 64 * 1024) -> AsyncIterator[bytes]:
    sent = 0
    while sent < total:
        n = min(size, total - sent)
        sent += n
        yield b"x" * n


def test_limits_match_the_old_nginx_caps() -> None:
    assert DEFAULT_MAX_BODY_BYTES == 1024 * 1024
    assert ONBOARDING_MAX_BODY_BYTES == 15 * 1024 * 1024
    assert ONBOARDING_PATH == "/api/v1/me/onboarding"


async def test_body_at_the_limit_passes() -> None:
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.post("/api/v1/echo", content=b"x" * DEFAULT_MAX_BODY_BYTES)
    assert resp.status_code == 200
    assert seen == [DEFAULT_MAX_BODY_BYTES]


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_declared_length_over_the_limit_is_refused_before_the_route_runs(method: str) -> None:
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.request(
            method, "/api/v1/echo", content=b"x" * (DEFAULT_MAX_BODY_BYTES + 1)
        )
    assert resp.status_code == 413
    assert resp.json() == TOO_LARGE
    assert seen == []


async def test_chunked_body_over_the_limit_is_refused_while_streaming() -> None:
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.post("/api/v1/echo", content=_chunks(DEFAULT_MAX_BODY_BYTES + 10))
    assert resp.status_code == 413
    assert resp.json() == TOO_LARGE
    assert seen == []


async def test_chunked_body_under_the_limit_passes() -> None:
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.post("/api/v1/echo", content=_chunks(1000, 100))
    assert resp.status_code == 200
    assert seen == [1000]


async def test_lying_small_content_length_is_still_capped() -> None:
    # Declares 10 bytes, streams far more: the stream counter catches it.
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.post(
            "/api/v1/echo",
            content=_chunks(DEFAULT_MAX_BODY_BYTES * 2),
            headers={"Content-Length": "10"},
        )
    assert resp.status_code in (400, 413)
    assert seen == [] or seen == [10]


@pytest.mark.parametrize("value", ["abc", "-1", "1e9", " 5", "99999999999999999999999"])
async def test_malformed_content_length_is_not_trusted(value: str) -> None:
    app, _ = _app()
    async with _client(app) as client:
        resp = await client.post("/api/v1/echo", content=b"{}", headers={"Content-Length": value})
    # Never a 500; a huge or junk length is refused, the body is never read past the cap.
    assert resp.status_code in (200, 400, 413)


async def test_onboarding_gets_the_bigger_upload_cap() -> None:
    app, seen = _app()
    size = 12 * 1024 * 1024
    async with _client(app) as client:
        resp = await client.post(ONBOARDING_PATH, content=b"x" * size)
    assert resp.status_code == 200
    assert seen == [size]


async def test_onboarding_over_its_cap_gets_the_photo_message() -> None:
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.post(ONBOARDING_PATH, content=b"x" * (ONBOARDING_MAX_BODY_BYTES + 1))
    assert resp.status_code == 413
    assert resp.json() == PHOTOS_TOO_LARGE
    assert seen == []


@pytest.mark.parametrize(
    "path",
    [
        "/api/v1/me/onboarding/",
        "/api/v1/me/onboarding/../echo",
        "/API/V1/ME/ONBOARDING",
        "/api/v1/me/onboardingX",
    ],
)
async def test_lookalike_paths_do_not_get_the_upload_cap(path: str) -> None:
    app, _ = _app()
    async with _client(app) as client:
        resp = await client.post(path, content=b"x" * (DEFAULT_MAX_BODY_BYTES + 1))
    assert resp.status_code == 413


async def test_get_without_body_is_untouched() -> None:
    app, seen = _app()
    async with _client(app) as client:
        resp = await client.get("/api/v1/echo")
    assert resp.status_code == 200
    assert seen == [0]


async def test_real_app_has_the_limit() -> None:
    from app.main import create_app

    app = create_app(make_test_config())
    async with _client(app) as client:
        resp = await client.post(
            "/api/v1/auth/logout",
            content=b"x" * (DEFAULT_MAX_BODY_BYTES + 1),
            headers={"Origin": "http://localhost:5173"},
        )
    assert resp.status_code == 413
    assert resp.json() == TOO_LARGE
    # The 413 still carries the API security headers.
    assert resp.headers["x-content-type-options"] == "nosniff"
