"""Sports & courts endpoints: ``/admin/sports`` (api-design.md; ADR-014, decision of 18 Dec 2026).

Super admins only (``MANAGE_SETUP``). A sport is a name and a number of whole courts. ``POST``
adds one; ``PATCH`` renames it, sets its number of courts or closes and reopens it; there is no
delete and no per-court endpoint. Retiring courts (a lower number) and closing a sport cancel
every booking on them that has not ended yet, in the same transaction, with one email per
student; ``?preview=true`` says how many first and saves nothing.
"""

from datetime import datetime
from typing import Annotated, Any, Final

from fastapi import APIRouter, Depends, Path, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_now, get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
from app.core.errors import ApiError, ErrorCode
from app.models.enums import AuditAction
from app.models.user import User
from app.schemas.booking import INT4_MAX, INT4_MIN
from app.schemas.sports_admin import (
    AdminSport,
    CreateSportRequest,
    SportChangePreview,
    SportChangeResult,
    UpdateSportRequest,
)
from app.services import sports_admin as sports_service

router = APIRouter(
    prefix="/admin",
    tags=["admin-sports"],
    dependencies=[Depends(require_permission(Permission.MANAGE_SETUP))],
)

# ``sports.id`` is a PostgreSQL INTEGER: an id it cannot hold is a 422.
IntId = Annotated[int, Path(ge=INT4_MIN, le=INT4_MAX)]
REPEATED_PREVIEW_MESSAGE: Final = "Send preview only once."


def _preview(
    request: Request,
    preview: Annotated[
        bool,
        Query(
            description="What the same body would cancel (counts and a sample); saves nothing. "
            "Sent more than once, a 422."
        ),
    ] = False,
) -> bool:
    """``?preview=``, at most once: ``?preview=true&preview=false`` must never save a change.

    FastAPI would read only the last value, so a client that asked for a preview could change
    the courts for real; a repeated parameter is a ``422`` instead.
    """
    if len(request.query_params.getlist("preview")) > 1:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, REPEATED_PREVIEW_MESSAGE)
    return preview


Preview = Annotated[bool, Depends(_preview)]

_DUPLICATE: dict[int | str, dict[str, Any]] = {
    409: {"description": "`DUPLICATE_RESOURCE`: another sport has that name (any case)."}
}
_NOT_FOUND: dict[int | str, dict[str, Any]] = {404: {"description": "`NOT_FOUND`."}}


@router.get(
    "/sports",
    response_model=list[AdminSport],
    summary="Every sport, open or closed, with its number of courts and upcoming bookings",
)
async def list_sports(
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> list[AdminSport]:
    """Two queries however many sports: ``court_count`` is the open courts, and
    ``upcoming_bookings_count`` the ``CONFIRMED`` bookings that have not ended."""
    response.headers["Cache-Control"] = NO_STORE
    return await sports_service.list_admin_sports(session, now)


@router.post(
    "/sports",
    response_model=AdminSport,
    status_code=status.HTTP_201_CREATED,
    responses=_DUPLICATE,
    summary="Add a sport with its courts",
    openapi_extra=audit_actions(AuditAction.SPORT_CREATED),
)
async def create_sport(
    body: CreateSportRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
) -> AdminSport:
    """Name trimmed, 1-50 characters, unique ignoring case; ``court_count`` 1-20.

    Makes the sport and "Court 1" to "Court N" (whole courts) in one transaction.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await sports_service.create_sport(
        session, actor=actor, name=body.name, court_count=body.court_count
    )


@router.patch(
    "/sports/{sport_id}",
    response_model=SportChangeResult | SportChangePreview,
    responses=_DUPLICATE | _NOT_FOUND,
    summary="Rename a sport, set its number of courts, close or reopen it",
    openapi_extra=audit_actions(AuditAction.SPORT_UPDATED),
)
async def update_sport(
    sport_id: IntId,
    body: UpdateSportRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    preview: Preview,
) -> SportChangeResult | SportChangePreview:
    """Partial update; the number of courts is absolute, so a repeated request changes nothing.

    A higher ``court_count`` reopens retired courts (lowest number first), then makes new ones; a
    lower one retires the highest-numbered. Retiring courts, or closing the sport
    (``is_active: false``), cancels every ``CONFIRMED`` booking on them that has not ended (a game
    in progress too) as ``CANCELLED_BY_ADMIN``, gives the students their daily limit back and
    queues one email each, in one transaction. ``?preview=true`` returns the counts first.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await sports_service.update_sport(
        session,
        actor=actor,
        sport_id=sport_id,
        changes=body.model_dump(exclude_unset=True),
        preview=preview,
        now=now,
    )
