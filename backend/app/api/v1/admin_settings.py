"""Booking rules endpoints under ``/admin/settings`` (api-design.md "Booking Rules"; #69)."""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.audit import audit_actions
from app.api.deps import get_now, get_session
from app.auth.dependencies import NO_STORE, get_current_user
from app.auth.permissions import Permission, require_permission
from app.models.enums import AuditAction
from app.models.user import User
from app.schemas.admin_settings import AdminSettings, SettingsUpdateResult
from app.services import admin_settings as settings_service

router = APIRouter(
    prefix="/admin/settings",
    tags=["admin-settings"],
    dependencies=[Depends(require_permission(Permission.MANAGE_SETUP))],
)

_PATCH_EXAMPLE = {
    "opening_time": "08:30",
    "walk_in_cutoff_mins": 15,
    "based_on_updated_at": "2026-12-11T15:55:00+05:30",
}


@router.get(
    "",
    response_model=AdminSettings,
    summary="Read every booking rule",
)
async def read_settings(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AdminSettings:
    """Super admins only. ``null`` is returned as is (``max_courts_per_day``: unlimited)."""
    response.headers["Cache-Control"] = NO_STORE
    return await settings_service.get_admin_settings(session)


@router.patch(
    "",
    response_model=SettingsUpdateResult,
    summary="Change one or more booking rules",
    responses={
        400: {
            "description": (
                "`INVALID_SETTINGS`: an unknown or read-only field, a badly typed value, or a "
                "rule broken by the merged result; `details.field_errors` has one sentence per "
                "field."
            )
        },
        409: {
            "description": (
                "`SETTINGS_CHANGED`: `based_on_updated_at` is not the stored `updated_at` (someone "
                "saved since the page was opened) and the body would change something; nothing is "
                "saved. `details` has `updated_by_name` and `updated_at`."
            )
        },
    },
    openapi_extra=audit_actions(AuditAction.SETTINGS_UPDATED),
)
async def update_settings(
    body: Annotated[
        dict[str, Any],
        Body(
            description=(
                "Any subset of the editable settings (the fields of `GET /admin/settings` except "
                "`updated_by_name` and `updated_at`), and optionally `based_on_updated_at`: the "
                "`updated_at` the page was opened on (the app always sends it)."
            ),
            examples=[_PATCH_EXAMPLE],
        ),
    ],
    session: Annotated[AsyncSession, Depends(get_session)],
    actor: Annotated[User, Depends(get_current_user)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> SettingsUpdateResult:
    """Super admins only. Saves the changed rules, which apply from the next request; a body that
    changes nothing saves nothing. ``warnings`` never block the save. With a stale
    ``based_on_updated_at`` a change is refused (``409 SETTINGS_CHANGED``)."""
    response.headers["Cache-Control"] = NO_STORE
    return await settings_service.update_settings(session, actor=actor, body=body, now=now)
