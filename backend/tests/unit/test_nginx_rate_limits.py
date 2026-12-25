"""nginx flood guard and client-IP forwarding (#30, decisions B4, F9 and G38), read from the files.

The per-IP values are #30's table, generous because students share one campus IP: ``api`` 100 r/s
burst 200 and the ID card upload 5 r/s burst 10. Every 429 is the standard JSON envelope. The API
trusts X-Forwarded-For only because nginx overwrites it with the socket peer and nothing else can
reach the api port.
"""

import json
import re
from pathlib import Path
from typing import Any

import httpx
import pytest
import uvicorn
from uvicorn.main import main as uvicorn_cli
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

ROOT = Path(__file__).resolve().parents[3]
NGINX_CONF = (ROOT / "deploy" / "nginx" / "nginx.conf").read_text(encoding="utf-8")
SITE_CONF = (ROOT / "deploy" / "nginx" / "conf.d" / "default.conf").read_text(encoding="utf-8")
API_HEADERS_INC = (ROOT / "deploy" / "nginx" / "conf.d" / "api-security-headers.inc").read_text(
    encoding="utf-8"
)


def _location(prefix: str) -> str:
    """The body of the ``location`` block that starts with ``prefix`` (up to its closing line)."""
    match = re.search(re.escape(prefix) + r" \{\n(?P<body>.*?)\n    \}\n", SITE_CONF, re.S)
    assert match, f"no location {prefix!r} in default.conf"
    return match.group("body")


def _directives(text: str) -> list[str]:
    lines = (line.split("#", 1)[0].strip() for line in text.splitlines())
    return [" ".join(line.rstrip(";").split()) for line in lines if line]


def test_zones_follow_issue_30s_table() -> None:
    directives = _directives(NGINX_CONF)
    assert "limit_req_zone $binary_remote_addr zone=api:10m rate=100r/s" in directives
    assert "limit_req_zone $binary_remote_addr zone=upload:10m rate=5r/s" in directives
    assert "limit_req_status 429" in directives
    assert len([d for d in directives if d.startswith("limit_req_zone ")]) == 2


def test_each_api_location_uses_its_zone_and_burst() -> None:
    assert "limit_req zone=upload burst=10 nodelay" in _directives(
        _location("location = /api/v1/me/onboarding")
    )
    assert "limit_req zone=api burst=200 nodelay" in _directives(_location("location ^~ /api/"))


def test_every_429_from_nginx_is_the_json_envelope() -> None:
    assert "error_page 429 = @rate_limited" in _directives(SITE_CONF.split("location", 1)[0])
    assert "error_page 429 = @rate_limited" in _directives(
        _location("location = /api/v1/me/onboarding")
    )
    body = _directives(_location("location @rate_limited"))
    assert "default_type application/json" in body
    # Since #245 the no-store header comes with the API security headers include.
    if 'add_header Cache-Control "no-store" always' not in body:
        assert "include /etc/nginx/conf.d/api-security-headers.inc" in body
        assert 'add_header Cache-Control "no-store" always' in _directives(API_HEADERS_INC)
    assert (
        'return 429 \'{"error_code":"RATE_LIMITED",'
        '"message":"Too many requests. Please slow down."}\''
    ) in body


def test_every_proxy_location_overwrites_x_forwarded_for_with_the_socket_peer() -> None:
    proxies = [
        _location("location = /api/v1/me/onboarding"),
        _location("location ^~ /api/"),
        # Invite friends link previews (ADR-018), answered by the API.
        _location("location = /invite"),
        _location("location ^~ /invite/"),
    ]
    assert SITE_CONF.count("proxy_pass ") == len(proxies)
    for body in proxies:
        directives = _directives(body)
        assert "proxy_set_header X-Forwarded-For $remote_addr" in directives
        assert "$proxy_add_x_forwarded_for" not in body
        assert "real_ip_header" not in body


def _services_with_ports(compose: str) -> set[str]:
    """Top-level services (two-space indent) that have a ``ports:`` key (four-space indent)."""
    published: set[str] = set()
    service = None
    in_services = False
    for line in compose.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if not line.startswith(" "):
            in_services = line.startswith("services:")
            continue
        if in_services and re.fullmatch(r"  [a-z][a-z0-9_-]*:\s*", line):
            service = line.strip().rstrip(":")
        elif in_services and service and re.fullmatch(r"    ports:\s*", line):
            published.add(service)
    return published


