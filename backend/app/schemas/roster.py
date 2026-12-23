"""Staff roster responses: ``GET /admin/bookings/roster`` (#55), reused by the Today board (#63).

Staff-only: with the Today board and History this is where players are named
(business-rules.md Rule 8 "Privacy"). Every field is declared here and filled in one by one by
``app.services.roster``, never copied from an ORM row, so no ID-card path or other column can slip
into the payload. All datetimes are IST (``+05:30``).

Since migration 0025 a roster lists ``CONFIRMED`` bookings only (there is no no-show), and players
carry no programme or admission year (no longer collected).
"""

import uuid
from datetime import datetime

from pydantic import BaseModel, ConfigDict

__all__ = ["RosterPlayer", "RosterSlot"]


class _ResponseModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class RosterPlayer(_ResponseModel):
    """One ``CONFIRMED`` booking overlapping the slot, with who holds it."""

    booking_id: uuid.UUID
    user_id: uuid.UUID
    full_name: str | None
    initials: str
    email: str
    spot_no: int
    player_count: int | None
    created_at: datetime
    # A staff member's own booking (ADR-017, open item 35): shown "Staff" wherever staff see it.
    booked_by_staff: bool


class RosterSlot(_ResponseModel):
    """One court's slot (a bookable or blocked segment of the slot generator) and its players.

    ``booked_count`` counts the ``CONFIRMED`` players; ``spots_left = max(capacity - booked_count,
    0)``. Every court has ``capacity = 1`` since migration 0025 (whole-court booking), so a slot
    is free or taken. ``players`` are listed by ``spot_no``.
    """

    venue_id: int
    venue_name: str
    sport_id: int
    sport_name: str
    start: datetime
    end: datetime
    capacity: int
    booked_count: int
    spots_left: int
    block_reason: str | None
    is_now: bool
    is_past: bool
    server_time: datetime
    # True for a segment made from a booking left outside the day's slots by an hours or
    # slot-length change (#190); its start/end are the booking's own.
    outside_hours: bool
    players: list[RosterPlayer]
