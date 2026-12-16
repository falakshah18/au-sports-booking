"""Staff booking views under ``/admin/bookings`` (api-design.md "Today & Bookings").

``GET /admin/bookings/today`` (#63), ``GET /admin/bookings/roster`` (#55) and
``GET /admin/bookings/history`` (#70). The overrides
(#56, #57) and the manual booking (#284) add their routes here; each route declares its own
permission, because the views need ``VIEW_BOOKINGS`` and the actions ``MANAGE_BOOKINGS``.
"""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Path, Query, Response
from fastapi import status as http_status
from fastapi.responses import StreamingResponse
from pydantic import AwareDatetime
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_now, get_session, get_settings
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import Permission, require_permission
from app.core.rate_limit import rate_limit
from app.models.enums import AuditAction
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.booking import INT4_MAX, INT4_MIN, BookingOut
from app.schemas.booking_override import BookingOverrideRequest, BookingOverrideResult
from app.schemas.dates import IsoDate
from app.schemas.history import HistoryOutcome, HistoryPage, HistoryStatus
from app.schemas.manual_booking import ManualBookingCreate
from app.schemas.roster import RosterSlot
from app.schemas.today_board import TodayBoard
from app.services import booking_history
from app.services.booking_overrides import override_booking
from app.services.manual_booking import manual_book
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


# One object for the route and its limits, so FastAPI runs the permission check once and counts
# only staff it admitted (#30, decision G38/H9: per staff user and per booking, never per IP).
MANAGE_BOOKINGS = require_permission(Permission.MANAGE_BOOKINGS)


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
        429: {
            "description": "`RATE_LIMITED`: more than 60 overrides by this staff member, or 10 on "
            "this booking, in a minute; `Retry-After` gives the seconds to wait."
        },
    },
    dependencies=[
        Depends(rate_limit("staff_override", requires=MANAGE_BOOKINGS)),
        Depends(rate_limit("staff_override_booking", requires=MANAGE_BOOKINGS)),
    ],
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
    actor: Annotated[User, Depends(MANAGE_BOOKINGS)],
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


@router.post(
    "/manual",
    response_model=BookingOut,
    status_code=http_status.HTTP_201_CREATED,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        400: {
            "description": "`INVALID_WINDOW`: not an exact slot, a past day, or too close to the "
            "slot's end (the walk-in cutoff applies to staff too)."
        },
        403: {
            "description": "`FORBIDDEN_ROLE` (a staff role without the permission), `FORBIDDEN` "
            "(a student), `CSRF_FAILED`, or `ACCOUNT_UNVERIFIED` (the student's ID check is not "
            "approved, their access ends before that day, or they have not accepted the current "
            "terms)."
        },
        404: {"description": "`NOT_FOUND`: unknown court, unknown student, or `user_id` is staff."},
        409: {
            "description": "`SLOT_FULL`, `ALREADY_BOOKED_THIS_SLOT`, `SLOT_UNAVAILABLE` (court or "
            "sport closed, or blocked) or `QUOTA_EXCEEDED` (unless `bypass_quota`)."
        },
        429: {
            "description": "`RATE_LIMITED`: more than 60 manual bookings by this staff member in "
            "a minute; `Retry-After` gives the seconds to wait."
        },
    },
    dependencies=[Depends(rate_limit("staff_manual_booking", requires=MANAGE_BOOKINGS))],
    summary="Staff book one spot for a student, on any future day up to their access end",
    openapi_extra=audit_actions(AuditAction.BOOKING_MANUAL_CREATED),
)
async def create_manual_booking(
    body: ManualBookingCreate,
    actor: Annotated[User, Depends(MANAGE_BOOKINGS)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> BookingOut:
    """Super admin or Reception admin (``MANAGE_BOOKINGS``); booking-engine.md §3.

    The same transaction as ``POST /bookings``, for ``user_id`` (an approved student): any day from
    today up to the student's ``verified_until`` (``advance_booking_days`` does not apply), but a
    slot with less than ``walk_in_cutoff_mins`` left is refused for staff too. The quota is
    enforced unless ``bypass_quota`` is ``true``. One audit row, no email. ``201`` with the
    booking, as ``POST /bookings``.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await manual_book(
        session,
        actor=actor,
        user_id=body.user_id,
        venue_id=body.venue_id,
        start=body.start_time,
        end=body.end_time,
        bypass_quota=body.bypass_quota,
        now=now,
    )


CSV_TYPE = "text/csv; charset=utf-8"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@router.get(
    "/history",
    response_model=HistoryPage,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        200: {
            "description": "`format=json` (default): a page; `csv` / `xlsx`: every matching row.",
            "content": {CSV_TYPE.split(";")[0]: {}, XLSX_TYPE: {}},
        },
        403: {"description": "`FORBIDDEN`: students never see History."},
        422: {"description": "`VALIDATION_ERROR`: bad filter, or an export over the row limit."},
    },
    summary="Booking history with filters, and CSV / Excel download",
)
async def read_booking_history(
    user: Annotated[User, Depends(require_permission(Permission.VIEW_HISTORY))],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    user_id: Annotated[uuid.UUID | None, Query()] = None,
    sport_id: Annotated[int | None, Query(ge=INT4_MIN, le=INT4_MAX)] = None,
    venue_id: Annotated[int | None, Query(ge=INT4_MIN, le=INT4_MAX)] = None,
    status: Annotated[
        list[HistoryStatus] | None,
        Query(
            description="Repeat for several (any of them); `CANCELLED` means both cancelled "
            "statuses."
        ),
    ] = None,
    outcome: Annotated[HistoryOutcome | None, Query()] = None,
    from_date: Annotated[IsoDate | None, Query(description="IST, inclusive.")] = None,
    to_date: Annotated[IsoDate | None, Query(description="IST, inclusive.")] = None,
    q: Annotated[
        str | None, Query(description="Substring of the student's name or email, any case.")
    ] = None,
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=100)] = 25,
    format: Annotated[Literal["json", "csv", "xlsx"], Query()] = "json",
) -> HistoryPage | StreamingResponse:
    """All staff (``VIEW_HISTORY``), View only included. No dates means the last 30 days (IST).

    Newest start first. ``format=csv`` / ``xlsx`` ignore ``page`` and ``page_size`` and download
    every matching row (at most 100,000; ``422`` above that).
    """
    filters = booking_history.build_filters(
        now=now,
        user_id=user_id,
        sport_id=sport_id,
        venue_id=venue_id,
        status=status,
        outcome=outcome,
        from_date=from_date,
        to_date=to_date,
        q=q,
    )
    headers = {"Cache-Control": NO_STORE}
    if format == "json":
        response.headers["Cache-Control"] = NO_STORE
        return await booking_history.list_history(session, filters, page=page, page_size=page_size)

    row_count = await booking_history.count_for_export(session, filters)
    booking_history.log_export(actor_id=user.id, fmt=format, filters=filters, row_count=row_count)
    headers["Content-Disposition"] = (
        f'attachment; filename="{booking_history.export_filename(filters, format)}"'
    )
    if format == "csv":
        return StreamingResponse(
            booking_history.csv_chunks(session, filters), media_type=CSV_TYPE, headers=headers
        )
    file = await booking_history.xlsx_file(session, filters)
    return StreamingResponse(
        booking_history.read_chunks(file), media_type=XLSX_TYPE, headers=headers
    )
