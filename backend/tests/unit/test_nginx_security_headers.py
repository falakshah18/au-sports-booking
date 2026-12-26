"""The nginx security headers (#31), read from deploy/nginx without running nginx.

`deploy/nginx/check-headers.sh` checks the same headers on a running nginx (CI runs it against
the real config); these tests pin the config itself so a new location, a header edit or a missing
COPY in the Dockerfile fails here first.
"""

import re
from dataclasses import dataclass, field
from pathlib import Path

import pytest

from app.middleware.security_headers import FRAME_OPTIONS, HSTS, SECURITY_HEADERS

REPO_ROOT = Path(__file__).resolve().parents[3]
NGINX_DIR = REPO_ROOT / "deploy" / "nginx"
CONF_D = NGINX_DIR / "conf.d"
SPA_INC = "/etc/nginx/conf.d/security-headers.inc"
API_INC = "/etc/nginx/conf.d/api-security-headers.inc"
SECURITY_MD = REPO_ROOT / "docs" / "04-engineering" / "security.md"

GOOGLE_GSI = "https://accounts.google.com/gsi/"

EXPECTED_CSP = {
    "default-src": ["'self'"],
    "script-src": ["'self'", "https://accounts.google.com/gsi/client"],
    # Google's script copies its own nonce onto the <style> it injects (seen in a browser, #31
    # audit); the nonce is nginx's random $request_id, new on every response.
    "style-src": ["'self'", "'nonce-$request_id'", "https://accounts.google.com/gsi/style"],
    # Google's button puts a style attribute on its logo; attributes cannot carry a nonce and
    # cannot use selectors or load anything, so they are allowed on their own.
    "style-src-attr": ["'unsafe-inline'"],
    "img-src": ["'self'", "data:", "blob:"],
    "font-src": ["'self'"],
    "connect-src": ["'self'", "https://accounts.google.com/gsi/"],
    "frame-src": ["https://accounts.google.com/gsi/"],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'"],
    "frame-ancestors": ["'none'"],
}


# --- A small nginx config reader -------------------------------------------------------------


@dataclass
class Block:
    name: str
    args: list[str]
    directives: list[list[str]] = field(default_factory=list)
    children: list["Block"] = field(default_factory=list)

    def values(self, name: str) -> list[list[str]]:
        return [d[1:] for d in self.directives if d[0] == name]


_TOKEN = re.compile(
    r"""\s+|#[^\n]*|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([{};])|([^\s{};"'#]+)"""
)


def _tokens(text: str) -> list[str]:
    out: list[str] = []
    pos = 0
    while pos < len(text):
        match = _TOKEN.match(text, pos)
        assert match, f"cannot read nginx config at {text[pos : pos + 40]!r}"
        pos = match.end()
        double, single, punct, word = match.groups()
        if double is not None:
            out.append(double)
        elif single is not None:
            out.append(single)
        elif punct is not None:
            out.append(punct)
        elif word is not None:
            out.append(word)
    return out


def parse(text: str) -> Block:
    root = Block("root", [])
    stack = [root]
    current: list[str] = []
    for word in _tokens(text):
        if word == "{":
            block = Block(current[0], current[1:])
            stack[-1].children.append(block)
            stack.append(block)
            current = []
        elif word == ";":
            stack[-1].directives.append(current)
            current = []
        elif word == "}":
            assert not current, f"unterminated directive {current}"
            stack.pop()
        else:
            current.append(word)
    assert len(stack) == 1 and not current, "unbalanced braces"
    return root


def read(path: Path) -> Block:
    return parse(path.read_text(encoding="utf-8"))


def server() -> Block:
    [block] = [b for b in read(CONF_D / "default.conf").children if b.name == "server"]
    return block


def locations() -> list[Block]:
    return [b for b in server().children if b.name == "location"]


def headers_of(inc: Path) -> dict[str, str]:
    block = read(inc)
    assert not block.children
    out: dict[str, str] = {}
    for directive in block.directives:
        assert directive[0] == "add_header", directive
        name, value, *rest = directive[1:]
        # `always`, so 4xx/5xx answers (a 404 asset, nginx's own errors) carry the header too.
        assert rest == ["always"], f"{inc.name}: {name} must be sent `always`"
        assert name not in out, f"{inc.name}: {name} twice"
        out[name] = value
    return out


