"""``deploy/nginx/check-headers.sh`` expects the API headers nginx and FastAPI send (BACKEND-0).

LP-03 (25 Dec 2026) added ``X-Frame-Options: DENY`` and HSTS to nginx's own API errors
(``api-security-headers.inc``) and to every FastAPI answer, but the script still required
``X-Frame-Options`` to be absent from every API answer, so CI's "Check the security headers nginx
sends" step failed on every run. CI runs the script against the real config; this keeps the two
in step without nginx, so a header change that the script does not expect fails here first.
"""

import re
from pathlib import Path

from app.middleware.security_headers import FRAME_OPTIONS, HSTS, SECURITY_HEADERS

NGINX_DIR = Path(__file__).resolve().parents[3] / "deploy" / "nginx"


def _function_body(script: str, name: str) -> str:
    match = re.search(rf"^{name}\(\) {{[^\n]*\n(.*?)^}}", script, re.S | re.M)
    assert match, f"no {name}() in check-headers.sh"
    return match.group(1)


def _inc_headers() -> dict[str, str]:
    text = (NGINX_DIR / "conf.d" / "api-security-headers.inc").read_text(encoding="utf-8")
    found = re.findall(r'^add_header\s+(\S+)\s+("[^"]*"|\S+)\s+always;', text, re.M)
    return {name: value.strip('"') for name, value in found}


def test_every_header_nginx_adds_to_its_api_errors_is_required_once() -> None:
    script = (NGINX_DIR / "check-headers.sh").read_text(encoding="utf-8")
    body = _function_body(script, "api_headers")
    required = dict(re.findall(r'^\s*is (\S+) "([^"]*)"', body, re.M))
    absent = set(re.findall(r"^\s*absent (\S+)", body, re.M))

    for name, value in _inc_headers().items():
        assert name not in absent, f"check-headers.sh requires {name} to be absent"
        if name == "Strict-Transport-Security":  # only over TLS: $hsts_value, empty otherwise
            assert value == "$hsts_value"
            hsts = _function_body(script, "api_hsts")
            assert 'is Strict-Transport-Security "max-age=31536000"' in hsts
            assert "absent Strict-Transport-Security" in hsts
            continue
        expected = "$API_CSP" if name == "Content-Security-Policy" else value
        assert required.get(name) == expected, (name, required.get(name))


def test_the_script_expects_what_fastapi_sends_on_every_answer() -> None:
    script = (NGINX_DIR / "check-headers.sh").read_text(encoding="utf-8")
    body = _function_body(script, "api_headers")
    for name, value in {**SECURITY_HEADERS, **FRAME_OPTIONS}.items():
        if name == "Content-Security-Policy":
            assert f'API_CSP="{value}"' in script
        else:
            assert f'is {name} "{value}"' in body, name
    assert f'is Strict-Transport-Security "{HSTS}"' in _function_body(script, "api_hsts")
