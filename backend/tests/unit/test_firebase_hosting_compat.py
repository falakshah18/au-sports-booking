"""Running behind Firebase Hosting rewrites to Cloud Run (#296).

Firebase Hosting forwards only the cookie named ``__session`` to Cloud Run and puts the real client
in ``X-Forwarded-For``. These tests pin the three adaptations:

* the session cookie is called ``__session``;
* with ``CSRF_COOKIE_FORWARDED=false`` the ``csrf_token`` cookie is not required (it never
  arrives), and the header token is checked against the session's ``jti`` alone;
* with ``TRUSTED_PROXY_HOPS=n`` the client IP for rate limits is the left-most of exactly ``n``
  ``X-Forwarded-For`` entries (Hosting replaces the browser's header, Cloud Run appends one), and
  the right-most (written by Cloud Run's front end) for any other count, so a direct call to the
  ``run.app`` URL with no header or with two or more forged entries is keyed on its own address
  (LP-01, 25 Dec 2026). One forged entry has Hosting's shape and still picks its key (residual
  risk, ADR-013).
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
from app.core.client_ip import edge_ip, forwarded_entries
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


# Firebase Hosting's egress address as Cloud Run's front end appends it (made up), and a caller.
HOSTING = "35.191.0.1"
CALLER = "198.51.100.66"


@pytest.mark.parametrize(
    ("hops", "forwarded_for", "expected"),
    [
        # Through Hosting: exactly two entries, "<client>, <Hosting>".
        (2, ["203.0.113.9, 35.191.0.1"], "203.0.113.9"),
        (2, ["2001:db8::1, 35.191.0.1"], "2001:db8::1"),
        (2, ["203.0.113.9, 2600:1900::1"], "203.0.113.9"),
        (2, ["2001:0db8:0000::0001, 35.191.0.1"], "2001:db8::1"),  # one spelling per client
        (2, ["  203.0.113.9 ,  35.191.0.1  "], "203.0.113.9"),
        # Several header lines are one list, in order.
        (2, ["203.0.113.9", "35.191.0.1"], "203.0.113.9"),
        # One trusted proxy (Cloud Run alone): its entry, whatever the caller put on the left.
        (1, ["203.0.113.9"], "203.0.113.9"),
        (1, ["198.51.100.1, 203.0.113.9"], "203.0.113.9"),
        (1, ["2001:db8::1"], "2001:db8::1"),
        (1, ["2001:0db8:0000::0001"], "2001:db8::1"),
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
        # A direct call to run.app with no header of its own: Cloud Run's one entry.
        pytest.param([CALLER], id="direct-no-header"),
        # Direct calls that wrote entries of their own: three or more in all.
        pytest.param([f"1.1.1.1, 2.2.2.2, {CALLER}"], id="direct-two-forged"),
        pytest.param([f"203.0.113.9, {HOSTING}, {CALLER}"], id="direct-forging-a-hosting-shape"),
        pytest.param(["1.1.1.1", f"203.0.113.9, {CALLER}"], id="direct-forged-header-lines"),
        pytest.param([f"2001:db8::7, 2001:db8::8, {CALLER}"], id="direct-forged-ipv6"),
        # A left entry that is not an address: never used.
        pytest.param([f"not-an-ip, {CALLER}"], id="junk-entry"),
        pytest.param([f"<script>, {CALLER}"], id="markup"),
        pytest.param([f", {CALLER}"], id="empty-entry"),
        pytest.param([f"203.0.113.9:443, {CALLER}"], id="with-port"),
        pytest.param([f"unknown, {CALLER}"], id="unknown-literal"),
    ],
)
def test_any_other_shape_keys_on_the_address_cloud_run_saw(forwarded_for: list[str]) -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    assert client_ip(_request("169.254.1.1", *forwarded_for), config) == CALLER


def test_an_ipv6_caller_is_keyed_on_its_own_address() -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    request = _request("169.254.1.1", "203.0.113.9, 10.0.0.1, 2001:0DB8::0042")
    assert client_ip(request, config) == "2001:db8::42"


@pytest.mark.parametrize(
    "forwarded_for",
    [
        pytest.param([], id="no-header"),
        pytest.param([""], id="empty-header"),
        pytest.param(["not-an-ip, also-not"], id="no-address-at-all"),
        pytest.param(["not-an-ip, 35.191.0.1:443"], id="right-most-with-port"),
    ],
)
def test_with_no_usable_address_it_falls_back_to_the_socket_peer(
    forwarded_for: list[str],
) -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    assert client_ip(_request("169.254.1.1", *forwarded_for), config) == "169.254.1.1"


@pytest.mark.parametrize(
    "client",
    [
        pytest.param("fe80::1%eth0", id="scope-id"),
        pytest.param('fe80::1%<script>alert("x")<script>', id="scope-id-markup"),
        pytest.param("2001:db8::1%" + "x" * 4000, id="scope-id-4000-chars"),
    ],
)
def test_an_address_with_a_scope_id_is_never_a_key(client: str) -> None:
    """``ipaddress`` accepts any text after ``%`` in an IPv6 address; a caller could put free
    text of any length into the key and the log that way (found while testing LP-01)."""
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    assert client_ip(_request("169.254.1.1", f"{client}, {CALLER}"), config) == CALLER
    assert client_ip(_request("169.254.1.1", f"1.1.1.1, 2.2.2.2, {client}"), config) == (
        "169.254.1.1"
    )
    assert client_ip(_request("169.254.1.1", client), config) == "169.254.1.1"
    assert edge_ip(forwarded_entries([f"203.0.113.9, {client}"]), 2) is None


def test_an_ipv4_mapped_address_is_keyed_as_the_ipv4_address() -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    mapped = client_ip(_request("169.254.1.1", f"::ffff:203.0.113.9, {HOSTING}"), config)
    plain = client_ip(_request("169.254.1.1", f"203.0.113.9, {HOSTING}"), config)
    assert mapped == plain == "203.0.113.9"


def test_a_direct_caller_cannot_pick_its_key_by_rotating_fake_entries() -> None:
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    shapes = [f"10.0.{i}.1, 10.0.{i}.2, {CALLER}" for i in range(50)] + [
        f"10.0.{i}.1, {HOSTING}, {CALLER}" for i in range(50)
    ]
    keys = {client_ip(_request("169.254.1.1", shape), config) for shape in shapes}
    assert keys == {CALLER}


def test_known_residual_a_direct_caller_forging_exactly_one_entry_picks_its_key() -> None:
    """Residual risk, accepted in ADR-013 (owner decision: only Cloud Armor or an external load
    balancer in front of Cloud Run closes it). ``"<forged>, <caller>"`` has exactly Hosting's
    shape, and every header can be forged, so the forged entry is the key: a fresh one each time,
    or another client's address. This test pins the behaviour so a change to it is deliberate."""
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    keys = {client_ip(_request("169.254.1.1", f"10.9.{i}.1, {CALLER}"), config) for i in range(5)}
    assert keys == {f"10.9.{i}.1" for i in range(5)}
    victim = client_ip(_request("169.254.1.1", f"203.0.113.50, {CALLER}"), config)
    assert victim == "203.0.113.50"


