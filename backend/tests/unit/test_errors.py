"""Unit tests for the standardized error envelope, exception handlers, and doc sync."""

import json
import logging
import re
from collections.abc import AsyncIterator
from http import HTTPStatus
from pathlib import Path

import httpx
import pytest
from fastapi import BackgroundTasks, FastAPI
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.config import AppConfig
from app.core.errors import ERROR_STATUS, ApiError, ErrorCode, build_error_payload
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

    @app.get("/api/v1/_test/api-503")
    async def _api_503() -> None:
        raise ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, "Maintenance window.")

    @app.get("/api/v1/_test/boom")
    async def _boom() -> None:
        raise RuntimeError("secret-internal-db-failure")

    @app.get("/api/v1/_test/boom-background")
    async def _boom_background(background_tasks: BackgroundTasks) -> dict[str, bool]:
        def _fail_in_bg() -> None:
            raise RuntimeError("background-job-failure")

        background_tasks.add_task(_fail_in_bg)
        return {"ok": True}

    @app.get("/api/v1/_test/boom-stream")
    async def _boom_stream() -> StreamingResponse:
        async def _chunks() -> AsyncIterator[bytes]:
            yield b"partial-"
            raise RuntimeError("mid-stream-failure")

        return StreamingResponse(_chunks(), media_type="text/plain")

    return app


def test_build_error_payload_preserves_envelope_keys() -> None:
    payload = build_error_payload(
        ErrorCode.SERVICE_UNAVAILABLE,
        request_id="req-helper-1234",
        extra={
            "error_code": "SHOULD_NOT_OVERRIDE",
            "message": "should not override",
            "request_id": "should not override",
            "status": "unavailable",
            "checks": {"database": "error"},
        },
    )
    assert payload == {
        "error_code": "SERVICE_UNAVAILABLE",
        "message": "The service is temporarily unavailable. Please try again.",
        "request_id": "req-helper-1234",
        "status": "unavailable",
        "checks": {"database": "error"},
    }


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


async def test_unhandled_exception_does_not_reraise_and_keeps_cors_headers(
    test_config: AppConfig,
) -> None:
    app = _build_test_app(test_config)
    incoming_rid = "req-500-check-12345"
    # Default raise_app_exceptions=True verifies ServerErrorMiddleware/Uvicorn never receive
    # a re-raised exception after the 500 response is sent.
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get(
            "/api/v1/_test/boom",
            headers={
                "X-Request-ID": incoming_rid,
                "Origin": "http://localhost:5173",
            },
        )

    assert resp.status_code == 500
    assert resp.headers.get("X-Request-ID") == incoming_rid
    assert resp.headers.get("access-control-allow-origin") == "http://localhost:5173"
    body = resp.json()
    assert body == {
        "error_code": "SERVER_ERROR",
        "message": "Something went wrong. Please try again.",
        "request_id": incoming_rid,
    }
    assert "secret-internal-db-failure" not in resp.text
    assert "Traceback" not in resp.text


def _documented_status_codes() -> set[tuple[int, str]]:
    repo_root = Path(__file__).resolve().parents[3]
    doc_path = repo_root / "docs" / "04-engineering" / "error-handling.md"
    content = doc_path.read_text(encoding="utf-8")
    return {
        (int(status), code)
        for status, code in re.findall(r"`(\d{3})\s+([A-Z][A-Z0-9_]+)`", content)
    }


def test_error_handling_doc_codes_match_enum() -> None:
    documented = _documented_status_codes()
    documented_codes = {code for _, code in documented}
    enum_codes = {member.value for member in ErrorCode}

    assert documented_codes, "No `NNN CODE` entries found in error-handling.md"
    assert documented_codes <= enum_codes, f"Missing in ErrorCode: {documented_codes - enum_codes}"
    assert enum_codes <= documented_codes, (
        f"Undocumented ErrorCode: {enum_codes - documented_codes}"
    )


def test_error_handling_doc_statuses_match_error_status() -> None:
    documented = _documented_status_codes()
    expected = {(status, code.value) for code, status in ERROR_STATUS.items()}

    assert set(ERROR_STATUS) == set(ErrorCode)
    assert documented == expected, (
        f"Doc-only: {documented - expected}; code-only: {expected - documented}"
    )


@pytest.mark.parametrize(
    ("status_code", "error_code"),
    [
        (400, "VALIDATION_ERROR"),
        (401, "UNAUTHENTICATED"),
        (403, "FORBIDDEN"),
        (404, "NOT_FOUND"),
        (409, "VALIDATION_ERROR"),
        (429, "RATE_LIMITED"),
    ],
)
async def test_framework_4xx_http_exception_mapping(
    status_code: int,
    error_code: str,
    test_config: AppConfig,
) -> None:
    app = create_app(test_config)

    @app.get("/api/v1/_test/http-error")
    async def _http_error() -> None:
        raise StarletteHTTPException(status_code)

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/http-error")

    assert resp.status_code == status_code
    body = resp.json()
    assert set(body) == {"error_code", "message"}
    assert body["error_code"] == error_code
    assert body["message"] and body["message"] != HTTPStatus(status_code).phrase
    assert "X-Request-ID" in resp.headers


