"""Booking rules: read and live-update ``system_settings`` (``/admin/settings``, #69).

``update_settings()`` locks the singleton row (``SELECT ... FOR UPDATE``), merges the request into
the stored values, validates the merged result (``app.services.settings_rules``), saves it with
``updated_by`` / ``updated_at`` and writes one ``SETTINGS_UPDATED`` audit row in the same
transaction. A request that changes nothing saves nothing and writes no audit row.

Nothing is cached between requests: every request reads the row (``get_settings``), so a change
applies from the next request on every API worker, including ``GET /me``.

Audit ``details`` (logging.md, database.md ``audit_logs``): ``before`` / ``after`` hold only the
changed settings, except when ``opening_time`` or ``closing_time`` changes: then both times are in
``before`` and ``after`` (even if only one changed) and ``effective_at`` is the moment of the save,
so historical utilisation can rebuild each day's operating windows (booking-engine.md §1). Times
are written as the API shows them (``"HH:MM"``).

Two editors (raters, 22 Dec 2026): the page sends ``based_on_updated_at``, the ``updated_at`` it
was opened on. Under the row lock, when someone has saved since and this request would change
something, it is refused with ``409 SETTINGS_CHANGED`` (``details``: who saved and when) and
nothing is written, so nobody's rules are silently replaced. A request that changes nothing is
still the ``200`` no-op whatever its base (a retry after a lost response). Without a base (a copy
of the app from before) it saves as before.
"""

from collections.abc import Mapping
from datetime import date, datetime, time
from typing import Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.enums import AuditAction, AuditTarget
from app.models.system_settings import SETTINGS_ID, SystemSettings
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.repositories import users as users_repo
from app.repositories.system_settings import get_system_settings, get_system_settings_for_update
from app.schemas.admin_settings import AdminSettings, SettingsUpdateResult
from app.services.audit import changed_fields, record_audit
from app.services.settings_rules import (
    BASED_ON_FIELD,
    EDITABLE_SETTINGS,
    parse_based_on,
    parse_settings_patch,
    validate_patch,
)

__all__ = [
    "QUOTA_LOWERED_WARNING",
    "SCHEDULE_SETTINGS",
    "SETTINGS_CHANGED_MESSAGE",
    "SLOT_SHAPE_SETTINGS",
    "bookings_keep_times_warning",
    "build_admin_settings",
    "get_admin_settings",
    "settings_values",
    "update_settings",
]

SCHEDULE_SETTINGS: Final = ("opening_time", "closing_time")
"""The operating hours. Changing either is a schedule change: the audit row keeps both times
before and after, and ``effective_at``."""

SLOT_SHAPE_SETTINGS: Final = (*SCHEDULE_SETTINGS, "slot_duration_mins")
"""Changing any of these moves the slots; booked spots keep their original times (Rule 1)."""

QUOTA_LOWERED_WARNING: Final = "Bookings already made stay; the lower limit applies to new ones."

SETTINGS_CHANGED_MESSAGE: Final = (
    "Someone else changed the booking rules since you opened this page. "
    "Reload to see their changes; yours stay on the page."
)


def _hhmm(value: time) -> str:
    return value.strftime("%H:%M")


def settings_values(row: SystemSettings) -> dict[str, object]:
    """Every editable setting of ``row`` as stored."""
    return {key: getattr(row, key) for key in EDITABLE_SETTINGS}


def build_admin_settings(row: SystemSettings, updated_by_name: str | None) -> AdminSettings:
    """The ``GET /admin/settings`` body for ``row``; times as ``"HH:MM"``, ``updated_at`` IST."""
    return AdminSettings(
        opening_time=_hhmm(row.opening_time),
        closing_time=_hhmm(row.closing_time),
        slot_duration_mins=row.slot_duration_mins,
        block_granularity_mins=row.block_granularity_mins,
        max_block_series_days=row.max_block_series_days,
        quota_scope=row.quota_scope,
        default_daily_quota=row.default_daily_quota,
        max_courts_per_day=row.max_courts_per_day,
        walk_in_cutoff_mins=row.walk_in_cutoff_mins,
        enable_self_cancellation=row.enable_self_cancellation,
        self_cancel_cutoff_mins=row.self_cancel_cutoff_mins,
        advance_booking_days=row.advance_booking_days,
        verification_validity_months=row.verification_validity_months,
        expiry_reminder_days=row.expiry_reminder_days,
        updated_by_name=updated_by_name,
        updated_at=to_ist(row.updated_at),
    )


async def _updated_by_name(session: AsyncSession, row: SystemSettings) -> str | None:
    if row.updated_by is None:
        return None
    updater = await users_repo.get_user_by_id(session, row.updated_by)
    return updater.full_name if updater is not None else None


async def get_admin_settings(session: AsyncSession) -> AdminSettings:
    """Every booking rule, read from the database for this request."""
    row = await get_system_settings(session)
    return build_admin_settings(row, await _updated_by_name(session, row))


