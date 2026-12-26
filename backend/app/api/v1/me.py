"""The signed-in user's own endpoints under ``/me`` (api-design.md "Health & Auth").

``POST /me/onboarding`` (#35) takes the storage consent and the two ID card photos as
``multipart/form-data`` (no programme, admission year or graduation year since migration 0025).
``POST /me/terms`` records that the student accepted the current terms and conditions: the step
before the photos, every time (the first time, after a rejection and at a renewal). Staff accept
there too before they book courts for themselves (ADR-017).
"""

import logging
from typing import Annotated, Any, Final

import anyio
from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.formparsers import MultiPartException
from starlette.requests import ClientDisconnect

from app.api.deps import get_app_config, get_session, get_settings
from app.auth.dependencies import NO_STORE, SESSION_ENDED_MESSAGE, CurrentUser
from app.auth.permissions import require_roles
from app.auth.session import ensure_csrf_cookie
from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.core.rate_limit import rate_limit, refund_request_hit
from app.models.enums import Role
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.me import MeResponse
from app.schemas.terms import AcceptTermsRequest
from app.services.id_card_images import DECODE_BUSY_MESSAGE, MAX_FILE_BYTES
from app.services.me import build_me_response
from app.services.onboarding import accept_terms, submit_onboarding

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/me", tags=["me"])

# One object for the route and its limit: the role check runs once and only students are counted
# (#30, decision H9: uploads limited per signed-in student, never per IP).
STUDENTS_ONLY = require_roles(Role.STUDENT)
# Accepting the rules: students, and staff before they book for themselves (ADR-017).
PLAYERS = require_roles(Role.STUDENT, Role.ADMIN, Role.SUPER_ADMIN)

# OpenAPI only: the 401 body is the standard error envelope (error-handling.md).
UNAUTHENTICATED_RESPONSE: Final[dict[int | str, dict[str, Any]]] = {
    401: {
        "description": "No valid session: missing, invalid, expired or duplicate `__session` "
        "cookie, or the user no longer exists. Both session cookies are cleared.",
        "content": {
            "application/json": {
                "schema": {
                    "type": "object",
                    "required": ["error_code", "message"],
                    "properties": {
                        "error_code": {"type": "string", "enum": [ErrorCode.UNAUTHENTICATED.value]},
                        "message": {"type": "string"},
                    },
                },
                "example": {
                    "error_code": ErrorCode.UNAUTHENTICATED.value,
                    "message": SESSION_ENDED_MESSAGE,
                },
            }
        },
    }
}


@router.get(
    "",
    response_model=MeResponse,
    responses=UNAUTHENTICATED_RESPONSE,
    summary="The signed-in user: role, verification state, permissions and settings",
)
async def read_me(
    # First, so a request without a session gets 401 before anything else is read.
    user: CurrentUser,
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    request: Request,
    response: Response,
) -> MeResponse:
    """Who is signed in, where the app should route them and what it may show.

    Any signed-in user; ``401 UNAUTHENTICATED`` otherwise. The user and the settings row are read
    from PostgreSQL on every request and the response is never cached (``no-store``). A missing or
    unusable ``csrf_token`` cookie is re-issued for the current session, so the SPA's retry after
    ``403 CSRF_FAILED`` can recover (#84).
    """
    response.headers["Cache-Control"] = NO_STORE
    ensure_csrf_cookie(request, response, config)
    return await build_me_response(user, settings, session)


