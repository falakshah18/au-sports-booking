"""Staff-only ID photo streaming: ``GET /admin/users/{id}/id-card/{side}`` (#36).

The ``REVIEW_IDS`` dependency runs before anything else, so no file is touched for a caller
without the permission. The photo is streamed from the private storage; the response is never
cacheable and carries no ``ETag`` or ``Last-Modified``. No storage path appears in the response.
"""

import os
import uuid
from collections.abc import AsyncIterator
from typing import Annotated, BinaryIO, Final

import anyio.to_thread
from fastapi import APIRouter, Depends, Response, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_app_config, get_session
from app.auth.dependencies import NO_STORE, CurrentUser
from app.auth.permissions import Permission, require_permission
from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.models.enums import AuditAction
from app.services import id_photos as id_photos_service

router = APIRouter(
    prefix="/admin/users",
    tags=["admin-users"],
    dependencies=[Depends(require_permission(Permission.REVIEW_IDS))],
)

# Deleting photos is Super admin only (DELETE_ID_PHOTOS), whatever id_approver_roles says, so it
# has its own router without the REVIEW_IDS dependency.
delete_router = APIRouter(
    prefix="/admin/users",
    tags=["admin-users"],
    dependencies=[Depends(require_permission(Permission.DELETE_ID_PHOTOS))],
)

CHUNK_BYTES: Final = 64 * 1024

PHOTO_HEADERS: Final = {
    "Cache-Control": "no-store, private",
    "Pragma": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    # frame-ancestors too: a route-set CSP replaces the API middleware's default (#31).
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
}


async def _stream(handle: BinaryIO) -> AsyncIterator[bytes]:
    try:
        while chunk := await anyio.to_thread.run_sync(handle.read, CHUNK_BYTES):
            yield chunk
    finally:
        handle.close()


@router.get(
    "/{user_id}/id-card/{side}",
    response_class=Response,
    responses={200: {"content": {"image/webp": {}}, "description": "The ID photo (WebP)."}},
    summary="Stream one ID card photo (front or back) to an ID approver",
)
async def get_id_card_photo(
    user_id: uuid.UUID,
    side: str,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
) -> StreamingResponse:
    """ID approvers only. ``side`` is ``front`` or ``back``; every miss is ``404 NOT_FOUND``."""
    handle = await id_photos_service.open_student_photo(
        session,
        actor_id=user.id,
        student_id=user_id,
        side=side,
        storage_root=config.ID_CARD_STORAGE_DIR,
    )
    try:
        size = os.fstat(handle.fileno()).st_size
    except OSError:
        handle.close()
        raise ApiError(404, ErrorCode.NOT_FOUND, id_photos_service.NOT_FOUND_MESSAGE) from None
    headers = {
        **PHOTO_HEADERS,
        "Content-Length": str(size),
        "Content-Disposition": f'inline; filename="id-{side}.webp"',
    }
    return StreamingResponse(_stream(handle), media_type="image/webp", headers=headers)


@delete_router.delete(
    "/{user_id}/id-card",
    status_code=status.HTTP_204_NO_CONTENT,
    summary="Delete a student's stored ID photos on request (Super admin)",
    openapi_extra=audit_actions(AuditAction.ID_PHOTOS_DELETED),
)
async def delete_id_card_photos(
    user_id: uuid.UUID,
    user: CurrentUser,
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    response: Response,
) -> None:
    """Permanent. ``404 NOT_FOUND`` for staff, unknown ids and students without photos."""
    response.headers["Cache-Control"] = NO_STORE
    await id_photos_service.delete_student_photos(
        session, actor=user, student_id=user_id, storage_root=config.ID_CARD_STORAGE_DIR
    )