def csp_directives(value: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for part in value.split(";"):
        words = part.split()
        if words:
            assert words[0] not in out, f"directive {words[0]} twice"
            out[words[0]] = words[1:]
    return out


def evaluate_map(source: str, entries: list[list[str]], variables: dict[str, str]) -> str:
    """nginx `map` lookup: exact strings (case-insensitive, as nginx lowercases both sides)
    first, then regexes in order, else `default`."""
    value = re.sub(r"\$(\w+)", lambda m: variables.get(m.group(1), ""), source)
    default = ""
    regexes: list[tuple[re.Pattern[str], str]] = []
    for key, result in entries:
        if key == "default":
            default = result
        elif key.startswith("~*"):
            regexes.append((re.compile(key[2:], re.IGNORECASE), result))
        elif key.startswith("~"):
            regexes.append((re.compile(key[1:]), result))
        elif key.lower() == value.lower():
            return result
    for pattern, result in regexes:
        if pattern.search(value):
            return result
    return default


def http_maps() -> dict[str, tuple[str, list[list[str]]]]:
    maps: dict[str, tuple[str, list[list[str]]]] = {}
    for path in [*sorted(CONF_D.glob("*.conf")), NGINX_DIR / "nginx.conf"]:
        for block in _walk(read(path)):
            if block.name == "map":
                source, target = block.args
                maps[target.lstrip("$")] = (source, block.directives)
    return maps


def _walk(block: Block) -> list[Block]:
    out = [block]
    for child in block.children:
        out.extend(_walk(child))
    return out


def resolve(var: str, request: dict[str, str]) -> str:
    """Value of `$var` for a request, following map chains."""
    maps = http_maps()
    variables = dict(request)

    def get(name: str) -> str:
        if name in variables:
            return variables[name]
        source, entries = maps[name]
        names = re.findall(r"\$(\w+)", source)
        values = {n: get(n) for n in names}
        variables[name] = evaluate_map(source, entries, values)
        return variables[name]

    return get(var)


# --- Every response nginx answers itself carries headers -------------------------------------


def _label(location: Block) -> str:
    return " ".join(location.args)


def test_every_location_serving_files_sends_the_spa_headers() -> None:
    # nginx drops inherited add_header in a location that has its own, so each location must
    # include the file itself; a forgotten one silently serves pages without the CSP.
    for location in locations():
        if location.values("proxy_pass") or location.args[0].startswith("@"):
            continue
        assert [SPA_INC] in location.values("include"), _label(location)


def test_nginx_own_json_errors_send_the_api_headers() -> None:
    # 429 / 413 / 503 never reach FastAPI, so its middleware cannot add the API headers.
    named = [loc for loc in locations() if loc.args[0].startswith("@")]
    assert {_label(loc) for loc in named} >= {
        "@rate_limited",
        "@too_large",
        "@onboarding_too_large",
        "@api_unavailable",
    }
    for location in named:
        assert [API_INC] in location.values("include"), _label(location)


def test_api_locations_leave_the_headers_to_fastapi() -> None:
    # A second Content-Security-Policy would be combined with FastAPI's by the browser.
    proxied = [loc for loc in locations() if loc.values("proxy_pass")]
    assert proxied
    for location in proxied:
        assert not location.values("add_header"), _label(location)
        assert not location.values("include"), _label(location)


def test_no_add_header_above_location_level() -> None:
    # Server- or http-level add_header would duplicate FastAPI's headers on /api and be dropped
    # without a word in every location that has its own add_header.
    assert not server().values("add_header")
    http = [b for b in read(NGINX_DIR / "nginx.conf").children if b.name == "http"]
    assert http and not http[0].values("add_header")
    for path in CONF_D.glob("*.conf"):
        assert not read(path).values("add_header"), path.name


def test_the_api_header_file_matches_the_fastapi_middleware() -> None:
    # Every header FastAPI sends on an API answer, nginx sends on its own JSON errors (429, 413,
    # 503), X-Frame-Options included (LP-03). HSTS follows TLS on both sides: FastAPI sends it when
    # COOKIE_SECURE, nginx when the browser used TLS ($hsts_value, empty over plain HTTP), with
    # the value of nginx's own pages, which has no includeSubDomains (undecided, #97).
    expected = {
        **SECURITY_HEADERS,
        **FRAME_OPTIONS,
        "Strict-Transport-Security": "$hsts_value",
        "Cache-Control": "no-store",
    }
    assert headers_of(CONF_D / "api-security-headers.inc") == expected


@pytest.mark.parametrize(("scheme", "behind_tls"), [("https", True), ("http", False)])
def test_nginx_api_errors_send_hsts_of_at_least_a_year_only_over_tls(
    scheme: str, behind_tls: bool
) -> None:
    value = resolve("hsts_value", {"scheme": scheme, "http_x_forwarded_proto": ""})
    if behind_tls:
        directives = [d.strip() for d in value.split(";")]
        assert int(directives[0].removeprefix("max-age=")) >= 365 * 24 * 3600
        assert "preload" not in value
        assert HSTS.startswith(directives[0])  # the same max-age as FastAPI's
    else:
        assert value == ""


def test_named_locations_have_no_conflicting_header() -> None:
    for location in locations():
        if location.args[0].startswith("@"):
            names = {d[0].lower() for d in location.values("add_header")}
            api_names = {name.lower() for name in headers_of(CONF_D / "api-security-headers.inc")}
            assert not names & api_names, _label(location)


# --- The SPA policy --------------------------------------------------------------------------


def spa_headers() -> dict[str, str]:
    return headers_of(CONF_D / "security-headers.inc")


def test_the_spa_csp_allows_only_our_origin_and_google_sign_in() -> None:
    value = spa_headers()["Content-Security-Policy"]
    assert value.endswith("$csp_upgrade")
    directives = csp_directives(value.removesuffix("$csp_upgrade"))
    assert directives == EXPECTED_CSP
    sources = [s for name, values in directives.items() if name != "style-src-attr" for s in values]
    for forbidden in (
        "'unsafe-inline'",
        "'unsafe-eval'",
        "'unsafe-hashes'",
        "*",
        "https:",
        "http:",
    ):
        assert forbidden not in sources
    third_party = [s for s in sources if s.startswith(("https://", "http://"))]
    assert all(s.startswith(GOOGLE_GSI) for s in third_party), third_party


def test_the_other_spa_headers() -> None:
    headers = spa_headers()
    assert headers["X-Content-Type-Options"] == "nosniff"
    assert headers["X-Frame-Options"] == "DENY"
    assert headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert headers["Permissions-Policy"] == (
        "camera=(self), microphone=(), geolocation=(self), payment=(), usb=()"
    )
    assert headers["Cross-Origin-Opener-Policy"] == "same-origin-allow-popups"
    assert headers["Strict-Transport-Security"] == "$hsts_value"
    assert not any(name.lower().endswith("report-only") for name in headers)


def test_the_nonce_is_random_per_response_and_never_client_chosen() -> None:
    # $request_id is 16 random bytes per request; $req_id and $http_* come from the client.
    value = spa_headers()["Content-Security-Policy"]
    assert re.findall(r"\$\w+", value) == ["$request_id", "$csp_upgrade"]


def test_index_html_gets_the_same_nonce_and_no_validators() -> None:
    [index] = [loc for loc in locations() if loc.args == ["=", "/index.html"]]
    assert index.values("sub_filter") == [["__CSP_NONCE__", "$request_id"]]
    # sub_filter drops ETag and Last-Modified unless told otherwise; a 304 would pair a cached
    # page (old nonce) with a new header, and Google's style would be blocked.
    assert not index.values("sub_filter_last_modified")
    assert not index.values("etag")
    # Every other location reaches the page only through it (try_files / index).
    spa = [loc for loc in locations() if loc.args == ["/"]]
    assert spa and spa[0].values("try_files") == [["$uri", "/index.html"]]


def test_the_service_worker_is_served_fresh_with_the_spa_headers() -> None:
    # The browser must ask for /sw.js again on every check, or a new release is never noticed.
    [worker] = [loc for loc in locations() if loc.args == ["=", "/sw.js"]]
    assert worker.values("add_header") == [["Cache-Control", "no-cache"]]
    assert [SPA_INC] in worker.values("include")
    assert worker.values("try_files") == [["$uri", "=404"]]


@pytest.mark.parametrize(
    ("scheme", "forwarded_proto", "behind_tls"),
    [
        ("http", "", False),
        ("http", "http", False),
        ("http", "https", True),  # TLS ends at a proxy in front of nginx (#97)
        ("http", "HTTPS", True),
        ("https", "", True),  # TLS ends at this nginx
        ("https", "https", True),
        ("http", "https, http", False),
        ("http", "ws", False),
    ],
)
def test_hsts_and_upgrade_only_when_the_browser_used_tls(
    scheme: str, forwarded_proto: str, behind_tls: bool
) -> None:
    request = {"scheme": scheme, "http_x_forwarded_proto": forwarded_proto}
    hsts = resolve("hsts_value", request)
    upgrade = resolve("csp_upgrade", request)
    if behind_tls:
        assert hsts == "max-age=31536000"
        assert upgrade == "; upgrade-insecure-requests"
    else:
        # An empty add_header value is not sent at all.
        assert hsts == ""
        assert upgrade == ""


def test_security_md_lists_the_policy_nginx_sends() -> None:
    doc = SECURITY_MD.read_text(encoding="utf-8")
    value = spa_headers()["Content-Security-Policy"].removesuffix("$csp_upgrade")
    assert f"| `Content-Security-Policy` | `{value}`" in doc
    for name, header in spa_headers().items():
        if name not in ("Content-Security-Policy", "Strict-Transport-Security"):
            assert f"| `{name}` | `{header}`" in doc, name


# --- The image ships every file nginx reads --------------------------------------------------


def test_the_dockerfile_copies_every_conf_d_file() -> None:
    dockerfile = (NGINX_DIR / "Dockerfile").read_text(encoding="utf-8")
    copied = set(re.findall(r"deploy/nginx/conf\.d/([\w.-]+)", dockerfile))
    present = {p.name for p in CONF_D.iterdir() if p.is_file()}
    assert copied == present
    included = {
        Path(arg[0]).name
        for location in locations()
        for arg in location.values("include")
        if arg[0].startswith("/etc/nginx/conf.d/")
    }
    assert included <= copied
