"""Schemas for the student booking endpoints (api-design.md "Student Booking").

Responses for ``GET /sports``, ``GET /slots`` and ``POST /bookings``. Every field is declared
explicitly and nothing is built from an ORM row, so no other student's name, email, programme or
id can leak into a student-facing response (security.md "Privacy between students"). Counts only.
"""

import unicodedata
import uuid
from datetime import date, datetime
from typing import Annotated, Final, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from app.models.enums import BookingStatus
from app.schemas.admin_users import clean_reason
from app.schemas.dates import IstDateTime

SlotState = Literal["open", "last", "full", "mine", "blocked", "limit", "past"]

INT4_MIN: Final = -(2**31)
INT4_MAX: Final = 2**31 - 1
"""The range of a PostgreSQL ``integer`` (``venues.id``): an id outside it names no court."""

MAX_COMPANIONS: Final = 50
"""The most people a booking records as coming with the booker (``player_count`` 1 to 51).

Proposed owner decision (F-09, cross-browser QA 25 Dec 2026): any count up to 2,147,483,646
(the ``integer`` column's bound) was accepted, so Today, History and the usage stats could
record a party of two billion. Neither courts nor sports carry a people capacity
(``venues.capacity`` is bookings per slot, 1 for every court), so this one cap covers every
sport: more than two full football sides with substitutes on the one ground. The client caps
the box at the same number (``MAX_COMPANIONS`` in ``frontend/src/lib/api/types.ts``).
"""


class VenueOut(BaseModel):
    """An active court in ``GET /sports``."""

    id: int
    name: str
    capacity: int


class SportOut(BaseModel):
    """An active sport with its overrides and active courts (``GET /sports``)."""

    id: int
    name: str
    daily_quota_override: int | None
    slot_duration_override: int | None
    venues: list[VenueOut]


class SlotOut(BaseModel):
    """One slot of one court: live counts and the caller's own state."""

    start: IstDateTime
    end: IstDateTime
    capacity: int
    booked_count: int
    spots_left: int
    state: SlotState
    is_mine: bool
    my_booking_id: str | None
    block_reason: str | None


class VenueSlotsOut(BaseModel):
    """One active court with its slots in time order."""

    venue_id: int
    name: str
    capacity: int
    slots: list[SlotOut]


class SlotGridOut(BaseModel):
    """``GET /slots``: the availability grid for one sport and date."""

    date: date
    server_time: IstDateTime
    sport_id: int
    venues: list[VenueSlotsOut]


class SportFreeOut(BaseModel):
    """One active sport in ``GET /slots/summary``: how many of its slots are still free."""

    sport_id: int
    free_slots: int = Field(
        description="Cells `GET /slots` would mark `open`, `last` or `limit` for the caller."
    )


class SlotSummaryOut(BaseModel):
    """``GET /slots/summary``: the free count of every active sport for one date (the tiles)."""

    date: date
    server_time: IstDateTime
    sports: list[SportFreeOut]


class BookingCreate(BaseModel):
    """``POST /bookings`` body. The client never sends ``spot_no``, ``user_id`` or ``booking_date``.

    Unknown fields are rejected (``422 VALIDATION_ERROR``) and both timestamps must carry a UTC
    offset; a naive one is rejected rather than guessed. ``venue_id`` must fit the ``integer``
    column, so an out-of-range id is a ``422`` instead of a database error; an id in range that
    names no court is still ``404 NOT_FOUND`` (the same bounds as ``GET /slots``' ``sport_id``).
    ``companions`` is required: a whole number from 0 to ``MAX_COMPANIONS`` (50), the same for
    every sport.
    """

    model_config = ConfigDict(extra="forbid")

    venue_id: Annotated[int, Field(ge=INT4_MIN, le=INT4_MAX)]
    start_time: AwareDatetime
    end_time: AwareDatetime
    # The student's position for the campus check (#347). Optional here: staff never send it, and
    # the server asks for it (`400 LOCATION_REQUIRED`) only when the check applies. Never stored.
    latitude: Annotated[float | None, Field(ge=-90, le=90, allow_inf_nan=False)] = None
    longitude: Annotated[float | None, Field(ge=-180, le=180, allow_inf_nan=False)] = None
    accuracy_m: Annotated[float | None, Field(ge=0, le=1_000_000, allow_inf_nan=False)] = None
    # How many people are coming with the booker; total party size = 1 + companions. Required:
    # every booking records a headcount. One cap for every sport (MAX_COMPANIONS, 50).
    companions: Annotated[int, Field(strict=True, ge=0, le=MAX_COMPANIONS)]


CANCEL_REASON_MAX_LENGTH: Final = 200


class BookingCancel(BaseModel):
    """``POST /bookings/{id}/cancel`` body (optional): the student's reason, at most 200 characters.

    The reason is plain text, cleaned like every reason the office reads (``clean_reason``): line
    breaks and tabs become one space, control and direction characters are removed (PostgreSQL
    cannot store NUL), invisible characters and spaces are trimmed from the ends. The limit counts
    the cleaned text. A reason with nothing visible left is stored as ``null``; a lone surrogate is
    ``422``. It is always rendered escaped.
    """

    model_config = ConfigDict(extra="forbid")

    reason: str | None = None

    @field_validator("reason")
    @classmethod
    def _clean_reason(cls, value: str | None) -> str | None:
        if value is None:
            return None
        if any(unicodedata.category(ch) == "Cs" for ch in value):
            # A lone surrogate (a JSON "\ud800" escape) cannot be stored as UTF-8 text.
            raise ValueError("Write the reason as plain text.")
        cleaned = clean_reason(value)
        if len(cleaned) > CANCEL_REASON_MAX_LENGTH:
            raise ValueError(f"Write at most {CANCEL_REASON_MAX_LENGTH} characters.")
        return cleaned or None


class BookingOut(BaseModel):
    """One booking plus its slot's counts. Reused by ``GET /me/bookings`` and cancel (#52, #53).

    Timestamps are IST (``+05:30``). ``capacity`` and ``booked_count`` are counts only; no other
    student's data is ever included.
    """

    id: uuid.UUID
    user_id: uuid.UUID
    venue_id: int
    venue_name: str
    sport_id: int
    sport_name: str
    booking_date: date
    start_time: IstDateTime
    end_time: IstDateTime
    status: BookingStatus
    spot_no: int
    player_count: int | None
    cancellation_reason: str | None
    # When it was cancelled (IST), or null: still CONFIRMED, or cancelled before migration 0026.
    cancelled_at: IstDateTime | None
    created_at: datetime
    capacity: int
    booked_count: int
    cancel_until: datetime | None
    undo_until: datetime | None
    can_cancel: bool
