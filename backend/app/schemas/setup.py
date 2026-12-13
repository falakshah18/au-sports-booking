"""Courts & spots schemas: ``/admin/sports`` and ``/admin/venues`` (api-design.md; #66).

A "venue" is a court in the UI. ``capacity`` 1 is a whole court, above 1 shared spots (ADR-008).
"""

import unicodedata
from datetime import datetime
from typing import Annotated, Final, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictInt,
    StrictStr,
    model_validator,
)

from app.schemas.admin_users import BLANK_CHARACTERS
from app.schemas.booking import INT4_MAX, INT4_MIN

__all__ = [
    "SPORT_NAME_MAX_LENGTH",
    "VENUE_NAME_MAX_LENGTH",
    "AdminSport",
    "AdminVenue",
    "AffectedBooking",
    "ClosurePreview",
    "CreateSportRequest",
    "CreateVenueRequest",
    "SportUpdateResult",
    "UpdateSportRequest",
    "UpdateVenueRequest",
    "VenueUpdateResult",
]

SPORT_NAME_MAX_LENGTH: Final = 50
"""Longest sport name: the width of ``sports.name`` (the issue's 60 would need a migration)."""
VENUE_NAME_MAX_LENGTH: Final = 60
"""Longest court name after trimming (the column, ``venues.name``, is 100)."""
CAPACITY_MAX: Final = 50
"""Largest ``capacity``: a typo guard (G31). V1 courts are whole courts; the UI hides it (G30)."""
SLOT_DURATION_STEP: Final = 5

_DIRECTION_CONTROLS: Final = frozenset("\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")
_PLAIN_TEXT: Final = "Write the name as plain text."


def _is_invisible(ch: str) -> bool:
    return unicodedata.category(ch) == "Cf" or ch in BLANK_CHARACTERS


def _trim(text: str) -> str:
    start, end = 0, len(text)
    while start < end and (text[start].isspace() or _is_invisible(text[start])):
        start += 1
    while end > start and (text[end - 1].isspace() or _is_invisible(text[end - 1])):
        end -= 1
    return text[start:end]


def _clean_name(value: str, max_length: int, noun: str) -> str:
    """Compose (NFC), trim and check ``value``: 1 to ``max_length`` characters of plain text."""
    if any(unicodedata.category(ch) == "Cs" or ch in _DIRECTION_CONTROLS for ch in value):
        raise ValueError(_PLAIN_TEXT)
    name = _trim(unicodedata.normalize("NFC", value))
    if any(unicodedata.category(ch) == "Cc" for ch in name):
        raise ValueError(_PLAIN_TEXT)
    if not name:
        raise ValueError(f"Give the {noun} a name.")
    if len(name) > max_length:
        raise ValueError(f"Keep the {noun} name to {max_length} characters or fewer.")
    return name


def _sport_name(value: str) -> str:
    return _clean_name(value, SPORT_NAME_MAX_LENGTH, "sport")


def _venue_name(value: str) -> str:
    return _clean_name(value, VENUE_NAME_MAX_LENGTH, "court")


def _slot_step(value: int | None) -> int | None:
    if value is not None and value % SLOT_DURATION_STEP != 0:
        raise ValueError(f"Slot length must be a multiple of {SLOT_DURATION_STEP} minutes.")
    return value


type SportName = Annotated[StrictStr, AfterValidator(_sport_name)]
type VenueName = Annotated[StrictStr, AfterValidator(_venue_name)]
type DailyQuota = Annotated[StrictInt, Field(ge=1, le=20)]
type SlotDuration = Annotated[StrictInt, Field(ge=15, le=240), AfterValidator(_slot_step)]
type Capacity = Annotated[StrictInt, Field(ge=1, le=CAPACITY_MAX)]
type SportId = Annotated[StrictInt, Field(ge=INT4_MIN, le=INT4_MAX)]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class _NoNulls(_StrictModel):
    """A PATCH body: a key left out stays as it is; ``null`` is only meaningful where listed."""

    @model_validator(mode="before")
    @classmethod
    def _reject_null(cls, data: object) -> object:
        if isinstance(data, dict):
            allowed = cls._nullable_fields()
            for key, value in data.items():
                if value is None and key not in allowed and key in cls.model_fields:
                    raise ValueError(f"Leave {key} out instead of sending null.")
        return data

    @classmethod
    def _nullable_fields(cls) -> frozenset[str]:
        return frozenset()


class CreateSportRequest(_StrictModel):
    """Body of ``POST /admin/sports``; the two overrides default to none (the global rule)."""

    name: SportName
    daily_quota_override: DailyQuota | None = None
    slot_duration_override: SlotDuration | None = None
    is_active: StrictBool = True


class UpdateSportRequest(_NoNulls):
    """Body of ``PATCH /admin/sports/{id}``: partial.

    ``null`` clears an override (back to the global rule); a null name or ``is_active`` is a 422.
    """

    name: SportName | None = None
    daily_quota_override: DailyQuota | None = None
    slot_duration_override: SlotDuration | None = None
    is_active: StrictBool | None = None

    @classmethod
    def _nullable_fields(cls) -> frozenset[str]:
        return frozenset({"daily_quota_override", "slot_duration_override"})


class CreateVenueRequest(_StrictModel):
    """Body of ``POST /admin/venues``; ``capacity`` defaults to 1 (a whole court, #61)."""

    sport_id: SportId
    name: VenueName
    capacity: Capacity = 1
    is_active: StrictBool = True


class UpdateVenueRequest(_NoNulls):
    """Body of ``PATCH /admin/venues/{id}`` (``sport_id`` cannot change): partial, no nulls."""

    name: VenueName | None = None
    capacity: Capacity | None = None
    is_active: StrictBool | None = None


class AdminVenue(_StrictModel):
    """A court as staff see it, open or closed."""

    id: int
    sport_id: int
    name: str
    capacity: int
    is_active: bool
    upcoming_bookings_count: int


class AdminSport(_StrictModel):
    """A sport with all its courts, open or closed."""

    id: int
    name: str
    is_active: bool
    daily_quota_override: int | None
    slot_duration_override: int | None
    venues: list[AdminVenue]


class VenueUpdateResult(_StrictModel):
    """``PATCH /admin/venues/{id}``: the saved court and plain-sentence warnings."""

    venue: AdminVenue
    warnings: list[str]


class SportUpdateResult(_StrictModel):
    """``PATCH /admin/sports/{id}``: the saved sport and plain-sentence warnings."""

    sport: AdminSport
    warnings: list[str]


class AffectedBooking(_StrictModel):
    """One booking a closure would cancel (times in IST)."""

    booking_id: str
    student_name: str
    sport_name: str
    venue_name: str
    spot_no: int
    start_time: datetime
    end_time: datetime


class ClosurePreview(_StrictModel):
    """``PATCH ...?preview=true`` with ``{"is_active": false}``: what closing would cancel."""

    affected_bookings_count: int
    affected_students_count: int
    bookings: list[AffectedBooking]

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.affected_bookings_count != len(self.bookings):
            raise ValueError("affected_bookings_count must equal the number of bookings.")
        return self
