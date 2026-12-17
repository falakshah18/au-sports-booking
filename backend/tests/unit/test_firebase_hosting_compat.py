"""Running behind Firebase Hosting rewrites to Cloud Run (#296).

Firebase Hosting forwards only the cookie named ``__session`` to Cloud Run and puts the real client
in ``X-Forwarded-For``. These tests pin the three adaptations:

* the session cookie is called ``__session``;
* with ``CSRF_COOKIE_FORWARDED=false`` the ``csrf_token`` cookie is not required (it never
  arrives), and the header token is checked against the session's ``jti`` alone;
* with ``TRUSTED_PROXY_HOPS=n`` the client IP for rate limits is the n-th ``X-Forwarded-For``
  entry from the right (the one a trusted proxy wrote), never one the client chose.
"""

from uuid import uuid4

import pytest
from pydantic import ValidationError
from starlette.requests import Request

from app.auth.session import (
    CSRF_COOKIE,
    SESSION_COOKIE,
    create_session_token,
    new_csrf_token,
)
from app.core.config import AppConfig
from app.core.rate_limit import client_ip
from tests.conftest import make_prod_config, make_test_config
from tests.unit.test_csrf import (
    ALLOWED_ORIGIN,
    MUTATE_PATH,
    _assert_csrf_failed,
    _client,
    _make_app,
)

# --- Session cookie name ----------------------------------------------------------------------


def test_session_cookie_is_the_one_firebase_hosting_forwards() -> None:
    assert SESSION_COOKIE == "__session"


# --- CSRF without the double-submit cookie ----------------------------------------------------


def _header_only_config() -> AppConfig:
    return make_test_config(CSRF_COOKIE_FORWARDED=False)


def _session_only(config: AppConfig) -> tuple[dict[str, str], str, str]:
    token, jti = create_session_token(uuid4(), config)
    return {SESSION_COOKIE: token}, new_csrf_token(jti, config), jti


def test_csrf_cookie_forwarded_defaults_to_true() -> None:
    assert make_test_config().CSRF_COOKIE_FORWARDED is True


async def test_default_still_requires_the_csrf_cookie() -> None:
    config = make_test_config()
    cookies, csrf, _ = _session_only(config)
    async with _client(_make_app(config), cookies) as client:
        resp = await client.post(
            MUTATE_PATH, headers={"Origin": ALLOWED_ORIGIN, "X-CSRF-Token": csrf}
        )
    _assert_csrf_failed(resp)


async def test_header_token_alone_passes_when_cookie_is_not_forwarded() -> None:
    config = _header_only_config()
    calls: list[str] = []
    cookies, csrf, _ = _session_only(config)
    async with _client(_make_app(config, calls), cookies) as client:
        resp = await client.post(
            MUTATE_PATH, headers={"Origin": ALLOWED_ORIGIN, "X-CSRF-Token": csrf}
        )
    assert resp.status_code == 200
    assert calls == ["mutate"]


@pytest.mark.parametrize(
    "token",
    [
        pytest.param(None, id="no-header"),
        pytest.param(b"", id="empty-header"),
        pytest.param(b"garbage", id="garbage"),
        pytest.param(b"a.b", id="unsigned"),
        pytest.param("\u00fc.\u00fc".encode("latin-1"), id="non-ascii"),
        pytest.param(b"x" * 5000, id="huge"),
    ],
)
async def test_header_only_mode_refuses_missing_or_forged_tokens(token: bytes | None) -> None:
    config = _header_only_config()
    calls: list[str] = []
    cookies, _, _ = _session_only(config)
    headers = [(b"Origin", ALLOWED_ORIGIN.encode())]
    if token is not None:
        headers.append((b"X-CSRF-Token", token))
    async with _client(_make_app(config, calls), cookies) as client:
        resp = await client.post(MUTATE_PATH, headers=headers)
    _assert_csrf_failed(resp)
    assert calls == []


