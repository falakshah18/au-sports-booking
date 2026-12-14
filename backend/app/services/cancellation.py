"""When a student may cancel their own spot (business-rules.md Rule 6; booking-engine.md §2).

``self_cancel_window`` is the one place that decides it: ``POST /bookings/{id}/cancel`` and the
``can_cancel`` field of every ``BookingOut`` both call it, so the UI's Cancel/Undo never
disagrees with the server.
"""

from datetime import datetime, timedelta
from typing import NamedTuple

from app.models.booking import Booking
from app.models.enums import BookingStatus
from app.models.system_settings import SystemSettings

SELF_CANCEL_GRACE = timedelta(minutes=3)
"""The Undo window after booking; fixed by the docs, not a setting."""


class SelfCancelWindow(NamedTuple):
    cancel_until: datetime | None
    undo_until: datetime | None
    can_cancel: bool


def self_cancel_window(
    booking: Booking, settings: SystemSettings, now: datetime
) -> SelfCancelWindow:
    """``cancel_until``, ``undo_until`` and ``can_cancel`` of ``booking`` at ``now`` (IST).

    Both limits are inclusive (cancelling exactly at ``cancel_until`` or three minutes after
    booking works) but never at or after the start (cutoff) or end (grace), so a cutoff of ``0``
    means "any time strictly before the start". Everything is off when self-cancellation is.
    """
    if not settings.enable_self_cancellation:
        return SelfCancelWindow(None, None, False)
    cancel_until = booking.start_time - timedelta(minutes=settings.self_cancel_cutoff_mins)
    undo_until = min(booking.created_at + SELF_CANCEL_GRACE, booking.end_time)
    can_cancel = booking.status is BookingStatus.CONFIRMED and (
        (now <= cancel_until and now < booking.start_time)
        or (now <= undo_until and now < booking.end_time)
    )
    return SelfCancelWindow(cancel_until, undo_until, can_cancel)
