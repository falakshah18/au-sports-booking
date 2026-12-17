"""Pure ASGI middleware that caps request bodies (#296).

nginx capped bodies at 1 MiB, and at 15 MiB for the ID card upload. On Cloud Run there is no nginx,
and Cloud Run itself accepts up to 32 MiB, so the api enforces the same caps: up front when
``Content-Length`` is over the cap, and while streaming otherwise (a chunked body, or one longer
than it said). The answers are the same JSON envelopes nginx sent.
"""

from typing import Final

from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.core.errors import ApiError, ErrorCode, api_error_response

DEFAULT_MAX_BODY_BYTES: Final = 1024 * 1024
ONBOARDING_MAX_BODY_BYTES: Final = 15 * 1024 * 1024
ONBOARDING_PATH: Final = "/api/v1/me/onboarding"

_TOO_LARGE: Final = ApiError(413, ErrorCode.VALIDATION_ERROR, "That request is too large.")
_PHOTOS_TOO_LARGE: Final = ApiError(
    413, ErrorCode.INVALID_ID_CARD_FILE, "Each photo must be 5 MB or smaller."
)


class _BodyTooLargeError(Exception):
    pass


class BodySizeLimitMiddleware:
    """Refuse a request body over its cap with ``413``, before or while the route reads it."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        is_upload = scope["path"] == ONBOARDING_PATH
        limit = ONBOARDING_MAX_BODY_BYTES if is_upload else DEFAULT_MAX_BODY_BYTES
        refusal = _PHOTOS_TOO_LARGE if is_upload else _TOO_LARGE

        declared = Headers(scope=scope).get("content-length", "")
        if declared.isascii() and declared.isdecimal() and int(declared) > limit:
            await api_error_response(refusal)(scope, receive, send)
            return

        received = 0
        started = False

        async def counting_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise _BodyTooLargeError
            return message

        async def tracking_send(message: Message) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counting_receive, tracking_send)
        except _BodyTooLargeError:
            if started:
                raise
            await api_error_response(refusal)(scope, receive, send)