async def test_http_exception_keeps_developer_detail_for_4xx(test_config: AppConfig) -> None:
    app = create_app(test_config)

    @app.get("/api/v1/_test/detail")
    async def _detail() -> None:
        raise StarletteHTTPException(400, detail="Pick a date first.")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/detail")

    assert resp.json() == {"error_code": "VALIDATION_ERROR", "message": "Pick a date first."}


@pytest.mark.parametrize(
    ("status_code", "error_code"),
    [(500, "SERVER_ERROR"), (502, "SERVER_ERROR"), (503, "SERVICE_UNAVAILABLE")],
)
async def test_framework_5xx_http_exception_hides_detail_and_returns_request_id(
    status_code: int,
    error_code: str,
    test_config: AppConfig,
) -> None:
    app = create_app(test_config)

    @app.get("/api/v1/_test/http-5xx")
    async def _http_5xx() -> None:
        raise StarletteHTTPException(status_code, detail="db host 10.0.0.5 refused connection")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/http-5xx")

    assert resp.status_code == status_code
    body = resp.json()
    assert body["error_code"] == error_code
    assert body["request_id"] == resp.headers["X-Request-ID"]
    assert "10.0.0.5" not in resp.text


async def test_unhandled_exception_logs_once_with_request_id_and_not_uvicorn(
    test_config: AppConfig,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
) -> None:
    app = _build_test_app(test_config)
    with caplog.at_level(logging.ERROR, logger="uvicorn.error"):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            resp = await client.get("/api/v1/_test/boom")

    generated_rid = resp.headers["X-Request-ID"]
    assert re.fullmatch(r"[0-9a-f]{32}", generated_rid)
    assert resp.json()["request_id"] == generated_rid

    entries = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    error_entries = [e for e in entries if e.get("level") == "ERROR"]
    assert len(error_entries) == 1
    assert error_entries[0]["logger"] == "app.core.errors"
    assert error_entries[0]["request_id"] == generated_rid
    assert "secret-internal-db-failure" in str(error_entries[0]["exc"])
    assert [r for r in caplog.records if r.name == "uvicorn.error"] == []
    access_entries = [e for e in entries if e.get("logger") == "app.access"]
    assert len(access_entries) == 1
    assert access_entries[0]["status"] == 500
    assert access_entries[0]["route"] == "/api/v1/_test/boom"
    assert access_entries[0]["request_id"] == generated_rid


async def test_background_task_exception_logs_once_with_request_id(
    test_config: AppConfig,
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = _build_test_app(test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/boom-background")

    assert resp.status_code == 200
    rid = resp.headers["X-Request-ID"]
    entries = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    error_entries = [e for e in entries if e.get("level") == "ERROR"]
    assert len(error_entries) == 1
    assert error_entries[0]["logger"] == "app.core.errors"
    assert error_entries[0]["request_id"] == rid
    assert "background-job-failure" in str(error_entries[0]["exc"])


async def test_api_error_5xx_includes_request_id(test_config: AppConfig) -> None:
    app = _build_test_app(test_config)
    incoming_rid = "req-api-503-check-1"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get(
            "/api/v1/_test/api-503",
            headers={"X-Request-ID": incoming_rid},
        )

    assert resp.status_code == 503
    assert resp.headers.get("X-Request-ID") == incoming_rid
    assert resp.json() == {
        "error_code": "SERVICE_UNAVAILABLE",
        "message": "Maintenance window.",
        "request_id": incoming_rid,
    }


async def test_midstream_exception_logs_once_without_duplicate_fallback(
    test_config: AppConfig,
    capsys: pytest.CaptureFixture[str],
) -> None:
    app = _build_test_app(test_config)
    incoming_rid = "req-stream-500-1"

    with pytest.raises(RuntimeError, match="mid-stream-failure"):
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            await client.get(
                "/api/v1/_test/boom-stream",
                headers={"X-Request-ID": incoming_rid},
            )

    entries = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    error_entries = [e for e in entries if e.get("level") == "ERROR"]
    assert len(error_entries) == 1
    assert error_entries[0]["logger"] == "app.core.errors"
    assert error_entries[0]["request_id"] == incoming_rid
    assert "mid-stream-failure" in str(error_entries[0]["exc"])


async def test_fallback_exception_handler_logs_and_returns_request_id() -> None:
    from app.core.errors import register_exception_handlers
    from app.core.logging import configure_logging

    configure_logging("INFO")
    plain_app = FastAPI()
    register_exception_handlers(plain_app)

    @plain_app.get("/plain-boom")
    async def _plain_boom() -> None:
        raise RuntimeError("plain-app-boom")

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=plain_app, raise_app_exceptions=False),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/plain-boom")

    assert resp.status_code == 500
    body = resp.json()
    header_rid = resp.headers["X-Request-ID"]
    assert body == {
        "error_code": "SERVER_ERROR",
        "message": "Something went wrong. Please try again.",
        "request_id": header_rid,
    }
    assert re.fullmatch(r"[0-9a-f]{32}", header_rid)
