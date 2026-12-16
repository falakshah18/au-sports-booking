"""Documented default of every ``system_settings`` value (database.md, business-rules.md).

Migration 0007 writes these as server defaults, so ``INSERT INTO system_settings (id) VALUES (1)``
yields exactly this mapping; the seed (#20) and the tests rely on that. Keys are the setting
columns; ``id``, ``updated_by`` and ``updated_at`` are row bookkeeping, not settings.

``None`` means "no default": only ``max_courts_per_day`` has none, and there ``NULL`` means
unlimited. Never replace it with a guess.

``SETTINGS_DEFAULTS`` is read-only and shared by the whole process. To build or reset a row, use
``settings_defaults()``, which returns a fresh dict with its own copy of every mutable value, e.g.
``SystemSettings(id=SETTINGS_ID, **settings_defaults())``. Since migration 0014 there is no
no-show wait and no ``id_approver_roles`` (Admins always review IDs), and ``terms_text`` holds the
terms and conditions placeholder.
"""

import copy
from collections.abc import Mapping
from datetime import time
from types import MappingProxyType

from app.core.terms import DEFAULT_TERMS_TEXT
from app.models.enums import QuotaScope

SETTINGS_DEFAULTS: Mapping[str, object] = MappingProxyType(
    {
        "opening_time": time(8, 0),
        "closing_time": time(20, 0),
        "slot_duration_mins": 60,
        "block_granularity_mins": 15,
        "max_block_series_days": 183,
        "quota_scope": QuotaScope.PER_SPORT,
        "default_daily_quota": 1,
        "max_courts_per_day": None,  # unlimited
        "walk_in_cutoff_mins": 15,
        "enable_self_cancellation": True,
        "self_cancel_cutoff_mins": 30,
        "advance_booking_days": 0,  # same day only
        "verification_validity_months": 6,  # everyone renews every 6 months (ADR-012)
        "expiry_reminder_days": 30,
        "terms_text": DEFAULT_TERMS_TEXT,
    }
)


def settings_defaults() -> dict[str, object]:
    """Return a new, independent copy of ``SETTINGS_DEFAULTS`` that the caller may change."""
    return copy.deepcopy(dict(SETTINGS_DEFAULTS))
