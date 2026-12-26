"""An address nginx cannot decode gets the app's page, not nginx's bare 400 (F-10, 25 Dec 2026).

A cross-browser tester opened ``/%E0%A4%A`` (an incomplete %-escape) on the local Docker stack and
got nginx's own "400 Bad Request" page, without the security headers. nginx refuses such a request
before it chooses a location, so only a server-level ``error_page`` can answer it; it answers with
``/index.html`` (the SPA's headers and its style nonce, status kept at 400), where the app shows
"We can't find that page". ``deploy/nginx/check-headers.sh`` checks the same on a running nginx
(CI runs it against the real config); these tests pin the config itself.

Production is Firebase Hosting, which has no nginx and no setting for a 400 page
(``firebase.json`` can only name a 404 page), so this is about the local and E2E stacks.
"""

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
SITE_CONF = (ROOT / "deploy" / "nginx" / "conf.d" / "default.conf").read_text(encoding="utf-8")
NGINX_DIR = ROOT / "deploy" / "nginx"


def _directives(text: str) -> list[str]:
    lines = (line.split("#", 1)[0].strip() for line in text.splitlines())
    return [" ".join(line.rstrip(";").split()) for line in lines if line]


def _location(prefix: str) -> list[str]:
    match = re.search(re.escape(prefix) + r" \{\n(?P<body>.*?)\n    \}\n", SITE_CONF, re.S)
    assert match, f"no location {prefix!r} in default.conf"
    return _directives(match.group("body"))


def test_a_malformed_address_is_answered_with_the_apps_page_at_server_level() -> None:
    server_level = _directives(SITE_CONF.split("location", 1)[0])
    # Without "=": the answer keeps its 400 status (an honest code for a bad address).
    assert "error_page 400 /index.html" in server_level
    assert not any(d.startswith("error_page 400 =") for d in server_level)


def test_the_page_it_answers_with_carries_the_spa_headers_and_the_nonce() -> None:
    index = _location("location = /index.html")
    assert "include /etc/nginx/conf.d/security-headers.inc" in index
    assert 'sub_filter "__CSP_NONCE__" $request_id' in index


def test_the_apis_own_400_answers_are_never_replaced() -> None:
    """FastAPI's 400s (VALIDATION_ERROR and friends) reach the app as JSON."""
    confs = [p for p in NGINX_DIR.rglob("*") if p.is_file() and p.suffix in {".conf", ".inc"}]
    assert len(confs) >= 4
    for conf in confs:
        directives = _directives(conf.read_text(encoding="utf-8"))
        assert not any(d.startswith("proxy_intercept_errors") for d in directives), conf.name
