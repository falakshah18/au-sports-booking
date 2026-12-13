"""Courts & spots endpoints: ``/admin/sports`` and ``/admin/venues`` (api-design.md; #66).

Super admins only (``MANAGE_SETUP``). "Add new sport" and "Add new court" are the two ``POST``
routes (R2). No delete: closing a court (``is_active: false``) is how it is retired, shown in the
UI as "Permanently retire court" behind a warning popup fed by ``?preview=true`` (H23). Closing
cancels every booking on it that has not ended yet; reopening restores none of them. A court
closed for a repair is blocked for the day instead (F23): there is no "closed reason".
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
from app.schemas.setup import (
    AdminSport,
    AdminVenue,
    ClosurePreview,
    CreateSportRequest,
    CreateVenueRequest,
    SportUpdateResult,
    UpdateSportRequest,
    UpdateVenueRequest,
    VenueUpdateResult,
)
from app.services import setup as setup_service

router = APIRouter(
    prefix="/admin",
    tags=["admin-courts"],
    dependencies=[Depends(require_permission(Permission.MANAGE_SETUP))],
)

# ``sports.id`` and ``venues.id`` are PostgreSQL INTEGERs: an id they cannot hold is a 422.
IntId = Annotated[int, Path(ge=INT4_MIN, le=INT4_MAX)]
REPEATED_PREVIEW_MESSAGE: Final = "Send preview only once."


def _preview(
    request: Request,
    preview: Annotated[
        bool,
        Query(
            description='With `{"is_active": false}`: what closing would cancel; saves nothing. '
            "Sent more than once, a 422."
        ),
    ] = False,
) -> bool:
    """``?preview=``, at most once: ``?preview=true&preview=false`` must never save a closure.

    FastAPI would read only the last value, so a client that asked for a preview could close a
    court for real; a repeated parameter is a ``422`` instead.
    """
    if len(request.query_params.getlist("preview")) > 1:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, REPEATED_PREVIEW_MESSAGE)
    return preview


Preview = Annotated[bool, Depends(_preview)]

_DUPLICATE: dict[int | str, dict[str, Any]] = {
    409: {"description": "`DUPLICATE_RESOURCE` (a name in use) or `SPORT_INACTIVE`."}
}
_NOT_FOUND: dict[int | str, dict[str, Any]] = {404: {"description": "`NOT_FOUND`."}}


@router.get(
    "/sports",
    response_model=list[AdminSport],
    summary="All sports with all their courts, open or closed",
)
async def list_sports(
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> list[AdminSport]:
    """Each court carries ``upcoming_bookings_count`` (``CONFIRMED`` bookings not yet ended)."""
    response.headers["Cache-Control"] = NO_STORE
    return await setup_service.list_admin_sports(session, now)


@router.post(
    "/sports",
    response_model=AdminSport,
    status_code=status.HTTP_201_CREATED,
    responses=_DUPLICATE,
    summary="Add a sport",
    openapi_extra=audit_actions(AuditAction.SPORT_CREATED),
)
async def create_sport(
    body: CreateSportRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
) -> AdminSport:
    """Name trimmed, 1-50 characters, unique ignoring case."""
    response.headers["Cache-Control"] = NO_STORE
    return await setup_service.create_sport(
        session,
        actor=actor,
        name=body.name,
        daily_quota_override=body.daily_quota_override,
        slot_duration_override=body.slot_duration_override,
        is_active=body.is_active,
    )


@router.patch(
    "/sports/{sport_id}",
    response_model=SportUpdateResult | ClosurePreview,
    responses=_DUPLICATE | _NOT_FOUND,
    summary="Rename a sport, set its overrides, open or close it (closing cancels its bookings)",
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
) -> SportUpdateResult | ClosurePreview:
    """Partial update. Closing cancels the sport's future bookings and emails the students.

    Closing (``is_active: false``) cancels every ``CONFIRMED`` booking on all its courts that has
    not ended (games in progress too) as ``CANCELLED_BY_ADMIN``, gives the students their daily
    limit back and queues one email each, in one transaction. Reopening restores nothing.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await setup_service.update_sport(
        session,
        actor=actor,
        sport_id=sport_id,
        changes=body.model_dump(exclude_unset=True),
        preview=preview,
        now=now,
    )


@router.post(
    "/venues",
    response_model=AdminVenue,
    status_code=status.HTTP_201_CREATED,
    responses=_DUPLICATE | _NOT_FOUND,
    summary="Add a court",
    openapi_extra=audit_actions(AuditAction.VENUE_CREATED),
)
async def create_venue(
    body: CreateVenueRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
) -> AdminVenue:
    """``capacity`` 1-50, default 1 (a whole court). ``409 SPORT_INACTIVE`` under a closed sport."""
    response.headers["Cache-Control"] = NO_STORE
    return await setup_service.create_venue(
        session,
        actor=actor,
        sport_id=body.sport_id,
        name=body.name,
        capacity=body.capacity,
        is_active=body.is_active,
    )


@router.patch(
    "/venues/{venue_id}",
    response_model=VenueUpdateResult | ClosurePreview,
    responses=_DUPLICATE | _NOT_FOUND,
    summary="Rename a court, change its capacity, or retire (close) or reopen it",
    openapi_extra=audit_actions(AuditAction.VENUE_UPDATED),
)
async def update_venue(
    venue_id: IntId,
    body: UpdateVenueRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    preview: Preview,
) -> VenueUpdateResult | ClosurePreview:
    """Partial update; a new capacity applies to new bookings only and never cancels.

    Retiring the court (``is_active: false``, "Permanently retire court" in the UI) cancels every
    ``CONFIRMED`` booking on it that has not ended (a game in progress too) as
    ``CANCELLED_BY_ADMIN`` with the reason "The sports office has closed <court> for bookings.",
    gives the students their daily limit back and queues one email each with that reason, in one
    transaction. ``?preview=true`` lists those bookings first and saves nothing. Reopening
    restores none of them; under a closed sport it is ``409 SPORT_INACTIVE``.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await setup_service.update_venue(
        session,
        actor=actor,
        venue_id=venue_id,
        changes=body.model_dump(exclude_unset=True),
        preview=preview,
        now=now,
    )
