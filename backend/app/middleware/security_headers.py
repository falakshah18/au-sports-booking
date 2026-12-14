"""Pure ASGI middleware that adds browser security headers to every API response (#31).

nginx sends the SPA's own headers; these cover ``/api`` for runs and tests without nginx. The API
returns JSON, images and downloads, never pages, so its CSP is as tight as it gets. It sits inside
the access log and outside CORS, so even error envelopes (401, 403, 500) carry the headers. nginx
sends the same set on the JSON errors it answers itself
(deploy/nginx/conf.d/api-security-headers.inc).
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

# Swagger UI (non-production only) loads its script and styles from a CDN and needs inline code,
# which default-src 'none' would block; it still must never be framed.
DOCS_CSP: Final = "frame-ancestors 'none'"


class SecurityHeadersMiddleware:
    """Add ``SECURITY_HEADERS`` and ``Cache-Control: no-store`` unless the route set its own.

    ``docs_path`` is the Swagger UI page, which gets ``DOCS_CSP`` instead; ``None`` (production,
    where the page does not exist) exempts nothing.
    """

    def __init__(self, app: ASGIApp, docs_path: str | None = None) -> None:
        self.app = app
        self.docs_path = docs_path

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        defaults = {**SECURITY_HEADERS, "Cache-Control": "no-store"}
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
