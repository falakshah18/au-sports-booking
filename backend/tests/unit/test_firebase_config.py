"""firebase.json keeps the SPA's nginx protections when served by Firebase Hosting (#296).

The nginx config stays the reference for the Docker Compose stack. These tests make sure the
Hosting config can't drift from it: same security headers, a CSP that differs only where a
static host must (no per-response nonce), and ``/api/**`` sent to Cloud Run before the SPA
fallback can swallow it.
"""

import json
import re
from pathlib import Path
from typing import Any

import pytest

REPO = Path(__file__).resolve().parents[3]
FIREBASE_JSON = REPO / "firebase.json"
NGINX_SPA_HEADERS = REPO / "deploy" / "nginx" / "conf.d" / "security-headers.inc"


def _hosting() -> dict[str, Any]:
    data = json.loads(FIREBASE_JSON.read_text(encoding="utf-8"))
    hosting: dict[str, Any] = data["hosting"]
    return hosting


def _headers_for(source: str) -> dict[str, str]:
    for block in _hosting()["headers"]:
        if block["source"] == source:
            return {h["key"]: h["value"] for h in block["headers"]}
    raise AssertionError(f"no headers block for {source!r}")


def _nginx_spa_headers() -> dict[str, str]:
    found: dict[str, str] = {}
    pattern = re.compile(r'^add_header\s+(\S+)\s+(?:"([^"]*)"|(\S+))\s+always;', re.M)
    for name, quoted, bare in pattern.findall(NGINX_SPA_HEADERS.read_text(encoding="utf-8")):
        found[name] = quoted or bare
    return found


def test_project_is_sportsbooking_ahduni() -> None:
    rc = json.loads((REPO / ".firebaserc").read_text(encoding="utf-8"))
    assert rc["projects"]["default"] == "sportsbooking-ahduni"


def test_serves_the_vite_build_and_never_the_msw_worker() -> None:
    hosting = _hosting()
    assert hosting["public"] == "frontend/dist"
    assert "mockServiceWorker.js" in hosting["ignore"]


def test_api_goes_to_cloud_run_before_the_spa_fallback() -> None:
    rewrites = _hosting()["rewrites"]
    assert rewrites[0] == {
        "source": "/api/**",
        "run": {"serviceId": "api", "region": "asia-south1", "pinTag": False},
    }
    # Only paths without a dot fall back to the app: a missing /assets/x.js, /sw.js, /.env or
    # /firebase.json is a real 404, never the app's HTML with 200 (which a browser or the service
    # worker could keep under a script's name after a release). App routes have no dots.
    assert rewrites[-1] == {"source": "**/!(*.*)", "destination": "/index.html"}
    assert len(rewrites) == 4


def test_invite_links_go_to_cloud_run_before_the_spa_fallback() -> None:
    # The Invite friends link and its preview picture are the API's (ADR-018), never the SPA's
    # index.html: link crawlers read the og: tags the API writes.
    rewrites = _hosting()["rewrites"]
    run = {"serviceId": "api", "region": "asia-south1", "pinTag": False}
    assert rewrites[1:3] == [
        {"source": "/invite", "run": run},
        {"source": "/invite/**", "run": run},
    ]


def test_invite_answers_get_the_apis_own_cache_and_csp() -> None:
    # Hosting replaces what Cloud Run sends: these blocks must say what app/api/invite.py says.
    from app.api import invite

    page = _headers_for("/invite")
    assert page["Cache-Control"] == invite.PAGE_CACHE == "public, max-age=3600"
    assert page["Content-Security-Policy"] == invite.PAGE_CSP
    assert "script-src" not in page["Content-Security-Policy"]
    picture = _headers_for("/invite/**")
    assert picture["Cache-Control"] == invite.CARD_CACHE == "public, max-age=86400"
    assert picture["Content-Security-Policy"] == "default-src 'none'; frame-ancestors 'none'"
    assert picture["Cross-Origin-Resource-Policy"] == "cross-origin"
    blocks = [block["source"] for block in _hosting()["headers"]]
    assert blocks.index("/invite") > blocks.index("**")
    assert blocks.index("/invite/**") > blocks.index("**")


def test_spa_headers_match_nginx_except_the_csp_nonce() -> None:
    nginx = _nginx_spa_headers()
    hosting = _headers_for("**")
    for name, value in nginx.items():
        if name in ("Content-Security-Policy", "Strict-Transport-Security"):
            continue
        assert hosting[name] == value, name

    nginx_csp = nginx["Content-Security-Policy"].replace("$csp_upgrade", "")
    expected = nginx_csp.replace("'nonce-$request_id'", "'unsafe-inline'")
    assert hosting["Content-Security-Policy"] == expected + "; upgrade-insecure-requests"


@pytest.mark.parametrize(
    "directive",
    [
        "script-src 'self' https://accounts.google.com/gsi/client;",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "base-uri 'self'",
        "form-action 'self'",
    ],
)
def test_csp_keeps_the_strict_directives(directive: str) -> None:
    assert directive in _headers_for("**")["Content-Security-Policy"]


def test_unsafe_inline_is_only_for_styles() -> None:
    csp = _headers_for("**")["Content-Security-Policy"]
    for directive in csp.split(";"):
        if "'unsafe-inline'" in directive or "'unsafe-eval'" in directive:
            assert directive.strip().split()[0] in ("style-src", "style-src-attr"), directive
    assert "'unsafe-eval'" not in csp
    assert "nonce-" not in csp  # a fixed nonce on a static host would be worse than none


def test_hsts_is_on() -> None:
    assert _headers_for("**")["Strict-Transport-Security"].startswith("max-age=31536000")


def test_pages_revalidate_and_hashed_assets_are_immutable() -> None:
    assert _headers_for("**")["Cache-Control"] == "no-cache"
    assert _headers_for("/assets/**")["Cache-Control"] == "public, max-age=31536000, immutable"


def test_the_service_worker_is_never_cached_by_the_browser() -> None:
    # A worker the browser keeps for a day would hide every new release for a day (ADR-015).
    assert _headers_for("/sw.js")["Cache-Control"] == "no-cache"
    assert (REPO / "frontend" / "src" / "pwa" / "sw.js").is_file()


def test_api_answers_keep_the_apis_own_no_store_and_strict_csp() -> None:
    # Hosting headers replace what Cloud Run sends, and the catch-all `**` block (the app's
    # page headers, Cache-Control: no-cache) also matches /api/**. A later /api/** block puts back
    # what the API itself sends: personal JSON is never stored by the browser, and its CSP is
    # default-src 'none' (security_headers.py).
    blocks = [block["source"] for block in _hosting()["headers"]]
    assert blocks[-1] == "/api/**", "the /api/** block must come last so it wins"
    api = _headers_for("/api/**")
    assert api["Cache-Control"] == "no-store"
    assert api["Content-Security-Policy"] == "default-src 'none'; frame-ancestors 'none'"


def test_no_route_of_the_app_has_a_dot() -> None:
    # The fallback rewrite skips dotted paths; a route with a dot would be a 404 on Hosting.
    router = (REPO / "frontend" / "src" / "router.tsx").read_text(encoding="utf-8")
    paths = re.findall(r"path:\s*['\"]([^'\"]+)['\"]", router)
    assert paths
    assert [p for p in paths if "." in p] == []
