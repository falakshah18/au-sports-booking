"""Unit tests for pure ASGI RequestIdMiddleware."""

import re

import httpx
import pytest

from app.core.config import AppConfig
from app.core.request_id import get_request_id, resolve_request_id
from app.main import create_app

_UUID4_HEX_RE = re.compile(r"^[0-9a-f]{32}$")


@pytest.mark.parametrize("bad_id", ["bad\r\ninjection-1234", "valid-looking-id\n", None])
def test_resolve_request_id_rejects_control_characters_and_missing(bad_id: str | None) -> None:
    # httpx refuses to send CR/LF in headers, so header-injection values are checked directly.
    generated = resolve_request_id(bad_id)
    assert generated != bad_id
    assert _UUID4_HEX_RE.fullmatch(generated)


async def test_generated_request_id_on_success_without_incoming_header(
    test_config: AppConfig,
) -> None:
    app = create_app(test_config)

    @app.get("/api/v1/_test/ok")
    async def _ok() -> dict[str, bool]:
        return {"ok": True}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        first = await client.get("/api/v1/_test/ok")
        second = await client.get("/api/v1/_test/ok")

    assert first.status_code == 200
    assert _UUID4_HEX_RE.fullmatch(first.headers["X-Request-ID"])
    assert first.headers["X-Request-ID"] != second.headers["X-Request-ID"]


async def test_valid_incoming_request_id_is_echoed_and_available_in_context(
    test_config: AppConfig,
) -> None:
    app = create_app(test_config)

    @app.get("/api/v1/_test/rid")
    async def _rid() -> dict[str, str | None]:
        return {"rid": get_request_id()}

    valid_id = "nginx-req_01.abcdef"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/rid", headers={"X-Request-ID": valid_id})

    assert resp.status_code == 200
    assert resp.headers.get("X-Request-ID") == valid_id
    assert resp.json() == {"rid": valid_id}
    assert get_request_id() is None


@pytest.mark.parametrize(
    "bad_id",
    [
        "../../etc",
        "short",
        "a" * 200,
        "has space 12345",
        "a" * 65,
        "",
    ],
)
async def test_invalid_incoming_request_id_is_replaced(
    bad_id: str,
    test_config: AppConfig,
) -> None:
    app = create_app(test_config)

    @app.get("/api/v1/_test/ping")
    async def _ping() -> dict[str, bool]:
        return {"ok": True}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/ping", headers={"X-Request-ID": bad_id})

    assert resp.status_code == 200
    returned = resp.headers.get("X-Request-ID")
    assert returned is not None
    assert returned != bad_id
    assert _UUID4_HEX_RE.fullmatch(returned)
