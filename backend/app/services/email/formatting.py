"""Wording helpers shared by every email (#76): dates, slots in IST and the greeting.

Month and weekday names are English whatever the server locale (the container runs ``C.UTF-8``;
these never go through the locale's own names).
"""

import re
import unicodedata
from datetime import date, datetime

from app.core.time import to_ist
from app.schemas.admin_users import clean_reason, visible_length

__all__ = [
    "first_name",
    "format_date",
    "format_day",
    "format_short_date",
    "format_slot",
    "format_time",
    "one_line",
]

_MONTHS = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
)
_WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def format_date(d: date) -> str:
    """``30 June 2027``: the long form, for the approved email."""
    return f"{d.day} {_MONTHS[d.month - 1]} {d.year}"


def format_short_date(d: date) -> str:
    """``31 Dec 2026``: the short form the reminder and cancellation emails use (#77)."""
    return f"{d.day} {_MONTHS[d.month - 1][:3]} {d.year}"


def format_day(d: date) -> str:
    """``Fri 11 Dec``."""
    return f"{_WEEKDAYS[d.weekday()]} {d.day} {_MONTHS[d.month - 1][:3]}"


def format_time(dt: datetime) -> str:
    """``5:00 PM``: 12-hour clock of ``dt`` as given (convert to IST first)."""
    return f"{dt.hour % 12 or 12}:{dt.minute:02d} {'AM' if dt.hour < 12 else 'PM'}"


def format_slot(start: datetime, end: datetime) -> str:
    """``Fri 11 Dec, 5:00-6:00 PM`` (an en dash) in IST; both meridiems across noon or midnight."""
    start, end = to_ist(start), to_ist(end)
    begin = format_time(start)
    if (start.hour < 12) == (end.hour < 12):
        begin = begin[:-3]  # "5:00-6:00 PM", but "11:00 AM-12:00 PM"
    return f"{format_day(start)}, {begin}\N{EN DASH}{format_time(end)}"


def one_line(text: str) -> str:
    """Drop control characters (NUL, escape ...), collapse every run of whitespace (line breaks
    included) to one space and trim, so a value is one line of printable text."""
    printable = "".join(ch for ch in text if ch.isspace() or unicodedata.category(ch) != "Cc")
    return re.sub(r"\s+", " ", printable).strip()


def first_name(full_name: str | None) -> str:
    """The first word of ``full_name`` for "Hi …,", or ``there`` when nothing visible is left.

    The name comes from Google, so it is cleaned like a reject reason first: direction controls
    and control characters are dropped and invisible characters are trimmed, while joiners inside
    a word (Gujarati, Hindi) are kept.
    """
    for word in clean_reason(full_name or "").split():
        word = clean_reason(word)
        if visible_length(word) > 0:
            return word
    return "there"