@router.post(
    "/terms",
    response_model=MeResponse,
    dependencies=[Depends(rate_limit("terms_accept", requires=PLAYERS))],
    responses=UNAUTHENTICATED_RESPONSE
    | {
        400: {
            "description": "`INVALID_ONBOARDING`: `terms_version` or `privacy_version` is not "
            "the current version."
        },
        403: {"description": "`FORBIDDEN_ROLE` (a personal-account Super admin) or `CSRF_FAILED`."},
        429: {"description": "`RATE_LIMITED`: more than 10 tries in an hour."},
    },
    summary="Accept the current terms and conditions (the step before the ID photos)",
)
async def post_terms(
    body: AcceptTermsRequest,
    user: Annotated[User, Depends(PLAYERS)],
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> MeResponse:
    """Students, and staff before they book for themselves (ADR-017; a personal-account Super
    admin: ``403 FORBIDDEN_ROLE``). Returns the ``GET /me`` body.

    ``{"terms_accepted": true, "terms_version": "<GET /terms version>", "privacy_version":
    "<GET /me terms.privacy_current_version>"}``: records an acceptance of the current terms and
    privacy notice, whatever the student's status (ADR-014, 18 Dec 2026; the privacy notice since
    22 Dec 2026): a new student, a rejected one and an expired one accept here before
    ``POST /me/onboarding`` stops answering ``403 TERMS_NOT_ACCEPTED``, and anyone accepts here
    when the rules or the privacy notice change. It never changes
    the verification status. A repeat when nothing is owed (``terms.must_accept`` is already
    false) changes nothing: no new audit row and no new timestamp. At most 10 tries an hour per
    student (``429 RATE_LIMITED``). ``400 INVALID_ONBOARDING`` for a terms or privacy version that
    is not the current one; ``422 VALIDATION_ERROR`` for any other body.
    """
    response.headers["Cache-Control"] = NO_STORE
    updated = await accept_terms(
        session, user, version=body.terms_version, privacy_version=body.privacy_version
    )
    return await build_me_response(updated, settings, session)


# nginx allows 15 MB (client_max_body_size); two 5 MB photos plus form fields fit well inside.
MAX_BODY_BYTES: Final = 2 * MAX_FILE_BYTES + 1024 * 1024
UNREADABLE_FORM_MESSAGE: Final = "We couldn't read that form. Please try again."
# consent, plus room for the retired program_id, admission_year, graduation_year, terms_accepted
# and terms_version that an SPA loaded before migration 0025 still sends (and one repeated field):
# they are read past and never stored.
MAX_FORM_FIELDS: Final = 7
# Uploads in progress at once in this process, from just before the body is read until the
# answer. Cloud Run runs one Uvicorn process per instance (1 GiB) and sends it up to 80 requests
# at once. Each upload holds at worst its body, which Starlette spools to /tmp (memory on Cloud
# Run) up to the body-size middleware's 15 MiB, plus both photos read into memory (2 x 5 MiB)
# and their WebP copies (2 x 1 MB): about 27 MiB. Eight of them (about 215 MiB), the one decode's
# 400 MiB budget (services.id_card_images) and the idle process (about 130 MiB) come to about
# 750 MiB, leaving room for every other request; 16 would come to over 960 MiB. Without a cap,
# 80 uploads of 9.3 MB at once killed a 1 GiB instance (out of memory, measured on the production
# image, 25 Dec 2026); with 8 there was no 500, a 318 MB peak, and GET /me still answered.
MAX_UPLOADS_IN_PROGRESS: Final = 8
_UPLOAD_SLOTS: Final = anyio.Semaphore(MAX_UPLOADS_IN_PROGRESS, max_value=MAX_UPLOADS_IN_PROGRESS)


async def _read_photo(value: object, side: str) -> bytes:
    """The bytes of an uploaded file part, reading at most one byte over the 5 MB limit.

    A missing photo names its side in ``details`` too, like every refusal of one photo.
    """
    if not isinstance(value, UploadFile):
        raise ApiError(
            400,
            ErrorCode.INVALID_ID_CARD_FILE,
            f"The {side} photo is missing. Please choose one.",
            details={"side": side},
        )
    return await value.read(MAX_FILE_BYTES + 1)


@router.post(
    "/onboarding",
    response_model=MeResponse,
    responses={
        429: {
            "description": "`RATE_LIMITED`: more than 10 uploads by this student in an hour; "
            "`Retry-After` gives the seconds to wait."
        }
    },
    dependencies=[Depends(rate_limit("onboarding_upload", requires=STUDENTS_ONLY))],
    summary="Send the storage consent and the two ID card photos",
)
async def post_onboarding(
    request: Request,
    user: Annotated[User, Depends(STUDENTS_ONLY)],
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    response: Response,
) -> MeResponse:
    """Students only (staff: ``403 FORBIDDEN_ROLE``). Returns the ``GET /me`` body.

    ``multipart/form-data`` with ``consent`` (``true``), ``front_image`` and ``back_image``. At
    most 2 files and 7 other fields are parsed; any other field (a retired ``program_id``,
    ``admission_year``, ``graduation_year`` or terms tick included) is ignored and never stored.
    The photos are sniffed, re-encoded to WebP and stored privately; the student then waits in the
    ID queue (``PENDING``). The student must have accepted the current terms first
    (``POST /me/terms``, every time: ``403 TERMS_NOT_ACCEPTED`` while ``GET /me``
    ``terms.must_accept`` is true). ``400 INVALID_ID_CARD_FILE`` / ``400 INVALID_ONBOARDING``
    otherwise. ``503 SERVICE_UNAVAILABLE`` ("try again in a minute") at once when
    ``MAX_UPLOADS_IN_PROGRESS`` uploads are already in progress here, before any of the photos is
    read, or when a photo waits too long for the one decode slot.
    """
    response.headers["Cache-Control"] = NO_STORE
    declared = request.headers.get("content-length", "")
    if declared.isdecimal() and int(declared) > MAX_BODY_BYTES:
        raise ApiError(
            400,
            ErrorCode.INVALID_ID_CARD_FILE,
            "Your photos are too big. Please use photos under 5 MB each.",
        )
    # The dependencies have read the session (the user, the rate limit, the settings row): end
    # that transaction before the photos are received, which takes as long as the phone's
    # connection needs. Held open, it kept a pooled connection from every other request and
    # Postgres ended it after 30 s idle (a 500 once the photos arrived, 25 Dec 2026). commit, not
    # rollback: nothing is pending (the rate limit committed its own count), and a rollback would
    # expire ``user`` and ``settings``, which are read again below (expire_on_commit=False).
    await session.commit()
    # An upload slot, taken before the body is read and held until the answer, so the photos in
    # memory stay within MAX_UPLOADS_IN_PROGRESS uploads. None free: told at once, before the
    # phone has sent its photos (the decode slot's wait is only for photos already received).
    try:
        _UPLOAD_SLOTS.acquire_nowait()
    except anyio.WouldBlock:
        # Server capacity refusal before any byte is read: refund the student's upload hit.
        await refund_request_hit(request, session, config, "onboarding_upload", str(user.id))
        logger.warning(
            "ID card photo upload refused: every upload slot is taken",
            extra={"slots": MAX_UPLOADS_IN_PROGRESS},
        )
        raise ApiError(503, ErrorCode.SERVICE_UNAVAILABLE, DECODE_BUSY_MESSAGE) from None
    try:
        try:
            form = await request.form(max_files=2, max_fields=MAX_FORM_FIELDS)
        except (MultiPartException, StarletteHTTPException, ClientDisconnect):
            # ClientDisconnect: the phone dropped off mid-upload. Nobody reads this answer, but
            # it is an everyday event, not a server error with a traceback.
            raise ApiError(400, ErrorCode.INVALID_ONBOARDING, UNREADABLE_FORM_MESSAGE) from None
        try:
            front = await _read_photo(form.get("front_image"), "front")
            back = await _read_photo(form.get("back_image"), "back")
            try:
                updated = await submit_onboarding(
                    session,
                    user,
                    storage_root=config.ID_CARD_STORAGE_DIR,
                    consent=form.get("consent") == "true",
                    front=front,
                    back=back,
                )
            except ApiError as exc:
                if exc.status_code == 503 and exc.error_code == ErrorCode.SERVICE_UNAVAILABLE:
                    await refund_request_hit(
                        request, session, config, "onboarding_upload", str(user.id)
                    )
                raise
        finally:
            await form.close()
        return await build_me_response(updated, settings, session)
    finally:
        _UPLOAD_SLOTS.release()
