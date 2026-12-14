"""Block courts endpoints under ``/admin/blocks`` (api-design.md "Block Courts"; #64).

Super admins and Reception admins (``BLOCK_COURTS``). The clash previews (#65) write nothing
and take no lock.
"""

import uuid
from datetime import date
from typing import Annotated, Any, Final

from fastapi import APIRouter, Depends, Query, Request, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
from app.core.errors import ApiError, ErrorCode
from app.models.enums import AuditAction
from app.models.user import User
from app.schemas.blocks import (
    BlockCreated,
    BlockCreatePreview,
    BlockCreateRequest,
    BlockDeleted,
    BlockList,
    BlockScope,
    BlockUpdated,
    BlockUpdatePreview,
    BlockUpdateRequest,
)
from app.schemas.booking import INT4_MAX
from app.services import blocks as blocks_service

router = APIRouter(
    prefix="/admin/blocks",
    tags=["admin-blocks"],
    dependencies=[Depends(require_permission(Permission.BLOCK_COURTS))],
)

_RANGE: dict[int | str, dict[str, Any]] = {
    400: {"description": "`INVALID_BLOCK_RANGE`; `details.field` names the field."},
    404: {"description": "`NOT_FOUND`: unknown court or block."},
    409: {"description": "`SLOT_UNAVAILABLE`: overlaps another block on the same court."},
}
REPEATED_SCOPE_MESSAGE: Final = "Send scope only once."


def _scope(
    request: Request,
    scope: Annotated[
        BlockScope,
        Query(description="`series` = every row of the series not yet ended. Sent twice, a 422."),
    ] = "single",
) -> BlockScope:
    """``?scope=``, at most once: FastAPI would read only the last value, so
    ``?scope=single&scope=series`` would delete or move a whole series."""
    if len(request.query_params.getlist("scope")) > 1:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, REPEATED_SCOPE_MESSAGE)
    return scope


Scope = Annotated[BlockScope, Depends(_scope)]


@router.get("", response_model=BlockList, summary="List blocks")
async def list_blocks(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
    venue_id: Annotated[int | None, Query(ge=1, le=INT4_MAX)] = None,
    from_date: date | None = None,
    to_date: date | None = None,
) -> BlockList:
    """Blocks ending on or after ``from_date`` (default today), by start time, at most 2000."""
    response.headers["Cache-Control"] = NO_STORE
    return await blocks_service.list_blocks(
        session, venue_id=venue_id, from_date=from_date, to_date=to_date
    )


@router.post(
    "/preview",
    response_model=BlockCreatePreview,
    responses={k: v for k, v in _RANGE.items() if k != 409},
    summary="Preview who a new block would affect",
    # Writes no audit entry itself; names the action it previews so the #32 check passes.
    openapi_extra=audit_actions(AuditAction.BLOCK_CREATED),
)
async def preview_blocks(
    body: BlockCreateRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> BlockCreatePreview:
    """Read-only: affected bookings and students, plus clashes with existing blocks."""
    response.headers["Cache-Control"] = NO_STORE
    return await blocks_service.preview_create(session, body)


@router.post(
    "",
    response_model=BlockCreated,
    status_code=status.HTTP_201_CREATED,
    responses=_RANGE,
    summary="Block courts (once, on dates, or weekly)",
    openapi_extra=audit_actions(AuditAction.BLOCK_CREATED),
)
async def create_blocks(
    body: BlockCreateRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
) -> BlockCreated:
    """Cancels every overlapping booking and emails each student, in one transaction."""
    response.headers["Cache-Control"] = NO_STORE
    return await blocks_service.create_blocks(session, actor=actor, request=body)


@router.patch(
    "/{block_id}",
    response_model=BlockUpdated | BlockUpdatePreview,
    responses=_RANGE,
    summary="Edit one block or a whole series",
    openapi_extra=audit_actions(AuditAction.BLOCK_UPDATED),
)
async def update_block(
    block_id: uuid.UUID,
    body: BlockUpdateRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
    scope: Scope,
) -> BlockUpdated | BlockUpdatePreview:
    """Only ``confirm: true`` writes; otherwise the clash preview is returned and nothing is
    written."""
    response.headers["Cache-Control"] = NO_STORE
    if not body.confirm:
        return await blocks_service.preview_update(
            session, block_id=block_id, scope=scope, body=body
        )
    return await blocks_service.update_block(
        session, actor=actor, block_id=block_id, scope=scope, body=body
    )


@router.delete(
    "/{block_id}",
    response_model=BlockDeleted,
    responses=_RANGE,
    summary="Remove one block or the future rows of a series",
    openapi_extra=audit_actions(AuditAction.BLOCK_DELETED),
)
async def delete_block(
    block_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
    scope: Scope,
) -> BlockDeleted:
    """Ended blocks can't be deleted; bookings the block cancelled stay cancelled."""
    response.headers["Cache-Control"] = NO_STORE
    return await blocks_service.delete_block(session, actor=actor, block_id=block_id, scope=scope)
