"""Schemas for ``GET /me/bookings`` and ``GET /me/quota/today`` (api-design.md "Student Booking").

Counts only: a booking carries its slot's ``booked_count``, never who else is in it
(security.md "Privacy between students"; students see counts only, never co-players' names,
decision G20).
"""

from datetime import date, datetime

from pydantic import BaseModel

from app.models.enums import QuotaScope
from app.schemas.booking import BookingOut


class MyBookingsOut(BaseModel):
    """``upcoming`` and ``past`` of ``BookingOut`` (each with its #52 cancel window) and the
    server's IST clock, so "Free cancellation until ..." never trusts the device clock."""

    upcoming: list[BookingOut]
    past: list[BookingOut]
    server_time: datetime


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
