"""``POST /admin/bookings/{id}/override`` request and response (api-design.md; #56, #57)."""

import uuid
from datetime import datetime
from typing import Final, Literal

from pydantic import BaseModel, ConfigDict

from app.models.enums import BookingStatus

OverrideAction = Literal["NO_SHOW", "UNDO_NO_SHOW", "CANCEL"]

CANCEL_REASON_MIN_LENGTH: Final = 5
"""Characters the student can see (``visible_length``) a staff cancel reason needs (R1, H22)."""
CANCEL_REASON_MAX_LENGTH: Final = 500
"""The most characters, in all, of a cleaned staff cancel reason (H22; the email carries 500)."""
NOTE_MAX_LENGTH: Final = 500
"""The most characters of the optional no-show / undo note (audit row only; blank = no note)."""


class BookingOverrideRequest(BaseModel):
    """``reason`` is checked by the service, not here, so a bad one is ``400 INVALID_OVERRIDE``.

    ``CANCEL``: required, cleaned like a reject reason (``clean_reason``), then 5-500 characters
    the student reads in My bookings and the cancellation email. ``NO_SHOW`` / ``UNDO_NO_SHOW``:
    an optional note for the audit row (plain text, never shown to students).
    """

    model_config = ConfigDict(extra="forbid")

    action: OverrideAction
    reason: str | None = None


class _ResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class OverriddenBooking(_ResponseModel):
    id: uuid.UUID
    status: BookingStatus
    spot_no: int
    no_show_at: datetime | None
    no_show_by_name: str | None
    cancellation_reason: str | None


class OverriddenSlot(_ResponseModel):
    """Counts of the booking's slot on its court; ``spots_left = max(capacity - booked, 0)``."""

    venue_id: int
    start: datetime
    end: datetime
    capacity: int
    booked_count: int
    spots_left: int
    no_show_count: int


class BookingOverrideResult(_ResponseModel):
    booking: OverriddenBooking
    slot: OverriddenSlot
