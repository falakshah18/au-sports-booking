"""Build the ``GET /me`` body, which ``POST /auth/google`` (#24) and ``POST /me/terms`` also
return."""

from datetime import time

from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.accounts import may_book_as_staff
from app.auth.permissions import permissions_for
from app.core.time import to_ist
from app.models.enums import RejectionCode, VerificationStatus
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.schemas.me import MeRejection, MeResponse, MeSettings, MeTerms
from app.services.terms import agreement_due, load_current_privacy_version, load_current_terms
from app.services.verification import effective_status, may_book, rejection_message

__all__ = ["build_me_response", "build_me_settings"]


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
    )


def _rejection(user: User, status: VerificationStatus) -> MeRejection | None:
    """The rejection the student sees, only while ``REVOKED`` (a re-upload clears it)."""
    if not user.is_student or status != VerificationStatus.REVOKED:
        return None
    return MeRejection(
        reason_code=user.rejection_code or RejectionCode.OTHER,
        message=rejection_message(user),
        rejected_at=to_ist(user.rejected_at) if user.rejected_at else None,
        allow_reupload=user.allow_reupload,
    )


def _terms(user: User, version: str, privacy_version: str) -> MeTerms | None:
    """The user's terms and privacy acceptance and whether they must agree before photos or
    booking (``agreement_due``).

    Students always; staff only when they may book for themselves (ADR-017: an
    ``@ahduni.edu.in`` account), else ``None`` (a personal-account Super admin).
    """
    if user.is_staff and not may_book_as_staff(user.email):
        return None
    accepted_at = user.terms_accepted_at
    privacy_at = user.privacy_accepted_at
    return MeTerms(
        current_version=version,
        accepted_version=user.terms_version,
        accepted_at=to_ist(accepted_at) if accepted_at else None,
        privacy_current_version=privacy_version,
        privacy_accepted_version=user.privacy_version,
        privacy_accepted_at=to_ist(privacy_at) if privacy_at else None,
        must_accept=agreement_due(user, version, privacy_version),
    )


async def build_me_response(
    user: User, settings: SystemSettings, session: AsyncSession
) -> MeResponse:
    """The signed-in user's own profile, routing state, permissions and settings.

    ``user`` and ``settings`` must be the rows loaded for this request (``get_current_user``,
    ``get_settings``), so a role, status or settings change shows on the next call. Staff always
    get ``verified_until = null``, ``onboarding_complete = true`` and no ID fields
    (``id_card_uploaded_at``, ``rejection``); ``terms`` and ``can_book`` cover booking for
    themselves (ADR-017). Students get ``permissions = []`` and the effective
    ``verification_status`` (``effective_status``, so a lapsed approval reads ``EXPIRED``). Reads
    only; never commits.
    """
    staff = user.is_staff
    # A personal-account Super admin never books, so has no terms to read (ADR-017).
    plays = not staff or may_book_as_staff(user.email)
    terms_version = (await load_current_terms(session)).version if plays else ""
    privacy_version = await load_current_privacy_version(session) if plays else ""
    status = effective_status(user)
    uploaded_at = None if staff or user.id_card_uploaded_at is None else user.id_card_uploaded_at
    if uploaded_at is not None:
        uploaded_at = to_ist(uploaded_at)
    expired_on = (
        user.verified_until if user.is_student and status == VerificationStatus.EXPIRED else None
    )
    cancelled_count = (
        0
        if expired_on is None
        else await bookings_repo.count_expiry_cancellations_after(session, user.id, expired_on)
    )
    return MeResponse(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=user.role,
        verification_status=status,
        verified_until=None if staff else user.verified_until,
        onboarding_complete=user.onboarding_complete,
        id_card_uploaded_at=uploaded_at,
        rejection=_rejection(user, status),
        expired_on=expired_on,
        cancelled_after_expiry_count=cancelled_count,
        terms=_terms(user, terms_version, privacy_version),
        can_book=may_book(user),
        permissions=sorted(permissions_for(user)) if staff else [],
        settings=build_me_settings(settings),
    )
