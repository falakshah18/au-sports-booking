"""Privacy notice editing under ``/admin/privacy`` (21 Dec 2026). Super admins only
(``MANAGE_SETUP``); Admins get ``403``."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
from app.models.enums import AuditAction
from app.models.user import User
from app.schemas.privacy import AdminPrivacy, PublishPrivacyRequest
from app.services import admin_privacy as privacy_service

router = APIRouter(
    prefix="/admin/privacy",
    tags=["admin-privacy"],
    dependencies=[Depends(require_permission(Permission.MANAGE_SETUP))],
)


@router.get("", response_model=AdminPrivacy, summary="The privacy notice shown now")
async def read_admin_privacy(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AdminPrivacy:
    """Super admins only: the current version, its text and who published it and when."""
    response.headers["Cache-Control"] = NO_STORE
    return await privacy_service.get_admin_privacy(session)


@router.post(
    "",
    response_model=AdminPrivacy,
    status_code=status.HTTP_201_CREATED,
    summary="Publish a new privacy notice as a new version",
    openapi_extra=audit_actions(AuditAction.PRIVACY_PUBLISHED),
)
async def publish_admin_privacy(
    body: PublishPrivacyRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
) -> AdminPrivacy:
    """Super admins only. ``201`` with the new version; text identical to the current notice is a
    ``200`` no-op; ``409 PRIVACY_VERSION_CHANGED`` when someone else published since."""
    response.headers["Cache-Control"] = NO_STORE
    notice, created = await privacy_service.publish_privacy(
        session, actor=actor, body=body.body, based_on_version=body.based_on_version
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return notice
