"""API security headers (#31): JSON route, 401 error, file stream, and the real app wiring."""

from collections.abc import AsyncIterator
from typing import Any

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Response
from fastapi.responses import StreamingResponse

from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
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
    assert response.headers["x-frame-options"] == "DENY"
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
    "x-frame-options",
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

    @app.get("/api/v1/_test/signed-out")
    async def _signed_out() -> None:
        # What every signed-in route answers without a session (the ApiError handler's 401).
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, "Please sign in.")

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


# --- HSTS and X-Frame-Options on every API answer (LP-03, 25 Dec 2026) -------------------------
# Firebase Hosting adds firebase.json's headers only to 2xx answers from Cloud Run, so the API's
# own errors reached browsers without HSTS or X-Frame-Options.

HSTS = "max-age=31536000; includeSubDomains"


async def _answers(config: AppConfig) -> dict[str, httpx.Response]:
    """A 200, 401, 404, 405, 422 and 500 from the real app, plus a CSRF 403."""
    app = _real_app_with_test_routes(config)
    origin = config.CORS_ORIGINS[0]
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url=TEST_BASE_URL) as client:
        return {
            "200": await client.get("/api/v1/health/live"),
            "401": await client.get("/api/v1/_test/signed-out"),
            "404": await client.get("/api/v1/nope"),
            "405": await client.delete("/api/v1/health/live", headers={"Origin": origin}),
            "422": await client.get("/api/v1/_test/typed/not-a-number"),
            "500": await client.get("/api/v1/_test/boom"),
            "403": await client.post("/api/v1/auth/logout"),
        }


async def test_production_sends_hsts_and_frame_options_on_every_answer_even_errors() -> None:
    answers = await _answers(make_prod_config())
    assert {code: r.status_code for code, r in answers.items()} == {
        code: int(code) for code in answers
    }
    for response in answers.values():
        assert_secure(response)
        assert response.headers["strict-transport-security"] == HSTS
        assert _count(response, "strict-transport-security") == 1


async def test_the_hsts_value_is_a_year_with_subdomains_and_no_preload() -> None:
    response = (await _answers(make_prod_config()))["401"]
    directives = [d.strip() for d in response.headers["strict-transport-security"].split(";")]
    max_age = int(directives[0].removeprefix("max-age="))
    assert max_age >= 365 * 24 * 3600
    assert "includeSubDomains" in directives
    assert "preload" not in response.headers["strict-transport-security"].lower()


async def test_plain_http_development_sends_frame_options_but_no_hsts() -> None:
    # HSTS follows COOKIE_SECURE (true in production): a local http:// stack must never pin
    # localhost to HTTPS.
    config = make_test_config()
    assert config.COOKIE_SECURE is False
    for response in (await _answers(config)).values():
        assert_secure(response)
        assert "strict-transport-security" not in response.headers


async def test_cookie_secure_outside_production_turns_hsts_on_too() -> None:
    answers = await _answers(make_test_config(COOKIE_SECURE=True))
    assert answers["404"].headers["strict-transport-security"] == HSTS


def test_the_middleware_alone_adds_hsts_only_when_asked() -> None:
    plain = SecurityHeadersMiddleware(build_app())
    secure = SecurityHeadersMiddleware(build_app(), hsts=True)
    assert plain.hsts is False
    assert secure.hsts is True
