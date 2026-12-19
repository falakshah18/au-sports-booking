"""Student reads of their own bookings: ``GET /me/bookings``, ``GET /me/quota/today`` (#53)."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now, get_settings
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE, CurrentUser
from app.db.session import get_session
from app.models.system_settings import SystemSettings
from app.schemas.dates import IsoDate
from app.schemas.my_bookings import PAST_LIMIT_DEFAULT, PAST_LIMIT_MAX, MyBookingsOut, QuotaOut
from app.services.my_bookings import get_my_bookings, get_quota_today

router = APIRouter(tags=["booking"])


@router.get(
    "/me/bookings",
    response_model=MyBookingsOut,
    responses=UNAUTHENTICATED_RESPONSE,
    summary="My upcoming and past bookings (counts only)",
)
async def read_my_bookings(
    user: CurrentUser,
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    past_limit: Annotated[int, Query(ge=1, le=PAST_LIMIT_MAX)] = PAST_LIMIT_DEFAULT,
) -> MyBookingsOut:
    """Any signed-in user, staff included (ADR-017). Only the caller's own bookings."""
    response.headers["Cache-Control"] = NO_STORE
    return await get_my_bookings(session, settings, user, now, past_limit)


@router.get(
    "/me/quota/today",
    response_model=QuotaOut,
    responses=UNAUTHENTICATED_RESPONSE
    | {400: {"description": "`INVALID_WINDOW`: `date` is outside the booking window."}},
    summary="Used vs. available daily quota",
)
async def read_my_quota(
    user: CurrentUser,
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    date: Annotated[IsoDate | None, Query(description="IST date; defaults to today.")] = None,
) -> QuotaOut:
    """Any signed-in user, with the same quota rules as ``GET /slots`` and ``POST /bookings``."""
    response.headers["Cache-Control"] = NO_STORE
    return await get_quota_today(session, settings, user, date, now)