def bookings_keep_times_warning(counts: Mapping[date, int], today: date) -> str | None:
    """The warning that booked spots keep their times, or ``None`` when there are none.

    For example "12 bookings later today keep their original times."

    ``counts`` is ``CONFIRMED`` bookings that have not ended, per IST date. Bookings on a later
    date (an advance booking window) make it "upcoming" instead of "later today".
    """
    total = sum(counts.values())
    if total == 0:
        return None
    noun = "booking" if total == 1 else "bookings"
    verb = "keeps its" if total == 1 else "keep their"
    if all(day <= today for day in counts):
        return f"{total} {noun} later today {verb} original times."
    return f"{total} upcoming {noun} {verb} original times."


def _quota_lowered(before: Mapping[str, object], after: Mapping[str, object]) -> bool:
    old_quota, new_quota = before["default_daily_quota"], after["default_daily_quota"]
    if isinstance(old_quota, int) and isinstance(new_quota, int) and new_quota < old_quota:
        return True
    old_courts, new_courts = before["max_courts_per_day"], after["max_courts_per_day"]
    if new_courts is None:
        return False
    # None means unlimited, so any number is lower.
    return old_courts is None or (
        isinstance(old_courts, int) and isinstance(new_courts, int) and new_courts < old_courts
    )


async def _warnings(
    session: AsyncSession,
    before: Mapping[str, object],
    after: Mapping[str, object],
    changed: Mapping[str, object],
    now: datetime,
) -> list[str]:
    """Plain warnings about a valid change (business-rules.md Rules 1, 2 and 9); never errors."""
    warnings: list[str] = []
    if any(key in changed for key in SLOT_SHAPE_SETTINGS):
        counts = await bookings_repo.count_confirmed_not_ended_by_date(session, now)
        if (keep := bookings_keep_times_warning(counts, to_ist(now).date())) is not None:
            warnings.append(keep)
    if _quota_lowered(before, after):
        warnings.append(QUOTA_LOWERED_WARNING)
    return warnings


def _audit_values(values: Mapping[str, object]) -> dict[str, object]:
    """Settings for ``audit_logs.details``: times as ``"HH:MM"``, like the API."""
    return {
        key: _hhmm(value) if isinstance(value, time) else value for key, value in values.items()
    }


async def update_settings(
    session: AsyncSession,
    *,
    actor: User,
    body: Mapping[str, object],
    now: datetime,
) -> SettingsUpdateResult:
    """Apply a partial ``PATCH /admin/settings`` body; Super admins only (checked by the route).

    Raises ``409 SETTINGS_CHANGED`` when ``based_on_updated_at`` is not the stored ``updated_at``
    and the body would change something (or does not parse). Raises ``400 INVALID_SETTINGS``
    (``details.field_errors``) for an unknown or read-only field, a badly typed value, a bad
    ``based_on_updated_at``, or a merged result that breaks a rule; nothing is saved then.
    Otherwise saves the changed settings, writes one ``SETTINGS_UPDATED`` audit row and commits.
    """
    fields = dict(body)
    raw_base = fields.pop(BASED_ON_FIELD, None)
    parsed = parse_settings_patch(fields)
    try:
        based_on = parse_based_on(raw_base)
    except ValueError as exc:
        based_on = None
        parsed.errors[BASED_ON_FIELD] = str(exc)
    row = await get_system_settings_for_update(session)
    before = settings_values(row)
    after = before | parsed.values
    would_change = bool(parsed.errors) or any(
        before[key] != value for key, value in parsed.values.items()
    )
    if based_on is not None and based_on != row.updated_at and would_change:
        raise ApiError(
            409,
            ErrorCode.SETTINGS_CHANGED,
            SETTINGS_CHANGED_MESSAGE,
            details={
                "updated_by_name": await _updated_by_name(session, row),
                "updated_at": to_ist(row.updated_at).isoformat(),
            },
        )
    validate_patch(parsed, after)

    old, new = changed_fields(before, after)
    if not new:
        # Nothing changed: no save, no audit row, no warnings. The lock ends with the request.
        return SettingsUpdateResult(
            settings=build_admin_settings(row, await _updated_by_name(session, row)),
            warnings=[],
        )

    warnings = await _warnings(session, before, after, new, now)
    extra: dict[str, object] = {}
    if any(key in new for key in SCHEDULE_SETTINGS):
        for key in SCHEDULE_SETTINGS:
            old[key] = before[key]
            new[key] = after[key]
        extra["effective_at"] = now

    for key in EDITABLE_SETTINGS:
        if key in new:
            setattr(row, key, after[key])
    row.updated_by = actor.id
    row.updated_at = now
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.SETTINGS_UPDATED,
        target_type=AuditTarget.SYSTEM_SETTINGS,
        target_id=SETTINGS_ID,
        before=_audit_values(old),
        after=_audit_values(new),
        extra=extra,
    )
    result = SettingsUpdateResult(
        settings=build_admin_settings(row, actor.full_name),
        warnings=warnings,
    )
    await session.commit()
    return result
