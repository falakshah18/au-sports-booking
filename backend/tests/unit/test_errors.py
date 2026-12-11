"""Unit tests for the standardized error envelope, exception handlers, and doc sync."""

import re
from pathlib import Path

import httpx
from fastapi import FastAPI
from pydantic import BaseModel

from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.main import create_app


class _SamplePayload(BaseModel):
    email: str
    spots: int


def _build_test_app(test_config: AppConfig) -> FastAPI:
    app = create_app(test_config)

    @app.get("/api/v1/_test/slot-full")
    async def _slot_full() -> None:
        raise ApiError(409, ErrorCode.SLOT_FULL, "Sorry, that spot just went.")

    @app.get("/api/v1/_test/with-details")
    async def _with_details() -> None:
        raise ApiError(
            400,
            ErrorCode.INVALID_WINDOW,
            "Outside booking window.",
            details={"reason": "closed"},
        )

    @app.post("/api/v1/_test/validate")
    async def _validate(payload: _SamplePayload) -> dict[str, object]:
        return {"ok": True, "spots": payload.spots}

    @app.get("/api/v1/_test/boom")
    async def _boom() -> None:
        raise RuntimeError("secret-internal-db-failure")

    return app


async def test_api_error_returns_exact_envelope_without_details(test_config: AppConfig) -> None:
    app = _build_test_app(test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/slot-full")

    assert resp.status_code == 409
    assert resp.json() == {
        "error_code": "SLOT_FULL",
        "message": "Sorry, that spot just went.",
    }
    assert "X-Request-ID" in resp.headers


async def test_api_error_includes_details_when_provided(test_config: AppConfig) -> None:
    app = _build_test_app(test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/with-details")

    assert resp.status_code == 400
    assert resp.json() == {
        "error_code": "INVALID_WINDOW",
        "message": "Outside booking window.",
        "details": {"reason": "closed"},
    }


async def test_validation_error_drops_input_and_ctx(test_config: AppConfig) -> None:
    app = _build_test_app(test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.post(
            "/api/v1/_test/validate",
            json={"email": "student@ahduni.edu.in", "spots": "not-a-number"},
        )

    assert resp.status_code == 422
    body = resp.json()
    assert body["error_code"] == "VALIDATION_ERROR"
    assert body["message"] == "Some details are not valid."
    errors = body["details"]["errors"]
    assert len(errors) >= 1
    for err in errors:
        assert set(err.keys()) == {"loc", "msg", "type"}
        assert "input" not in err
        assert "ctx" not in err
    assert "not-a-number" not in resp.text
    assert "student@ahduni.edu.in" not in resp.text


async def test_unknown_path_returns_404_not_found(test_config: AppConfig) -> None:
    app = _build_test_app(test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/does-not-exist")

    assert resp.status_code == 404
    body = resp.json()
    assert body["error_code"] == "NOT_FOUND"
    assert isinstance(body["message"], str) and body["message"]
    assert "X-Request-ID" in resp.headers


async def test_wrong_method_returns_405_method_not_allowed(test_config: AppConfig) -> None:
    app = _build_test_app(test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.delete("/api/v1/_test/validate")

    assert resp.status_code == 405
    body = resp.json()
    assert body["error_code"] == "METHOD_NOT_ALLOWED"
    assert isinstance(body["message"], str) and body["message"]
    assert "X-Request-ID" in resp.headers


async def test_unhandled_exception_returns_500_with_request_id_and_no_traceback(
    test_config: AppConfig,
) -> None:
    app = _build_test_app(test_config)
    incoming_rid = "req-500-check-12345"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
        base_url="http://testserver",
    ) as client:
        resp = await client.get(
            "/api/v1/_test/boom",
            headers={"X-Request-ID": incoming_rid},
        )

    assert resp.status_code == 500
    assert resp.headers.get("X-Request-ID") == incoming_rid
    body = resp.json()
    assert body == {
        "error_code": "SERVER_ERROR",
        "message": "Something went wrong. Please try again.",
        "request_id": incoming_rid,
    }
    assert "secret-internal-db-failure" not in resp.text
    assert "Traceback" not in resp.text


def test_error_handling_doc_codes_match_enum() -> None:
    repo_root = Path(__file__).resolve().parents[3]
    doc_path = repo_root / "docs" / "04-engineering" / "error-handling.md"
    content = doc_path.read_text(encoding="utf-8")

    documented_codes = set(re.findall(r"`\d{3}\s+([A-Z0-9_]+)`", content))
    enum_codes = {member.value for member in ErrorCode}

    assert documented_codes, "No `NNN CODE` entries found in error-handling.md"
    assert documented_codes <= enum_codes, f"Missing in ErrorCode: {documented_codes - enum_codes}"
    assert enum_codes == documented_codes, (
        f"Undocumented ErrorCode: {enum_codes - documented_codes}"
    )
