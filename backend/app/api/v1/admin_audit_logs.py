"""Activity log endpoint ``GET /admin/audit-logs`` (api-design.md "History & Activity Log"; #71).

Super admins and Admins (``VIEW_AUDIT_LOG``). Read-only on purpose: audit rows are written only by
``record_audit()`` inside the service that makes a change, and the table is append-only.
``format=csv`` / ``xlsx`` download every row the page would list for the same filters
(``app/services/activity_export.py``).
"""

import uuid
from datetime import date
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import Permission, require_permission
from app.models.enums import AuditAction, AuditTarget
from app.models.user import User
from app.schemas.audit_logs import AuditLogList
from app.services import activity_export, activity_log
from app.services.spreadsheets import (
    CLIENT_CLOSED_REQUEST,
    CSV_TYPE,
    XLSX_TYPE,
    ClientGoneError,
    attachment,
    read_chunks,
)

# One object for the router and the handler, so FastAPI runs the permission check once.
VIEW_AUDIT_LOG = require_permission(Permission.VIEW_AUDIT_LOG)

router = APIRouter(
    prefix="/admin/audit-logs",
    tags=["admin-audit-logs"],
    dependencies=[Depends(VIEW_AUDIT_LOG)],
)

MAX_PAGE_SIZE = 100
# Repeated action_type values (decision G33): any of them. More than this is refused (422).
MAX_ACTION_TYPES = 100


@router.get(
    "",
    response_model=AuditLogList,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        200: {
            "description": "`format=json` (default): a page; `csv` / `xlsx`: every matching row.",
            "content": {CSV_TYPE.split(";")[0]: {}, XLSX_TYPE: {}},
        },
        403: {"description": "`FORBIDDEN`: students never see the Activity log."},
        422: {"description": "`VALIDATION_ERROR`: bad filter, or a download over the row limit."},
    },
    summary="Activity log: every staff change, newest first, with a plain-English summary; "
    "CSV / Excel download",
)
async def list_audit_logs(
    user: Annotated[User, Depends(VIEW_AUDIT_LOG)],
    session: Annotated[AsyncSession, Depends(get_session)],
    request: Request,
    response: Response,
    actor_id: Annotated[uuid.UUID | None, Query()] = None,
    action_type: Annotated[
        list[AuditAction] | None,
        Query(
            max_length=MAX_ACTION_TYPES,
            description="Repeat to match any of several actions (decision G33).",
        ),
    ] = None,
    target_type: Annotated[AuditTarget | None, Query()] = None,
    target_id: Annotated[str | None, Query(min_length=1, max_length=64)] = None,
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
    q: Annotated[
        str | None,
        Query(
            description="Case-insensitive literal search; trimmed length must be 2-100 characters."
        ),
    ] = None,
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = 25,
    format: Annotated[Literal["json", "csv", "xlsx"], Query()] = "json",
) -> AuditLogList | Response:
    """Filter by actor, actions (any of the repeated ``action_type``), target, IST date range
    (inclusive) and ``q``. Staff with ``VIEW_AUDIT_LOG`` (Super admins and Admins).

    ``format=csv`` / ``xlsx`` ignore ``page`` and ``page_size`` and download every matching row,
    newest first (at most 100,000; ``422`` above that).
    """
    if format == "json":
        response.headers["Cache-Control"] = NO_STORE
        return await activity_log.list_activity(
            session,
            actor_id=actor_id,
            action_types=action_type or (),
            target_type=target_type,
            target_id=target_id,
            from_date=from_date,
            to_date=to_date,
            q=q,
            page=page,
            page_size=page_size,
        )

    filters = activity_log.build_filters(
        actor_id=actor_id,
        action_types=action_type or (),
        target_type=target_type,
        target_id=target_id,
        from_date=from_date,
        to_date=to_date,
        q=q,
    )
    row_count = await activity_export.count_for_export(session, filters)
    activity_export.log_export(
        actor_id=user.id,
        fmt=format,
        filters=filters,
        from_date=from_date,
        to_date=to_date,
        row_count=row_count,
    )
    headers = {
        "Cache-Control": NO_STORE,
        "Content-Disposition": attachment(
            activity_export.export_filename(from_date, to_date, format)
        ),
    }
    if format == "csv":
        return StreamingResponse(
            activity_export.csv_chunks(session, filters), media_type=CSV_TYPE, headers=headers
        )
    try:
        file = await activity_export.xlsx_file(
            session, filters, client_gone=request.is_disconnected
        )
    except ClientGoneError:
        return Response(status_code=CLIENT_CLOSED_REQUEST)
    return StreamingResponse(read_chunks(file), media_type=XLSX_TYPE, headers=headers)
