"""Staff booking views under ``/admin/bookings`` (api-design.md "Today & Bookings").

``GET /admin/bookings/today`` (#63) and ``GET /admin/bookings/roster`` (#55). The overrides
(#56, #57) and the manual booking add their routes here; each route declares its own permission,
because the views need ``VIEW_BOOKINGS`` and the actions ``MANAGE_BOOKINGS``.
"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response
from pydantic import AwareDatetime
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_now, get_session, get_settings
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import Permission, require_permission
from app.models.enums import AuditAction
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.booking import INT4_MAX, INT4_MIN
from app.schemas.booking_override import BookingOverrideRequest, BookingOverrideResult
from app.schemas.dates import IsoDate
from app.schemas.roster import RosterSlot
from app.schemas.today_board import TodayBoard
from app.services.booking_overrides import override_booking
from app.services.roster import get_roster
from app.services.today_board import get_today_board

router = APIRouter(prefix="/admin/bookings", tags=["admin-bookings"])


@router.get(
    "/today",
    response_model=TodayBoard,
    dependencies=[Depends(require_permission(Permission.VIEW_BOOKINGS))],
    responses=UNAUTHENTICATED_RESPONSE
    | {
        403: {"description": "`FORBIDDEN`: students never see the board."},
        404: {"description": "`NOT_FOUND`: unknown `sport_id`."},
    },
    summary="Today board: every court and slot of a date with counts and players",
)
async def read_today_board(
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    date: Annotated[
        IsoDate | None, Query(description="IST date (YYYY-MM-DD only); defaults to today.")
    ] = None,
    sport_id: Annotated[
        int | None, Query(ge=INT4_MIN, le=INT4_MAX, description="Only this sport's courts.")
    ] = None,
) -> TodayBoard:
    """All staff (``VIEW_BOOKINGS``); View only gets the same data as the admins.

    Each court's slots carry the counts and players (every field) of
    ``GET /admin/bookings/roster``, so the roster panel needs no other request.
    Any date is allowed; there is no name search (the page filters ``players`` itself).
    """
    response.headers["Cache-Control"] = NO_STORE
    return await get_today_board(session, settings, now, day=date, sport_id=sport_id)


@router.get(
    "/roster",
    response_model=RosterSlot,
    dependencies=[Depends(require_permission(Permission.VIEW_BOOKINGS))],
    responses=UNAUTHENTICATED_RESPONSE
    | {
        403: {"description": "`FORBIDDEN`: students never see rosters."},
        404: {"description": "`NOT_FOUND`: unknown court, or `start` is not a slot start."},
    },
    summary="Who is playing in one court's slot",
)
async def read_roster(
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    venue_id: Annotated[int, Query(ge=INT4_MIN, le=INT4_MAX)],
    start: Annotated[
        AwareDatetime,
        Query(description="Slot start in ISO 8601 with a UTC offset: 2026-12-11T16:00:00+05:30."),
    ],
) -> RosterSlot:
    """All staff (``VIEW_BOOKINGS``); View only gets the same data as the admins.

    Players are the slot's ``CONFIRMED`` and ``NO_SHOW`` bookings with name, email, programme
    and admission year. ``start`` must be a slot (or blocked segment) start on that court.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await get_roster(session, venue_id, start, now, settings=settings)


@router.post(
    "/{booking_id}/override",
    response_model=BookingOverrideResult,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        400: {
            "description": "`INVALID_OVERRIDE` (a cancel reason missing or not 5-500 characters, "
            "or the booking changed or ended) or `NO_SHOW_TOO_EARLY` (`details.allowed_from`)."
        },
        403: {"description": "`FORBIDDEN_ROLE` (View only), `FORBIDDEN` or `CSRF_FAILED`."},
        404: {"description": "`NOT_FOUND`: unknown booking."},
        409: {
            "description": "Undo only: `ALREADY_BOOKED_THIS_SLOT` or `SLOT_FULL` (the freed spot "
            "was taken); while the game runs also `SLOT_UNAVAILABLE` (court closed or blocked)."
        },
    },
    summary="Staff override of one booking: no-show, undo a no-show, or cancel with a reason",
    openapi_extra=audit_actions(
        AuditAction.BOOKING_NO_SHOW,
        AuditAction.BOOKING_NO_SHOW_UNDONE,
        AuditAction.BOOKING_CANCELLED_BY_STAFF,
    ),
)
async def override_booking_route(
    body: BookingOverrideRequest,
    booking_id: Annotated[uuid.UUID, Path()],
    actor: Annotated[User, Depends(require_permission(Permission.MANAGE_BOOKINGS))],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> BookingOverrideResult:
    """Super admin or Reception admin (``MANAGE_BOOKINGS``); booking-engine.md §4.

    ``NO_SHOW`` / ``UNDO_NO_SHOW`` (#56) send no email and leave the quota alone; a no-show can
    be undone until midnight IST the same day while a spot is free (409 if it was re-taken).
    ``CANCEL`` (#57) needs a ``reason`` the student will read (5-500 characters after cleaning):
    the booking becomes ``CANCELLED_BY_ADMIN``, the student's quota and the spot come back, and
    one email is queued.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await override_booking(
        session, actor=actor, booking_id=booking_id, action=body.action, reason=body.reason, now=now
    )
