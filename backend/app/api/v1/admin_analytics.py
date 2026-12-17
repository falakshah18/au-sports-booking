"""Usage analytics under ``/admin`` for History & export (api-design.md; #73).

``VIEW_DASHBOARD``: every staff role. Read-only, aggregates only, so no audit row.
"""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now, get_session, get_settings
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import Permission, require_permission
from app.models.system_settings import SystemSettings
from app.schemas.analytics import AnalyticsOut
from app.schemas.dates import IsoDate
from app.services.analytics import get_analytics

router = APIRouter(
    prefix="/admin",
    tags=["admin-analytics"],
    dependencies=[Depends(require_permission(Permission.VIEW_DASHBOARD))],
)


@router.get(
    "/analytics",
    response_model=AnalyticsOut,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        403: {"description": "`FORBIDDEN`: the caller is a student, not staff."},
        422: {
            "description": "`VALIDATION_ERROR`: a date is missing or malformed, `from_date` is "
            "after `to_date`, or the range is longer than 366 days."
        },
    },
    summary="Usage analytics for a date range: totals, monthly, by court/hour/weekday, utilisation",
)
async def read_analytics(
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    from_date: Annotated[IsoDate, Query(description="IST, inclusive.")],
    to_date: Annotated[IsoDate, Query(description="IST, inclusive; at most 366 days after.")],
) -> AnalyticsOut:
    """All staff. Bookings are grouped by their IST booking date."""
    response.headers["Cache-Control"] = NO_STORE
    return await get_analytics(session, settings=settings, first=from_date, last=to_date, now=now)
