"""Standardized API error codes, ApiError exception, and FastAPI exception handlers.

The contract lives in docs/04-engineering/error-handling.md; `ErrorCode` and `ERROR_STATUS`
hold exactly the documented codes and statuses (a unit test parses the doc to enforce it).
"""

import logging
from collections.abc import Mapping
from enum import StrEnum
from http import HTTPStatus
from types import MappingProxyType
from typing import Any, Final
from uuid import uuid4

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.request_id import REQUEST_ID_HEADER, get_request_id, request_id_var

logger = logging.getLogger(__name__)

GENERIC_SERVER_ERROR_MESSAGE: Final = "Something went wrong. Please try again."
VALIDATION_ERROR_MESSAGE: Final = "Some details are not valid."


class ErrorCode(StrEnum):
    """Canonical API error codes; the set equals the list in error-handling.md."""

    UNAUTHENTICATED = "UNAUTHENTICATED"
    DOMAIN_RESTRICTED = "DOMAIN_RESTRICTED"
    ACCOUNT_UNVERIFIED = "ACCOUNT_UNVERIFIED"
    CSRF_FAILED = "CSRF_FAILED"
    FEATURE_DISABLED = "FEATURE_DISABLED"
    FORBIDDEN = "FORBIDDEN"
    FORBIDDEN_ROLE = "FORBIDDEN_ROLE"
    NOT_FOUND = "NOT_FOUND"
    INVALID_WINDOW = "INVALID_WINDOW"
    CANCELLATION_WINDOW_CLOSED = "CANCELLATION_WINDOW_CLOSED"
    INVALID_OVERRIDE = "INVALID_OVERRIDE"
    NO_SHOW_TOO_EARLY = "NO_SHOW_TOO_EARLY"
    INVALID_SETTINGS = "INVALID_SETTINGS"
    INVALID_ONBOARDING = "INVALID_ONBOARDING"
    VERIFICATION_EXPIRY_REQUIRED = "VERIFICATION_EXPIRY_REQUIRED"
    INVALID_BLOCK_RANGE = "INVALID_BLOCK_RANGE"
    INVALID_ID_CARD_FILE = "INVALID_ID_CARD_FILE"
    QUOTA_EXCEEDED = "QUOTA_EXCEEDED"
    ALREADY_BOOKED_THIS_SLOT = "ALREADY_BOOKED_THIS_SLOT"
    SLOT_FULL = "SLOT_FULL"
    SLOT_UNAVAILABLE = "SLOT_UNAVAILABLE"
    SPORT_INACTIVE = "SPORT_INACTIVE"
    DUPLICATE_RESOURCE = "DUPLICATE_RESOURCE"
    ALREADY_STAFF = "ALREADY_STAFF"
    LAST_SUPER_ADMIN = "LAST_SUPER_ADMIN"
    RATE_LIMITED = "RATE_LIMITED"
    # Framework-level codes (emitted by the exception handlers below).
    METHOD_NOT_ALLOWED = "METHOD_NOT_ALLOWED"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE"
    SERVER_ERROR = "SERVER_ERROR"


ERROR_STATUS: Final[Mapping[ErrorCode, int]] = MappingProxyType(
    {
        ErrorCode.UNAUTHENTICATED: 401,
        ErrorCode.DOMAIN_RESTRICTED: 403,
        ErrorCode.ACCOUNT_UNVERIFIED: 403,
        ErrorCode.CSRF_FAILED: 403,
        ErrorCode.FEATURE_DISABLED: 403,
        ErrorCode.FORBIDDEN: 403,
        ErrorCode.FORBIDDEN_ROLE: 403,
        ErrorCode.NOT_FOUND: 404,
        ErrorCode.INVALID_WINDOW: 400,
        ErrorCode.CANCELLATION_WINDOW_CLOSED: 400,
        ErrorCode.INVALID_OVERRIDE: 400,
        ErrorCode.NO_SHOW_TOO_EARLY: 400,
        ErrorCode.INVALID_SETTINGS: 400,
        ErrorCode.INVALID_ONBOARDING: 400,
        ErrorCode.VERIFICATION_EXPIRY_REQUIRED: 400,
        ErrorCode.INVALID_BLOCK_RANGE: 400,
        ErrorCode.INVALID_ID_CARD_FILE: 400,
        ErrorCode.QUOTA_EXCEEDED: 409,
        ErrorCode.ALREADY_BOOKED_THIS_SLOT: 409,
        ErrorCode.SLOT_FULL: 409,
        ErrorCode.SLOT_UNAVAILABLE: 409,
        ErrorCode.SPORT_INACTIVE: 409,
        ErrorCode.DUPLICATE_RESOURCE: 409,
        ErrorCode.ALREADY_STAFF: 409,
        ErrorCode.LAST_SUPER_ADMIN: 409,
        ErrorCode.RATE_LIMITED: 429,
        ErrorCode.METHOD_NOT_ALLOWED: 405,
        ErrorCode.VALIDATION_ERROR: 422,
        ErrorCode.SERVICE_UNAVAILABLE: 503,
        ErrorCode.SERVER_ERROR: 500,
    }
)
"""Documented HTTP status for each code (error-handling.md)."""

