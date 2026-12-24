"""Booking history response: ``GET /api/v1/admin/bookings/history`` (api-design.md; #70).

Staff-only: rows name students (name and email). Every field is declared
here and filled in one by one by ``app.services.booking_history``, never copied from an ORM row.
All datetimes are IST (``+05:30``).
"""

import uuid
from datetime import date, datetime
from enum import StrEnum
from typing import Literal

from pydantic import BaseModel, ConfigDict

from app.models.enums import BookingStatus

__all__ = ["HistoryItem", "HistoryOutcome", "HistoryPage", "HistoryStatus", "HistoryUserSummary"]


class HistoryStatus(StrEnum):
    """The ``status`` filter: one booking status, or ``CANCELLED`` for both cancelled ones."""

    CONFIRMED = "CONFIRMED"
    CANCELLED_BY_USER = "CANCELLED_BY_USER"
    CANCELLED_BY_ADMIN = "CANCELLED_BY_ADMIN"
    CANCELLED = "CANCELLED"


class HistoryOutcome(StrEnum):
    """The ``outcome`` filter (the chips on the History page)."""

    PLAYED = "played"
    UPCOMING = "upcoming"
    CANCELLED = "cancelled"


class _ResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HistoryItem(_ResponseModel):
    booking_id: uuid.UUID
    booking_date: date
    start_time: datetime
    end_time: datetime
    sport_id: int
    sport_name: str
    venue_id: int
    venue_name: str
    user_id: uuid.UUID
    student_name: str | None
    student_email: str
    # A staff member's own booking (ADR-017, open item 35); the exports' "Booked by" column.
    booked_by_staff: bool
    spot_no: int
    player_count: int | None
    status: BookingStatus
    outcome: Literal["played", "upcoming", "cancelled"]
    cancellation_reason: str | None
    created_at: datetime


class HistoryUserSummary(_ResponseModel):
    """Counts for the one student in ``user_id``, over the same filters as the list."""

    bookings: int
    played: int
    cancellations: int


class HistoryPage(_ResponseModel):
    items: list[HistoryItem]
    total: int
    page: int
    page_size: int
    # Only when ``user_id`` is given.
    user_summary: HistoryUserSummary | None = None
