"""Standardized API error codes, ApiError exception, and FastAPI exception handlers."""

import logging
from enum import StrEnum
from typing import Any
from uuid import uuid4

from fastapi import FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.request_id import REQUEST_ID_HEADER, get_request_id, request_id_var

logger = logging.getLogger(__name__)


class ErrorCode(StrEnum):
    """Canonical API error codes shared across backend and docs/04-engineering/error-handling.md."""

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
    DUPLICATE_RESOURCE = "DUPLICATE_RESOURCE"
    ALREADY_STAFF = "ALREADY_STAFF"
    LAST_SUPER_ADMIN = "LAST_SUPER_ADMIN"
    RATE_LIMITED = "RATE_LIMITED"
    VALIDATION_ERROR = "VALIDATION_ERROR"
    METHOD_NOT_ALLOWED = "METHOD_NOT_ALLOWED"
    SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE"
    SERVER_ERROR = "SERVER_ERROR"


class ApiError(Exception):
    """Domain error translated directly into the standard JSON error envelope."""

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


def _resolve_request_id_from_request(request: Request) -> str:
    rid = get_request_id()
    if rid:
        return rid
    state_rid = getattr(request.state, "request_id", None)
    if isinstance(state_rid, str) and state_rid:
        return state_rid
    return uuid4().hex


async def _handle_api_error(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ApiError)  # noqa: S101
    payload: dict[str, Any] = {
        "error_code": exc.error_code.value,
        "message": exc.message,
    }
    if exc.details is not None:
        payload["details"] = exc.details
    return JSONResponse(status_code=exc.status_code, content=payload)


async def _handle_validation_error(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, RequestValidationError)  # noqa: S101
    sanitized_errors = [
        {
            "loc": list(err.get("loc", ())),
            "msg": str(err.get("msg", "Invalid value")),
            "type": str(err.get("type", "value_error")),
        }
        for err in exc.errors()
    ]
    return JSONResponse(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        content={
            "error_code": ErrorCode.VALIDATION_ERROR.value,
            "message": "Some details are not valid.",
            "details": {"errors": sanitized_errors},
        },
    )


async def _handle_http_exception(_request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, StarletteHTTPException)  # noqa: S101
    if exc.status_code == status.HTTP_404_NOT_FOUND:
        code = ErrorCode.NOT_FOUND
        default_msg = "Resource not found."
    elif exc.status_code == status.HTTP_405_METHOD_NOT_ALLOWED:
        code = ErrorCode.METHOD_NOT_ALLOWED
        default_msg = "Method not allowed."
    elif 400 <= exc.status_code < 500:
        code = ErrorCode.VALIDATION_ERROR
        default_msg = "Request could not be processed."
    else:
        code = ErrorCode.SERVER_ERROR
        default_msg = "Something went wrong. Please try again."

    message = (
        exc.detail
        if exc.status_code < 500 and isinstance(exc.detail, str) and exc.detail
        else default_msg
    )
    return JSONResponse(
        status_code=exc.status_code,
        content={"error_code": code.value, "message": message},
        headers=dict(exc.headers) if exc.headers else None,
    )


async def _handle_unexpected_exception(request: Request, exc: Exception) -> JSONResponse:
    rid = _resolve_request_id_from_request(request)
    token = request_id_var.set(rid)
    try:
        logger.error("Unhandled server exception", exc_info=exc)
    finally:
        request_id_var.reset(token)

    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={
            "error_code": ErrorCode.SERVER_ERROR.value,
            "message": "Something went wrong. Please try again.",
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
