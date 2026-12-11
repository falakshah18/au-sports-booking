"""Unit tests for pure ASGI RequestIdMiddleware."""

import re

import httpx
import pytest

from app.core.config import AppConfig
from app.core.request_id import get_request_id
from app.main import create_app

_UUID4_HEX_RE = re.compile(r"^[0-9a-f]{32}$")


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
        "bad\r\ninjection",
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

    headers = {"X-Request-ID": bad_id} if "\r" not in bad_id else {}
    if "\r" in bad_id:
        from app.core.request_id import resolve_request_id

        generated = resolve_request_id(bad_id)
        assert generated != bad_id
        assert _UUID4_HEX_RE.fullmatch(generated)
        return

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get("/api/v1/_test/ping", headers=headers)

    assert resp.status_code == 200
    returned = resp.headers.get("X-Request-ID")
    assert returned is not None
    assert returned != bad_id
    assert _UUID4_HEX_RE.fullmatch(returned)