async def test_header_only_mode_refuses_a_token_from_another_session() -> None:
    config = _header_only_config()
    cookies, _, _ = _session_only(config)
    _, other_csrf, _ = _session_only(config)  # a token the attacker got for their own session
    async with _client(_make_app(config), cookies) as client:
        resp = await client.post(
            MUTATE_PATH, headers={"Origin": ALLOWED_ORIGIN, "X-CSRF-Token": other_csrf}
        )
    _assert_csrf_failed(resp)


async def test_header_only_mode_refuses_two_token_headers() -> None:
    config = _header_only_config()
    cookies, csrf, _ = _session_only(config)
    async with _client(_make_app(config), cookies) as client:
        resp = await client.post(
            MUTATE_PATH,
            headers=[("Origin", ALLOWED_ORIGIN), ("X-CSRF-Token", csrf), ("X-CSRF-Token", csrf)],
        )
    _assert_csrf_failed(resp)


async def test_header_only_mode_still_checks_a_cookie_that_does_arrive() -> None:
    # Defence in depth: if a csrf_token cookie reaches the api after all, it must still match.
    config = _header_only_config()
    cookies, csrf, jti = _session_only(config)
    cookies[CSRF_COOKIE] = new_csrf_token(jti, config)  # valid for the session, different value
    async with _client(_make_app(config), cookies) as client:
        resp = await client.post(
            MUTATE_PATH, headers={"Origin": ALLOWED_ORIGIN, "X-CSRF-Token": csrf}
        )
    _assert_csrf_failed(resp)


async def test_header_only_mode_still_refuses_a_foreign_origin() -> None:
    config = _header_only_config()
    cookies, csrf, _ = _session_only(config)
    async with _client(_make_app(config), cookies) as client:
        resp = await client.post(
            MUTATE_PATH, headers={"Origin": "https://evil.example", "X-CSRF-Token": csrf}
        )
    _assert_csrf_failed(resp)


async def test_header_only_mode_refuses_after_the_cookie_jar_mixes_sessions() -> None:
    # A token minted for session A sent with session B's cookie.
    config = _header_only_config()
    cookies_a, csrf_a, _ = _session_only(config)
    cookies_b, _, _ = _session_only(config)
    async with _client(_make_app(config), cookies_b) as client:
        resp = await client.post(
            MUTATE_PATH, headers={"Origin": ALLOWED_ORIGIN, "X-CSRF-Token": csrf_a}
        )
    _assert_csrf_failed(resp)
    assert cookies_a != cookies_b


# --- Client IP behind trusted proxies ---------------------------------------------------------


def _request(peer: str | None, *forwarded_for: str) -> Request:
    headers = [(b"x-forwarded-for", value.encode("latin-1")) for value in forwarded_for]
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/",
        "headers": headers,
        "client": (peer, 1234) if peer is not None else None,
    }
    return Request(scope)


def test_trusted_proxy_hops_defaults_to_zero() -> None:
    assert make_test_config().TRUSTED_PROXY_HOPS == 0


@pytest.mark.parametrize("hops", [-1, 6])
def test_trusted_proxy_hops_is_bounded(hops: int) -> None:
    with pytest.raises(ValidationError):
        make_test_config(TRUSTED_PROXY_HOPS=hops)


def test_zero_hops_uses_the_socket_peer_and_ignores_the_header() -> None:
    config = make_test_config()
    assert client_ip(_request("10.0.0.1", "203.0.113.9"), config) == "10.0.0.1"


def test_no_peer_and_no_hops_is_unknown() -> None:
    assert client_ip(_request(None), make_test_config()) == "unknown"


