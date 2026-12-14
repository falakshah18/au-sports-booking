"""API security headers (#31): JSON route, 401 error, file stream, and the real app wiring."""

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import StreamingResponse

from app.core.config import AppConfig
from app.main import create_app
from app.middleware.security_headers import SecurityHeadersMiddleware
from tests.conftest import TEST_BASE_URL, make_prod_config, make_test_config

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


# --- Attacks (audit of #31) ------------------------------------------------------------------

SECURITY_HEADER_NAMES = (
    "content-security-policy",
    "x-content-type-options",
    "referrer-policy",
    "cross-origin-resource-policy",
    "cache-control",
)


def _real_app_with_test_routes(config: AppConfig | None = None) -> FastAPI:
    app = create_app(config if config is not None else make_test_config())

    @app.get("/api/v1/_test/boom")
    async def _boom() -> None:
        raise RuntimeError("unexpected")

    @app.get("/api/v1/_test/typed/{n}")
    async def _typed(n: int) -> dict[str, int]:
        return {"n": n}

    @app.get("/api/v1/_test/own-headers")
    async def _own() -> Response:
        # A route that sets its own values, in another case than the middleware uses.
        return Response(
            b"x",
            media_type="text/plain",
            headers={"x-content-type-options": "nosniff", "cache-control": "private, max-age=60"},
        )

    return app


def _count(response: httpx.Response, name: str) -> int:
    return sum(1 for key, _ in response.headers.multi_items() if key.lower() == name)


async def _real_get(app: FastAPI, path: str, **kwargs: Any) -> httpx.Response:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=TEST_BASE_URL) as client:
        return await client.get(path, **kwargs)


async def test_unhandled_500_envelope_carries_the_headers() -> None:
    app = _real_app_with_test_routes()
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=TEST_BASE_URL) as client:
        response = await client.get("/api/v1/_test/boom")
    assert response.status_code == 500
    assert_secure(response)


async def test_validation_405_csrf_403_and_refused_preflight_carry_the_headers() -> None:
    app = _real_app_with_test_routes()
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url=TEST_BASE_URL) as client:
        invalid = await client.get("/api/v1/_test/typed/not-a-number")
        # An allowed Origin and no session: the CSRF check lets it through to routing.
        wrong_method = await client.delete(
            "/api/v1/health/live", headers={"Origin": "http://localhost:5173"}
        )
        # A mutation with no Origin: refused by the CSRF check before routing.
        csrf = await client.post("/api/v1/auth/logout")
        preflight = await client.options(
            "/api/v1/auth/logout",
            headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"},
        )
    assert invalid.status_code == 422
    assert wrong_method.status_code == 405
    assert csrf.status_code == 403
    assert preflight.status_code == 400
    for response in (invalid, wrong_method, csrf, preflight):
        assert_secure(response)


async def test_each_header_is_sent_exactly_once_even_when_a_route_sets_its_own() -> None:
    app = _real_app_with_test_routes()
    plain = await _real_get(app, "/api/v1/health/live")
    own = await _real_get(app, "/api/v1/_test/own-headers")
    for response in (plain, own):
        for name in SECURITY_HEADER_NAMES:
            assert _count(response, name) == 1, (response.request.url, name)
    assert own.headers["cache-control"] == "private, max-age=60"
    assert own.headers["content-security-policy"] == CSP


async def test_the_policy_is_enforced_not_report_only() -> None:
    response = await _real_get(_real_app_with_test_routes(), "/api/v1/health/live")
    assert "content-security-policy-report-only" not in response.headers
    assert "content-security-policy" in response.headers


async def test_the_dev_docs_page_still_refuses_framing() -> None:
    # Swagger UI needs its CDN script and inline code, so it gets no default-src; it must still
    # never be framed (clickjacking the "Try it out" buttons with a signed-in session).
    response = await _real_get(create_app(make_test_config()), "/api/v1/docs")
    assert response.status_code == 200
    assert response.headers["content-security-policy"] == "frame-ancestors 'none'"
    assert response.headers["x-content-type-options"] == "nosniff"


async def test_production_has_no_docs_exemption() -> None:
    # Production has no docs page: its 404 gets the full API policy like every other path.
    app = create_app(make_prod_config())
    response = await _real_get(app, "/api/v1/docs")
    assert response.status_code == 404
    assert_secure(response)


@pytest.mark.parametrize("path", ["/api/v1/docs/", "/API/V1/DOCS", "/api/v1/docs/oauth2-redirect"])
async def test_only_the_exact_docs_path_is_exempt(path: str) -> None:
    response = await _real_get(create_app(make_test_config()), path)
    assert response.headers["content-security-policy"] == CSP
