"""Courts & spots endpoints: ``/admin/sports`` and ``/admin/venues`` (api-design.md; #66).

Super admins only (``MANAGE_SETUP``). No delete: closing a court or sport is how it is retired.
"""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Path, Query, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_now, get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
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
Preview = Annotated[
    bool,
    Query(description='With `{"is_active": false}`: what closing would cancel; saves nothing.'),
]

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
    summary="Rename a sport, set its overrides, open or close it",
    openapi_extra=audit_actions(AuditAction.SPORT_UPDATED),
)
async def update_sport(
    sport_id: IntId,
    body: UpdateSportRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    preview: Preview = False,
) -> SportUpdateResult | ClosurePreview:
    """Partial update. Closing cancels the sport's future bookings and emails the students."""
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
    summary="Rename a court, change its capacity, open or close it",
    openapi_extra=audit_actions(AuditAction.VENUE_UPDATED),
)
async def update_venue(
    venue_id: IntId,
    body: UpdateVenueRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    preview: Preview = False,
) -> VenueUpdateResult | ClosurePreview:
    """Partial update; a new capacity applies to new bookings only and never cancels."""
    response.headers["Cache-Control"] = NO_STORE
    return await setup_service.update_venue(
        session,
        actor=actor,
        venue_id=venue_id,
        changes=body.model_dump(exclude_unset=True),
        preview=preview,
        now=now,
    )
