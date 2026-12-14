"""API security headers (#31): JSON route, 401 error, file stream, and the real app wiring."""

from collections.abc import AsyncIterator

import httpx
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse

from app.main import create_app
from app.middleware.security_headers import SecurityHeadersMiddleware
from tests.conftest import TEST_BASE_URL, make_test_config

CSP = "default-src 'none'; frame-ancestors 'none'"


def build_app() -> FastAPI:
    app = FastAPI()
    app.add_middleware(SecurityHeadersMiddleware)

    @app.get("/json")
    async def json_route() -> dict[str, str]:
        return {"ok": "yes"}

    @app.get("/denied")
    async def denied() -> None:
        raise HTTPException(status_code=401, detail="no")

    @app.get("/file")
    async def file_route() -> StreamingResponse:
        async def body() -> AsyncIterator[bytes]:
            yield b"bytes"

        return StreamingResponse(
            body(), media_type="image/webp", headers={"Cache-Control": "no-store, private"}
        )

    @app.get("/file-no-cache-header")
    async def file_default() -> StreamingResponse:
        async def body() -> AsyncIterator[bytes]:
            yield b"bytes"

        return StreamingResponse(body(), media_type="image/webp")

    return app


def assert_secure(response: httpx.Response, cache_control: str = "no-store") -> None:
    assert response.headers["content-security-policy"] == CSP
    assert response.headers["x-content-type-options"] == "nosniff"
    assert response.headers["referrer-policy"] == "no-referrer"
    assert response.headers["cross-origin-resource-policy"] == "same-origin"
    assert response.headers["cache-control"] == cache_control


@pytest.mark.parametrize(
    ("path", "status", "cache_control"),
    [
        ("/json", 200, "no-store"),
        ("/denied", 401, "no-store"),
        ("/file", 200, "no-store, private"),
        ("/file-no-cache-header", 200, "no-store"),
    ],
)
async def test_headers_on_json_error_and_stream(path: str, status: int, cache_control: str) -> None:
    transport = httpx.ASGITransport(app=build_app())
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.get(path)
    assert response.status_code == status
    assert_secure(response, cache_control)


async def test_real_app_sends_the_headers() -> None:
    app = create_app(make_test_config())
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=TEST_BASE_URL) as client:
        response = await client.get("/api/v1/health/live")
        missing = await client.get("/api/v1/nope")
    assert_secure(response)
    assert missing.status_code == 404
    assert_secure(missing)
