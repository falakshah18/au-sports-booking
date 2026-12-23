"""Sports & courts schemas: ``/admin/sports`` (Super admin, ADR-014, decision of 18 Dec 2026).

A sport has a name and a number of courts; every court is a whole court booked by one student
(capacity 1) and named "Court 1" to "Court N". There is no per-court object in the API.
"""

import unicodedata
from datetime import datetime
from typing import Annotated, Any, Final, Self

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
from app.schemas.text import PLAIN_TEXT_MESSAGE, clean_text_line
from app.services.court_plan import MAX_COURTS

__all__ = [
    "SPORT_NAME_MAX_LENGTH",
    "AdminSport",
    "AffectedBooking",
    "AffectedCourt",
    "CreateSportRequest",
    "SportChangePreview",
    "SportChangeResult",
    "UpdateSportRequest",
    "sport_name_key",
]

SPORT_NAME_MAX_LENGTH: Final = 50
"""Longest sport name: the width of ``sports.name`` (a longer one would need a migration)."""
PREVIEW_BOOKINGS_LIMIT: Final = 20
"""Bookings listed by a preview; the counts always cover all of them."""

NAME_BLANK_MESSAGE: Final = "Give the sport a name."
NAME_TOO_LONG_MESSAGE: Final = (
    f"Keep the sport name to {SPORT_NAME_MAX_LENGTH} characters or fewer."
)
NAME_NO_LETTER_MESSAGE: Final = "Use at least one letter in the sport name."
NAME_SCRIPTS_MESSAGE: Final = (
    "Use letters from one writing system in the name (not Latin mixed with Cyrillic or Greek)."
)
NOTHING_TO_CHANGE_MESSAGE: Final = "Send at least one of name, court_count or is_active."

# Scripts whose letters look like Latin ones (a Cyrillic a is not a Latin a): a name that mixes
# them with Latin could pass for another sport's name, so it is refused.
_LOOKALIKE_SCRIPTS: Final = frozenset({"CYRILLIC", "GREEK"})


def _scripts(name: str) -> set[str]:
    scripts: set[str] = set()
    for ch in name:
        if ch.isalpha():
            try:
                scripts.add(unicodedata.name(ch).split()[0])
            except ValueError:  # no name: not a letter we can place
                continue
    return scripts


def _is_invisible(ch: str) -> bool:
    return unicodedata.category(ch) == "Cf" or ch in BLANK_CHARACTERS


def clean_sport_name(value: str) -> str:
    """A sport name as typed: composed (NFC), trimmed, runs of spaces made one, 1-50 characters.

    Control and direction characters are refused (``ValueError``) like every other name, and so
    is Latin mixed with Cyrillic or Greek letters (a lookalike of another sport's name).
    """
    try:
        text = clean_text_line(value)
    except ValueError:
        raise ValueError(PLAIN_TEXT_MESSAGE) from None
    name = " ".join(text.split())
    if not name:
        raise ValueError(NAME_BLANK_MESSAGE)
    if len(name) > SPORT_NAME_MAX_LENGTH:
        raise ValueError(NAME_TOO_LONG_MESSAGE)
    # A name of only emoji, digits or marks ("🎾🎾") can't be read out or searched for (raters,
    # 22 Dec 2026): one letter in any script is enough.
    if not any(unicodedata.category(ch).startswith("L") for ch in name):
        raise ValueError(NAME_NO_LETTER_MESSAGE)
    scripts = _scripts(name)
    if "LATIN" in scripts and scripts & _LOOKALIKE_SCRIPTS:
        raise ValueError(NAME_SCRIPTS_MESSAGE)
    return name


def sport_name_key(name: str) -> str:
    """What two sport names are compared by: equal keys are the same name (``409``).

    Compatibility forms are folded (NFKC: fullwidth letters, ligatures, odd spaces), then case
    (full case folding, so ``"Stra\u00dfe"`` equals ``"STRASSE"``), invisible characters are left
    out and every run of spaces counts as one. Computed in Python, never by the database locale.
    """
    folded = unicodedata.normalize("NFKC", unicodedata.normalize("NFKC", name).casefold())
    return " ".join("".join(ch for ch in folded if not _is_invisible(ch)).split())


type SportName = Annotated[StrictStr, AfterValidator(clean_sport_name)]
type CourtCount = Annotated[StrictInt, Field(ge=1, le=MAX_COURTS)]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class CreateSportRequest(_StrictModel):
    """Body of ``POST /admin/sports``: a name and how many whole courts it has."""

    name: SportName
    court_count: CourtCount


class UpdateSportRequest(_StrictModel):
    """Body of ``PATCH /admin/sports/{id}``: any of the three; a key left out stays as it is.

    ``null`` is a ``422`` for every key: nothing here can be cleared.
    """

    name: SportName | None = None
    court_count: CourtCount | None = None
    is_active: StrictBool | None = None

    @model_validator(mode="before")
    @classmethod
    def _no_nulls(cls, data: Any) -> Any:
        if isinstance(data, dict):
            for key, value in data.items():
                if value is None and key in cls.model_fields:
                    raise ValueError(f"Leave {key} out instead of sending null.")
        return data

    @model_validator(mode="after")
    def _something(self) -> Self:
        if not self.model_fields_set:
            raise ValueError(NOTHING_TO_CHANGE_MESSAGE)
        return self


class AdminSport(_StrictModel):
    """A sport as the Super admin sees it, open or closed."""

    id: int
    name: str
    is_active: bool
    court_count: int
    """Open courts (``is_active`` courts); a closed sport keeps its number for when it reopens."""
    upcoming_bookings_count: int
    """``CONFIRMED`` bookings that have not ended yet, on any court of the sport."""


class AffectedBooking(_StrictModel):
    """One booking a change would cancel (times in IST)."""

    booking_id: str
    student_name: str
    # A staff member's own booking (ADR-017, open item 35).
    booked_by_staff: bool
    venue_name: str
    start_time: datetime
    end_time: datetime


class AffectedCourt(_StrictModel):
    """A court a change retires or closes and the bookings it would cancel there."""

    name: str
    bookings_count: int


class SportChangePreview(_StrictModel):
    """``PATCH /admin/sports/{id}?preview=true``: what the same body would cancel; saves nothing."""

    affected_bookings_count: int
    affected_students_count: int
    courts: list[AffectedCourt]
    """Courts the change would retire (or all open courts when closing), highest number first."""
    bookings: list[AffectedBooking]
    """The first ``PREVIEW_BOOKINGS_LIMIT`` of them by start time; the counts cover all."""

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if self.affected_bookings_count < len(self.bookings):
            raise ValueError("affected_bookings_count cannot be less than the bookings listed.")
        return self


class SportChangeResult(_StrictModel):
    """``PATCH /admin/sports/{id}``: the saved sport and what the change cancelled."""

    sport: AdminSport
    cancelled_bookings_count: int
    cancelled_students_count: int
