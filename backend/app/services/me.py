"""Build the ``GET /me`` body, which ``POST /auth/google`` (#24) and ``POST /me/terms/accept``
also return; and accept the terms and conditions (migration 0014)."""

import logging
from datetime import time
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import SESSION_ENDED_MESSAGE
from app.auth.permissions import FORBIDDEN_ROLE_MESSAGE, permissions_for
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, to_ist, today_ist
from app.models.enums import RejectionCode, VerificationStatus
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import users as users_repo
from app.schemas.me import MeRejection, MeResponse, MeSettings
from app.services.verification import effective_status, must_accept_terms, rejection_message

__all__ = ["TERMS_NOT_APPROVED_MESSAGE", "accept_terms", "build_me_response", "build_me_settings"]

TERMS_NOT_APPROVED_MESSAGE: Final = "You can accept the terms once your ID is approved."

logger = logging.getLogger(__name__)


def _hhmm(value: time) -> str:
    return value.strftime("%H:%M")


def build_me_settings(settings: SystemSettings) -> MeSettings:
    """The ``settings`` object of ``GET /me``, from the row loaded for this request."""
    return MeSettings(
        opening_time=_hhmm(settings.opening_time),
        closing_time=_hhmm(settings.closing_time),
        slot_duration_mins=settings.slot_duration_mins,
        block_granularity_mins=settings.block_granularity_mins,
        max_block_series_days=settings.max_block_series_days,
        quota_scope=settings.quota_scope,
        max_courts_per_day=settings.max_courts_per_day,
        enable_self_cancellation=settings.enable_self_cancellation,
        self_cancel_cutoff_mins=settings.self_cancel_cutoff_mins,
        advance_booking_days=settings.advance_booking_days,
        default_daily_quota=settings.default_daily_quota,
        walk_in_cutoff_mins=settings.walk_in_cutoff_mins,
        verification_validity_months=settings.verification_validity_months,
        terms_text=settings.terms_text,
    )


def _rejection(user: User, status: VerificationStatus) -> MeRejection | None:
    """The rejection the student sees, only while ``REVOKED`` (a re-upload clears it)."""
    if not user.is_student or status != VerificationStatus.REVOKED:
        return None
    return MeRejection(
        reason_code=user.rejection_code or RejectionCode.OTHER,
        message=rejection_message(user),
        rejected_at=to_ist(user.rejected_at) if user.rejected_at else None,
    )


def build_me_response(user: User, settings: SystemSettings) -> MeResponse:
    """The signed-in user's own profile, routing state, permissions and settings.

    ``user`` and ``settings`` must be the rows loaded for this request (``get_current_user``,
    ``get_settings``), so a role, status or settings change shows on the next call. Staff always
    get ``verified_until = null``, ``onboarding_complete = true``, ``must_accept_terms = false``
    and no student fields (``id_card_uploaded_at``, ``rejection``); students get
    ``permissions = []`` and the effective ``verification_status`` (``effective_status``, so a
    lapsed approval reads ``EXPIRED``). No database access.
    """
    staff = user.is_staff
    status = effective_status(user)
    uploaded_at = None if staff or user.id_card_uploaded_at is None else user.id_card_uploaded_at
    if uploaded_at is not None:
        uploaded_at = to_ist(uploaded_at)
    return MeResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=user.role,
        verification_status=status,
        verified_until=None if staff else user.verified_until,
        onboarding_complete=user.onboarding_complete,
        must_accept_terms=must_accept_terms(user),
        id_card_uploaded_at=uploaded_at,
        rejection=_rejection(user, status),
        permissions=sorted(permissions_for(user)) if staff else [],
        settings=build_me_settings(settings),
    )


async def accept_terms(session: AsyncSession, user: User) -> User:
    """``POST /me/terms/accept``: record that the student accepted the terms; commit.

    Locks the user row ``FOR NO KEY UPDATE`` and re-reads it, so an approval, renewal or
    revocation committed meanwhile is seen. Only a student whose effective status is ``APPROVED``
    can accept (``409 INVALID_STATUS_TRANSITION`` otherwise: the terms are shown after an
    approval). Idempotent: when they are already accepted since the last approval the stored time
    is kept. A student's own action, so no audit row and no email. Returns the locked row.
    """
    locked = await users_repo.get_for_update(session, user.id)
    if locked is None:
        raise ApiError(401, ErrorCode.UNAUTHENTICATED, SESSION_ENDED_MESSAGE)
    if not locked.is_student:
        # Made staff since the route guard ran: staff never accept terms.
        raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, FORBIDDEN_ROLE_MESSAGE)
    if effective_status(locked, today_ist()) != VerificationStatus.APPROVED:
        raise ApiError(409, ErrorCode.INVALID_STATUS_TRANSITION, TERMS_NOT_APPROVED_MESSAGE)
    if locked.terms_accepted_at is None:
        locked.terms_accepted_at = now_utc()
        await session.flush()
        logger.info("terms accepted", extra={"user_id": str(locked.id)})
    await session.commit()
    return locked
