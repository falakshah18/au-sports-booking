"""Session endpoints under ``/auth`` (api-design.md "Health & Auth")."""

from collections.abc import Sequence
from typing import Annotated, Any, Final

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_config, get_session
from app.auth.dependencies import NO_STORE
from app.auth.google import GoogleTokenVerifier, get_google_verifier
from app.auth.session import clear_session, issue_session
from app.core.config import AppConfig
from app.core.errors import ErrorCode
from app.core.rate_limit import RATE_LIMITED_MESSAGE, email_key, enforce, rate_limit
from app.repositories.system_settings import get_system_settings
from app.schemas.auth import GoogleSignInRequest
from app.schemas.me import MeResponse
from app.services.auth import (
    DOMAIN_RESTRICTED_MESSAGE,
    SIGN_IN_FAILED_MESSAGE,
    SIGN_IN_UNAVAILABLE_MESSAGE,
    sign_in_with_google,
)
from app.services.me import build_me_response

router = APIRouter(prefix="/auth", tags=["auth"])


def _error_response(
    description: str, codes: Sequence[ErrorCode], example_message: str
) -> dict[str, Any]:
    """OpenAPI only: a response whose body is the standard error envelope (error-handling.md).

    ``codes`` are every ``error_code`` the status can carry; the example uses the first.
    """
    return {
        "description": description,
        "content": {
            "application/json": {
                "schema": {
                    "type": "object",
                    "required": ["error_code", "message"],
                    "properties": {
                        "error_code": {"type": "string", "enum": [code.value for code in codes]},
                        "message": {"type": "string"},
                        "request_id": {"type": "string"},
                    },
                },
                "example": {"error_code": codes[0].value, "message": example_message},
            }
        },
    }


SIGN_IN_ERROR_RESPONSES: Final[dict[int | str, dict[str, Any]]] = {
    401: _error_response(
        "The Google ID token is not valid (signature, audience, issuer, expiry, format) or its "
        "email is not verified. No cookie is set.",
        [ErrorCode.UNAUTHENTICATED],
        SIGN_IN_FAILED_MESSAGE,
    ),
    429: _error_response(
        "Too many sign-in attempts from this address or for this email; `Retry-After` gives the "
        "seconds to wait.",
        [ErrorCode.RATE_LIMITED],
        RATE_LIMITED_MESSAGE,
    ),
    403: _error_response(
        "Not an @ahduni.edu.in account, or the `hd` claim is not exactly `ahduni.edu.in` "
        "(`DOMAIN_RESTRICTED`); or the Origin check failed (`CSRF_FAILED`). No cookie is set.",
        [ErrorCode.DOMAIN_RESTRICTED, ErrorCode.CSRF_FAILED],
        DOMAIN_RESTRICTED_MESSAGE,
    ),
    503: _error_response(
        "Google's public certificates could not be fetched or read, or `GOOGLE_CLIENT_ID` is "
        "not set; the body carries `request_id`.",
        [ErrorCode.SERVICE_UNAVAILABLE],
        SIGN_IN_UNAVAILABLE_MESSAGE,
    ),
}


@router.post(
    "/google",
    response_model=MeResponse,
    responses=SIGN_IN_ERROR_RESPONSES,
    dependencies=[Depends(rate_limit("auth_google_ip"))],
    summary="Sign in with a Google ID token (@ahduni.edu.in only) and start a session",
)
async def google_sign_in(
    body: GoogleSignInRequest,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    verifier: Annotated[GoogleTokenVerifier, Depends(get_google_verifier)],
) -> MeResponse:
    """Verify the token, find or create the user, set new session cookies, return ``GET /me``.

    ``401 UNAUTHENTICATED`` for a token that is not valid or an unverified email,
    ``403 DOMAIN_RESTRICTED`` for any non-``@ahduni.edu.in`` account (or ``hd`` claim), and
    ``503 SERVICE_UNAVAILABLE`` if Google's certificates can't be fetched; none of them sets a
    cookie or writes a row. No ``X-CSRF-Token`` is needed (no session exists yet), but the
    ``Origin`` check applies.
    """

    async def limit_email(email: str) -> None:
        await enforce(session, config, "auth_google_email", email_key(email), key_type="email")

    user = await sign_in_with_google(
        session, verifier, body.id_token, config.SUPER_ADMIN_EMAILS, on_verified=limit_email
    )
    # Read after the sign-in commit, so a refused attempt never touches the database.
    settings = await get_system_settings(session)
    me = await build_me_response(user, settings, session)
    # Always a new session JWT (new jti) and CSRF token, replacing any previous cookies.
    issue_session(response, user, config)
    response.headers["Cache-Control"] = NO_STORE
    # Read by AccessLogMiddleware for the ``user_id`` field of the app.access line.
    request.state.user_id = str(user.id)
    return me


@router.post(
    "/logout",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
    summary="Sign out: clear the session and CSRF cookies",
)
async def logout(config: Annotated[AppConfig, Depends(get_app_config)]) -> Response:
    """Expire the ``au_session`` and ``csrf_token`` cookies and return ``204``.

    Idempotent: it answers ``204`` with no session or an invalid one. The stateless JWT itself
    stays valid until ``exp``; staff removal still applies at once because roles come from the DB.
    """
    response = Response(status_code=status.HTTP_204_NO_CONTENT, headers={"Cache-Control": NO_STORE})
    clear_session(response, config)
    return response
