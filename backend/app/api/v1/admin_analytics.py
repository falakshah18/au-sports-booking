"""Usage analytics under ``/admin`` for History & export (api-design.md; #73).

``VIEW_DASHBOARD``: every staff role. Read-only, aggregates only, so no audit row.
"""

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now, get_session, get_settings
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import Permission, require_permission
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.schemas.analytics import AnalyticsOut
from app.schemas.dates import IsoDate
from app.services import analytics_export
from app.services.analytics import get_analytics
from app.services.spreadsheets import CSV_TYPE, XLSX_TYPE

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
        200: {
            "description": (
                "`format=json` (default): aggregates; `csv` / `xlsx`: downloadable usage stats."
            ),
            "content": {CSV_TYPE.split(";")[0]: {}, XLSX_TYPE: {}},
        },
        403: {"description": "`FORBIDDEN`: the caller is a student, not staff."},
        422: {
            "description": "`VALIDATION_ERROR`: a date is missing or malformed, `from_date` is "
            "after `to_date`, or the range is longer than 366 days."
        },
    },
    summary="Usage analytics for a date range, and CSV / Excel download",
)
async def read_analytics(
    user: Annotated[User, Depends(require_permission(Permission.VIEW_DASHBOARD))],
    settings: Annotated[SystemSettings, Depends(get_settings)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    from_date: Annotated[IsoDate, Query(description="IST, inclusive.")],
    to_date: Annotated[IsoDate, Query(description="IST, inclusive; at most 366 days after.")],
    format: Annotated[Literal["json", "csv", "xlsx"], Query()] = "json",
) -> AnalyticsOut | StreamingResponse:
    """All staff. Bookings are grouped by their IST booking date."""
    analytics = await get_analytics(
        session, settings=settings, first=from_date, last=to_date, now=now
    )
    if format == "json":
        response.headers["Cache-Control"] = NO_STORE
        return analytics

    analytics_export.log_export(actor_id=user.id, fmt=format, from_date=from_date, to_date=to_date)
    headers = {
        "Cache-Control": NO_STORE,
        "Content-Disposition": analytics_export.attachment(
            analytics_export.export_filename(from_date, to_date, format)
        ),
    }
    if format == "csv":
        return StreamingResponse(
            analytics_export.csv_chunks(analytics), media_type=CSV_TYPE, headers=headers
        )
    file = await analytics_export.xlsx_file(analytics)
    return StreamingResponse(
        analytics_export.read_chunks(file), media_type=XLSX_TYPE, headers=headers
    )
