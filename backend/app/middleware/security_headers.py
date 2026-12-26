"""Pure ASGI middleware that adds browser security headers to every API response (#31).

nginx sends the SPA's own headers; these cover ``/api`` for runs and tests without nginx. The API
returns JSON, images and downloads, never pages, so its CSP is as tight as it gets. It sits inside
the access log and outside CORS, so even error envelopes (401, 403, 404, 422, 500) carry the
headers. nginx sends the same headers on the JSON errors it answers itself
(deploy/nginx/conf.d/api-security-headers.inc; HSTS there only over TLS).

``X-Frame-Options`` and, when the site is served over HTTPS (``COOKIE_SECURE``), HSTS are sent here
too (LP-03, 25 Dec 2026): Firebase Hosting adds firebase.json's headers only to 2xx answers from
Cloud Run, so API errors (401, 404, 405) reached browsers without them. HSTS has no ``preload``
(that is a decision for the whole domain) and is never sent on plain-HTTP development stacks.
"""

from typing import Final

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

SECURITY_HEADERS: Final[dict[str, str]] = {
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Resource-Policy": "same-origin",
}

# On every API answer as well, whatever proxy is in front (LP-03).
FRAME_OPTIONS: Final[dict[str, str]] = {"X-Frame-Options": "DENY"}
# One year, every subdomain; no preload.
HSTS: Final = "max-age=31536000; includeSubDomains"

# Swagger UI (non-production only) loads its script and styles from a CDN and needs inline code,
# which default-src 'none' would block; it still must never be framed.
DOCS_CSP: Final = "frame-ancestors 'none'"


class SecurityHeadersMiddleware:
    """Add ``SECURITY_HEADERS``, ``FRAME_OPTIONS`` and ``Cache-Control: no-store`` unless the
    route set its own, and ``Strict-Transport-Security`` when ``hsts`` is true.

    ``docs_path`` is the Swagger UI page, which gets ``DOCS_CSP`` instead; ``None`` (production,
    where the page does not exist) exempts nothing. ``hsts`` is ``COOKIE_SECURE`` (required in
    production): browsers reach the site over HTTPS.
    """

    def __init__(self, app: ASGIApp, docs_path: str | None = None, *, hsts: bool = False) -> None:
        self.app = app
        self.docs_path = docs_path
        self.hsts = hsts

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        defaults = {**SECURITY_HEADERS, **FRAME_OPTIONS, "Cache-Control": "no-store"}
        if self.hsts:
            defaults["Strict-Transport-Security"] = HSTS
        if self.docs_path is not None and scope["path"] == self.docs_path:
            defaults["Content-Security-Policy"] = DOCS_CSP

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                # A route that sets its own value (the ID photo stream's CSP, Cache-Control)
                # keeps it.
                for name, value in defaults.items():
                    if name.lower() not in headers:
                        headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)
