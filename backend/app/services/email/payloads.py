"""Typed payloads for the emails #77 renders; the renderers validate with these (ADR-005).

Shapes match what the producers store: ``enqueue_booking_cancelled`` (#57) and the daily
expiry-reminder job (#80). Dates and datetimes come back from JSONB as ISO strings; pydantic
parses them, and datetimes are shown in IST.
"""

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

from app.services.notifications import CancellationCause


class VerificationExpiringPayload(BaseModel):
    full_name: str | None = None
    verified_until: date
    days_left: int = Field(ge=0)


class CancelledBookingItem(BaseModel):
    booking_id: uuid.UUID
    sport_name: str
    venue_name: str
    start_time: datetime
    end_time: datetime


class BookingCancelledByAdminPayload(BaseModel):
    student_name: str
    cause: CancellationCause
    reason: str = Field(min_length=1, max_length=500)
    bookings: list[CancelledBookingItem] = Field(min_length=1)


class VerificationApprovedPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    full_name: str | None = None
    verified_until: date


class VerificationRevokedPayload(BaseModel):
    """ID rejected (``id_rejected``, the default) or access revoked (``access_revoked``, #42)."""

    model_config = ConfigDict(extra="forbid")

    full_name: str | None = None
    reason: str = Field(min_length=1, max_length=500)
    reason_code: str
    reupload_path: str = Field(pattern=r"^/")
    kind: Literal["id_rejected", "access_revoked"] = "id_rejected"
