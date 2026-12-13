"""Typed payloads for the emails #77 renders; the renderers validate with these (ADR-005).

Shapes match what the producers store: ``enqueue_booking_cancelled`` (#57) and the daily
expiry-reminder job (#80). Dates and datetimes come back from JSONB as ISO strings; pydantic
parses them, and datetimes are shown in IST.
"""

import uuid
from datetime import date, datetime

from pydantic import BaseModel, Field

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
