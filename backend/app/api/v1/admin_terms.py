"""Rules & regulations endpoints under ``/admin/terms`` (R3, #89). Super admins only
(``MANAGE_SETUP``)."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
from app.models.enums import AuditAction
from app.models.user import User
from app.schemas.terms import AdminTerms, PublishTermsRequest
from app.services import admin_terms as terms_service

router = APIRouter(
    prefix="/admin/terms",
    tags=["admin-terms"],
    dependencies=[Depends(require_permission(Permission.MANAGE_SETUP))],
)


@router.get("", response_model=AdminTerms, summary="The rules & regulations students agree to now")
async def read_admin_terms(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AdminTerms:
    """Super admins only: the current version, its rules and who published it and when."""
    response.headers["Cache-Control"] = NO_STORE
    return await terms_service.get_admin_terms(session)


@router.post(
    "",
    response_model=AdminTerms,
    status_code=status.HTTP_201_CREATED,
    summary="Publish new rules & regulations as a new version",
    openapi_extra=audit_actions(AuditAction.TERMS_PUBLISHED),
)
async def publish_admin_terms(
    body: PublishTermsRequest,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    response: Response,
) -> AdminTerms:
    """Super admins only. The body is the complete list of editable rules (the locked eligibility
    rule is always kept first) and ``based_on_version``, the version the editor was opened on.
    ``201`` with the new version; rules identical to the current ones are a ``200`` no-op (nothing
    published, no audit row); ``409 TERMS_VERSION_CHANGED`` when someone else published since.
    Every student then accepts the new version at their next sign-in."""
    response.headers["Cache-Control"] = NO_STORE
    terms, created = await terms_service.publish_terms(
        session, actor=actor, rules=body.rules, based_on_version=body.based_on_version
    )
    if not created:
        response.status_code = status.HTTP_200_OK
    return terms