def _image_command() -> list[str]:
    """The backend image's default command (the Dockerfile's JSON ``CMD``)."""
    dockerfile = (ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    match = re.search(r"^CMD (\[.*\])$", dockerfile, re.M)
    assert match, "no JSON CMD in backend/Dockerfile"
    command: list[str] = json.loads(match.group(1))
    return command


def test_the_image_does_not_trust_every_proxy_by_default() -> None:
    """H-05 (25 Dec 2026): the default command used --forwarded-allow-ips "*", so anyone running
    the image directly got a client address any caller could write."""
    command = _image_command()
    assert command[:2] == ["uvicorn", "app.main:app"]
    assert "--forwarded-allow-ips" not in command
    assert "*" not in command
    assert not any(arg.startswith("--forwarded-allow-ips=") for arg in command)


async def test_the_image_default_ignores_a_forwarded_header_from_a_direct_caller(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Uvicorn parses the image's own command: with no allow list it trusts loopback only, so a
    caller on the network keeps its real address whatever X-Forwarded-For it sends."""
    monkeypatch.delenv("FORWARDED_ALLOW_IPS", raising=False)
    params = uvicorn_cli.make_context("uvicorn", _image_command()[1:]).params
    config = uvicorn.Config(
        "app.main:app",
        proxy_headers=params["proxy_headers"],
        forwarded_allow_ips=params["forwarded_allow_ips"],
    )
    assert set(str(config.forwarded_allow_ips).split(",")) <= {"127.0.0.1", "::1"}  # loopback
    seen: list[object] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        seen.append(scope["client"])
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    guarded: Any = ProxyHeadersMiddleware(app, trusted_hosts=config.forwarded_allow_ips)
    for peer, expected in [("203.0.113.5", "203.0.113.5"), ("127.0.0.1", "198.51.100.9")]:
        transport = httpx.ASGITransport(app=guarded, client=(peer, 4000))
        async with httpx.AsyncClient(transport=transport, base_url="http://api") as client:
            await client.get("/", headers={"X-Forwarded-For": "198.51.100.9"})
        assert seen[-1][0] == expected  # type: ignore[index]


def _compose_api_command(compose: str) -> list[str] | None:
    """The base compose file's ``api`` command (a flow sequence of JSON strings), or None."""
    match = re.search(r"^  api:\n(?P<body>(?:    .*\n|\s*\n)*)", compose, re.M)
    assert match, "no api service"
    command = re.search(r"^    command:\s*\n?(?P<seq>\s*\[.*?\])", match.group("body"), re.M | re.S)
    if command is None:
        return None
    parsed: list[str] = json.loads(" ".join(command.group("seq").split()).replace(", ]", "]"))
    return parsed


async def test_the_compose_api_behind_nginx_trusts_nginxs_forwarded_header() -> None:
    """The image trusts loopback only (H-05), so the Compose api names its proxy itself; without
    it every per-IP key and access-log client_ip would be nginx's address. The e2e file must not
    replace the command (it inherits this one)."""
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    command = _compose_api_command(compose)
    assert command is not None
    assert command[:2] == ["uvicorn", "app.main:app"]
    params = uvicorn_cli.make_context("uvicorn", command[1:]).params
    assert params["proxy_headers"] is True
    assert params["forwarded_allow_ips"] == "*"
    assert "--no-access-log" in command
    e2e = (ROOT / "docker-compose.e2e.yml").read_text(encoding="utf-8")
    assert _compose_api_command(e2e) is None

    seen: list[object] = []

    async def app(scope: Any, receive: Any, send: Any) -> None:
        seen.append(scope["client"])
        await send({"type": "http.response.start", "status": 204, "headers": []})
        await send({"type": "http.response.body", "body": b""})

    behind_nginx: Any = ProxyHeadersMiddleware(app, trusted_hosts=params["forwarded_allow_ips"])
    transport = httpx.ASGITransport(app=behind_nginx, client=("172.18.0.5", 4000))
    async with httpx.AsyncClient(transport=transport, base_url="http://api") as client:
        await client.get("/", headers={"X-Forwarded-For": "198.51.100.9"})
    assert seen[-1][0] == "198.51.100.9"  # type: ignore[index]


def test_only_nginx_can_reach_the_api_that_trusts_forwarded_headers() -> None:
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    assert _services_with_ports(compose) == {"nginx"}
    # The development override publishes the api port on 127.0.0.1, but without trusting any
    # forwarded header (no --proxy-headers), so a direct caller cannot pick its address.
    override = (ROOT / "docker-compose.override.yml").read_text(encoding="utf-8")
    assert "api" in _services_with_ports(override)
    assert "--proxy-headers" not in override
