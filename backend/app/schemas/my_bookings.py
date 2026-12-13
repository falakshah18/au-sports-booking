"""Schemas for ``GET /me/bookings`` and ``GET /me/quota/today`` (api-design.md "Student Booking").

Counts only: a booking carries its slot's ``booked_count``, never who else is in it
(security.md "Privacy between students"; #60 may add names later).
"""

from datetime import date, datetime

from pydantic import BaseModel

from app.models.enums import QuotaScope
from app.schemas.booking import BookingOut


class MyBookingOut(BookingOut):
    """A ``BookingOut`` plus what the caller can still do with it (all ``null``/``false`` once
    past). ``cancel_until`` = start - cutoff; ``undo_until`` = end of the 3-minute grace window."""

    cancel_until: datetime | None
    undo_until: datetime | None
    can_cancel: bool


class MyBookingsOut(BaseModel):
    upcoming: list[MyBookingOut]
    past: list[MyBookingOut]


class SportQuotaOut(BaseModel):
    sport_id: int
    sport_name: str
    used: int
    limit: int
    remaining: int


class VenueQuotaOut(BaseModel):
    venue_id: int
    name: str
    used: int
    limit: int
    remaining: int


class QuotaOut(BaseModel):
    date: date
    quota_scope: QuotaScope
    sports: list[SportQuotaOut]
    venues: list[VenueQuotaOut]
    max_courts_per_day: int | None
    courts_used: int


PAST_LIMIT_DEFAULT = 50
PAST_LIMIT_MAX = 200