def test_no_key_is_shared_by_everyone_behind_hosting() -> None:
    """The rate limiter never keys on Hosting's egress address for a request in Hosting's shape:
    that address is shared by many or all users, and a counter on it could be filled by a few
    attackers to lock everyone out (the edge counter tried on 25 Dec 2026 and removed)."""
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    keys = {
        client_ip(_request("169.254.1.1", f"203.0.{i // 250}.{i % 250 + 1}, {HOSTING}"), config)
        for i in range(1000)
    }
    assert len(keys) == 1000
    assert HOSTING not in keys


def test_two_clients_behind_the_same_proxy_get_separate_keys() -> None:
    """Two different clients behind the same proxy get separate keys (8 AM rush, #102)."""
    config = make_test_config(TRUSTED_PROXY_HOPS=2)
    a = client_ip(_request("169.254.1.1", "203.0.113.1, 35.191.0.1"), config)
    b = client_ip(_request("169.254.1.1", "203.0.113.2, 35.191.0.1"), config)
    assert a != b


def test_the_logged_edge_address_is_the_right_most_entry_or_nothing() -> None:
    """``edge_ip`` is only logged (``app.access``), never counted."""
    assert edge_ip(forwarded_entries(["203.0.113.9, 2600:1900::0001"]), 2) == "2600:1900::1"
    assert edge_ip(forwarded_entries([]), 2) is None
    assert edge_ip(forwarded_entries(["203.0.113.9, junk"]), 2) is None
    # No trusted proxies (nginx): no edge, whatever the header says.
    assert edge_ip(forwarded_entries(["203.0.113.9"]), 0) is None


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