# Framework HTTPException statuses with a dedicated code; any other 4xx -> VALIDATION_ERROR,
# any other 5xx -> SERVER_ERROR (status code kept).
_HTTP_STATUS_CODES: Final[Mapping[int, ErrorCode]] = MappingProxyType(
    {
        status.HTTP_401_UNAUTHORIZED: ErrorCode.UNAUTHENTICATED,
        status.HTTP_403_FORBIDDEN: ErrorCode.FORBIDDEN,
        status.HTTP_404_NOT_FOUND: ErrorCode.NOT_FOUND,
        status.HTTP_405_METHOD_NOT_ALLOWED: ErrorCode.METHOD_NOT_ALLOWED,
        status.HTTP_429_TOO_MANY_REQUESTS: ErrorCode.RATE_LIMITED,
        status.HTTP_503_SERVICE_UNAVAILABLE: ErrorCode.SERVICE_UNAVAILABLE,
    }
)
_DEFAULT_MESSAGES: Final[Mapping[ErrorCode, str]] = MappingProxyType(
    {
        ErrorCode.UNAUTHENTICATED: "Please sign in to continue.",
        ErrorCode.FORBIDDEN: "You don't have access to this.",
        ErrorCode.NOT_FOUND: "We couldn't find that.",
        ErrorCode.METHOD_NOT_ALLOWED: "This action isn't allowed here.",
        ErrorCode.RATE_LIMITED: "Too many requests. Please slow down.",
        ErrorCode.VALIDATION_ERROR: "This request could not be processed.",
        ErrorCode.SERVICE_UNAVAILABLE: "The service is temporarily unavailable. Please try again.",
        ErrorCode.SERVER_ERROR: GENERIC_SERVER_ERROR_MESSAGE,
    }
)


class ApiError(Exception):
    """Domain error translated directly into the standard JSON error envelope.

    Usage: ``raise ApiError(409, ErrorCode.SLOT_FULL, "Sorry, that spot just went.")``
    """

    def __init__(
        self,
        status_code: int,
        error_code: ErrorCode,
        message: str,
        details: dict[str, Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.error_code = error_code
        self.message = message
        self.details = details


def _current_request_id(request: Request) -> str:
    """Return the request ID even after RequestIdMiddleware has reset its ContextVar."""
    rid = get_request_id()
    if rid:
        return rid
    state_rid = getattr(request.state, "request_id", None)
    if isinstance(state_rid, str) and state_rid:
        return state_rid
    return uuid4().hex


async def _handle_api_error(request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, ApiError):
        return await _handle_unexpected_exception(request, exc)
    payload: dict[str, Any] = {"error_code": exc.error_code.value, "message": exc.message}
    if exc.details is not None:
        payload["details"] = exc.details
    return JSONResponse(status_code=exc.status_code, content=payload)


async def _handle_validation_error(request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, RequestValidationError):
        return await _handle_unexpected_exception(request, exc)
    # Keep only loc/msg/type: Pydantic's `input` and `ctx` echo user input (emails, file names).
    sanitized_errors = [
        {
            "loc": list(err.get("loc", ())),
            "msg": str(err.get("msg", "Invalid value")),
            "type": str(err.get("type", "value_error")),
        }
        for err in exc.errors()
    ]
    return JSONResponse(
        status_code=ERROR_STATUS[ErrorCode.VALIDATION_ERROR],
        content={
            "error_code": ErrorCode.VALIDATION_ERROR.value,
            "message": VALIDATION_ERROR_MESSAGE,
            "details": {"errors": sanitized_errors},
        },
    )


async def _handle_http_exception(request: Request, exc: Exception) -> JSONResponse:
    if not isinstance(exc, StarletteHTTPException):
        return await _handle_unexpected_exception(request, exc)
    is_server_error = exc.status_code >= 500
    code = _HTTP_STATUS_CODES.get(exc.status_code)
    if code is None:
        code = ErrorCode.SERVER_ERROR if is_server_error else ErrorCode.VALIDATION_ERROR

    # A developer-written 4xx detail is kept; Starlette's bare reason phrase ("Not Found")
    # and every 5xx detail are replaced so nothing internal reaches the client.
    message = _DEFAULT_MESSAGES[code]
    if (
        not is_server_error
        and isinstance(exc.detail, str)
        and exc.detail
        and exc.detail != _reason_phrase(exc.status_code)
    ):
        message = exc.detail

    content: dict[str, Any] = {"error_code": code.value, "message": message}
    if is_server_error:
        content["request_id"] = _current_request_id(request)
    return JSONResponse(
        status_code=exc.status_code,
        content=content,
        headers=dict(exc.headers) if exc.headers else None,
    )


def _reason_phrase(status_code: int) -> str | None:
    try:
        return HTTPStatus(status_code).phrase
    except ValueError:
        return None


async def _handle_unexpected_exception(request: Request, exc: Exception) -> JSONResponse:
    # Runs in Starlette's ServerErrorMiddleware, outside RequestIdMiddleware: the ContextVar
    # is already reset and the response bypasses its header hook, so restore both here.
    rid = _current_request_id(request)
    token = request_id_var.set(rid)
    try:
        logger.error("Unhandled server exception", exc_info=exc)
    finally:
        request_id_var.reset(token)

    return JSONResponse(
        status_code=ERROR_STATUS[ErrorCode.SERVER_ERROR],
        content={
            "error_code": ErrorCode.SERVER_ERROR.value,
            "message": GENERIC_SERVER_ERROR_MESSAGE,
            "request_id": rid,
        },
        headers={REQUEST_ID_HEADER: rid},
    )


def register_exception_handlers(app: FastAPI) -> None:
    """Attach standardized JSON error handlers to the FastAPI application."""
    app.add_exception_handler(ApiError, _handle_api_error)
    app.add_exception_handler(RequestValidationError, _handle_validation_error)
    app.add_exception_handler(StarletteHTTPException, _handle_http_exception)
    app.add_exception_handler(Exception, _handle_unexpected_exception)
