"""``POST /admin/bookings/{id}/override`` request and response (#56, api-design.md)."""

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.models.enums import BookingStatus

OverrideAction = Literal["NO_SHOW", "UNDO_NO_SHOW", "CANCEL"]


class BookingOverrideRequest(BaseModel):
    """``reason`` is optional free text for the audit row (plain text, never shown to students)."""

    model_config = ConfigDict(extra="forbid")

    action: OverrideAction
    reason: str | None = Field(default=None, max_length=500)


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
