"""Email problems for Super admins: ``/admin/email-outbox`` (api-design.md; #81, ADR-005).

Reads need ``VIEW_AUDIT_LOG`` (the Activity log's permission), the retry ``MANAGE_SETUP``; both
are Super admin only. Responses never carry ``payload`` or the raw ``last_error``.
"""

import uuid
from datetime import date, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_app_config, get_now, get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
from app.core.config import AppConfig
from app.models.enums import AuditAction, EmailStatus, EmailTemplate
from app.models.user import User
from app.schemas.email_outbox import EmailOutboxItem, EmailOutboxList, EmailOutboxSummary
from app.services import email_outbox_admin as service

router = APIRouter(prefix="/admin/email-outbox", tags=["admin-email-outbox"])

MAX_PAGE_SIZE = 100


@router.get(
    "/summary",
    response_model=EmailOutboxSummary,
    dependencies=[Depends(require_permission(Permission.VIEW_AUDIT_LOG))],
    summary="Email queue numbers and the last run of each daily job",
)
async def email_outbox_summary(
    session: Annotated[AsyncSession, Depends(get_session)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> EmailOutboxSummary:
    """Super admins only. ``failed_last_7_days`` counts ``FAILED`` rows created in 7 days."""
    response.headers["Cache-Control"] = NO_STORE
    return await service.get_summary(session, now=now, daily_limit=config.EMAIL_DAILY_LIMIT)


@router.get(
    "",
    response_model=EmailOutboxList,
    dependencies=[Depends(require_permission(Permission.VIEW_AUDIT_LOG))],
    summary="Emails in the outbox, newest first (no payloads or bodies)",
)
async def list_email_outbox(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
    status: Annotated[EmailStatus | None, Query()] = None,
    template: Annotated[EmailTemplate | None, Query()] = None,
    from_date: Annotated[date | None, Query()] = None,
    to_date: Annotated[date | None, Query()] = None,
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = 25,
) -> EmailOutboxList:
    """Filter by status, template and the IST date range (inclusive) of ``created_at``."""
    response.headers["Cache-Control"] = NO_STORE
    return await service.list_emails(
        session,
        status=status,
        template=template,
        from_date=from_date,
        to_date=to_date,
        page=page,
        page_size=page_size,
    )


@router.post(
    "/{email_id}/retry",
    response_model=EmailOutboxItem,
    dependencies=[Depends(require_permission(Permission.MANAGE_SETUP))],
    summary="Try a failed email again",
    responses={404: {"description": "`NOT_FOUND`: no email with this id."}},
    openapi_extra=audit_actions(AuditAction.EMAIL_RETRIED),
)
async def retry_email(
    email_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> EmailOutboxItem:
    """Super admins only. A `FAILED` email goes back to `PENDING` with `attempts = 0`, due now;
    any other status returns the row unchanged (200, idempotent)."""
    response.headers["Cache-Control"] = NO_STORE
    return await service.retry_email(session, actor=actor, email_id=email_id, now=now)
