"""nginx flood guard and client-IP forwarding (#30, decisions B4, F9 and G38), read from the files.

The per-IP values are #30's table, generous because students share one campus IP: ``api`` 100 r/s
burst 200 and the ID card upload 5 r/s burst 10. Every 429 is the standard JSON envelope. The API
trusts X-Forwarded-For only because nginx overwrites it with the socket peer and nothing else can
reach the api port.
"""

import re
from pathlib import Path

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


def test_only_nginx_can_reach_the_api_that_trusts_forwarded_headers() -> None:
    dockerfile = (ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    assert '"--proxy-headers", "--forwarded-allow-ips", "*"' in dockerfile
    compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")
    assert _services_with_ports(compose) == {"nginx"}
    # The development override publishes the api port on 127.0.0.1, but without trusting any
    # forwarded header (no --proxy-headers), so a direct caller cannot pick its address.
    override = (ROOT / "docker-compose.override.yml").read_text(encoding="utf-8")
    assert "api" in _services_with_ports(override)
    assert "--proxy-headers" not in override