@pytest.mark.parametrize(
    ("hops", "forwarded_for", "expected"),
    [
        (1, ["203.0.113.9"], "203.0.113.9"),
        (1, ["198.51.100.1, 203.0.113.9"], "203.0.113.9"),
        (2, ["203.0.113.9, 35.191.0.1"], "203.0.113.9"),
        # The client prepends fake entries: they are left of the trusted ones and never chosen.
        (2, ["1.1.1.1, 2.2.2.2, 203.0.113.9, 35.191.0.1"], "203.0.113.9"),
        # Several header lines are one list, in order.
        (2, ["1.1.1.1", "203.0.113.9, 35.191.0.1"], "203.0.113.9"),
        (1, ["2001:db8::1"], "2001:db8::1"),
        (1, ["2001:0db8:0000::0001"], "2001:db8::1"),  # normalised, so one client = one key
        (1, ["  203.0.113.9  "], "203.0.113.9"),
    ],
)
def test_hops_pick_the_entry_a_trusted_proxy_wrote(
    hops: int, forwarded_for: list[str], expected: str
) -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=hops)
    assert client_ip(_request("169.254.1.1", *forwarded_for), config) == expected


@pytest.mark.parametrize(
    "forwarded_for",
    [
        pytest.param([], id="no-header"),
        pytest.param(["203.0.113.9"], id="too-few-entries"),  # did not come through both proxies
        pytest.param(["not-an-ip, 35.191.0.1"], id="junk-entry"),
        pytest.param(["<script>, 35.191.0.1"], id="markup"),
        pytest.param([", 35.191.0.1"], id="empty-entry"),
        pytest.param(["203.0.113.9:443, 35.191.0.1"], id="with-port"),
        pytest.param(["unknown, 35.191.0.1"], id="unknown-literal"),
    ],
)
def test_hops_fall_back_to_the_socket_peer_when_the_header_is_unusable(
    forwarded_for: list[str],
) -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    assert client_ip(_request("169.254.1.1", *forwarded_for), config) == "169.254.1.1"


def test_a_client_cannot_pick_its_rate_limit_key_by_rotating_fake_entries() -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    keys = {
        client_ip(_request("169.254.1.1", f"10.0.0.{i}, 203.0.113.9, 35.191.0.1"), config)
        for i in range(50)
    }
    assert keys == {"203.0.113.9"}


def test_two_clients_behind_the_same_proxy_get_separate_keys() -> None:
    """Two different clients behind the same proxy get separate keys (8 AM rush, #102)."""
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    a = client_ip(_request("169.254.1.1", "203.0.113.1, 35.191.0.1"), config)
    b = client_ip(_request("169.254.1.1", "203.0.113.2, 35.191.0.1"), config)
    assert a != b


# --- Start-up guard on Cloud Run --------------------------------------------------------------


def test_production_on_cloud_run_refuses_zero_proxy_hops() -> None:
    # Cloud Run sets K_SERVICE. With no hops, every student shares the proxy's address and one
    # rate limit: the app must not start like that.
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(K_SERVICE="api", TRUSTED_PROXY_HOPS=0, CSRF_COOKIE_FORWARDED=False)
    assert "TRUSTED_PROXY_HOPS" in str(exc_info.value)


def test_production_on_cloud_run_refuses_the_forwarded_csrf_cookie_setting() -> None:
    # Firebase Hosting never forwards csrf_token: with the default, every mutation would get 403.
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(K_SERVICE="api", TRUSTED_PROXY_HOPS=2, CSRF_COOKIE_FORWARDED=True)
    assert "CSRF_COOKIE_FORWARDED" in str(exc_info.value)


def test_production_on_cloud_run_with_both_settings_starts() -> None:
    cfg = make_prod_config(K_SERVICE="api", TRUSTED_PROXY_HOPS=2, CSRF_COOKIE_FORWARDED=False)
    assert cfg.TRUSTED_PROXY_HOPS == 2


def test_production_behind_nginx_keeps_the_old_defaults() -> None:
    cfg = make_prod_config()
    assert cfg.K_SERVICE is None
    assert cfg.TRUSTED_PROXY_HOPS == 0
    assert cfg.CSRF_COOKIE_FORWARDED is True
