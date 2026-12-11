"""Timezone-aware IST (Asia/Kolkata) and UTC time helpers."""

from datetime import UTC, date, datetime
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")


def now_utc() -> datetime:
    """Return the current timezone-aware UTC datetime."""
    return datetime.now(UTC)


def now_ist() -> datetime:
    """Return the current timezone-aware IST datetime."""
    return datetime.now(IST)


def today_ist() -> date:
    """Return today's calendar date in IST."""
    return now_ist().date()


def to_ist(dt: datetime) -> datetime:
    """Convert an aware datetime to IST; reject naive datetimes."""
    if dt.tzinfo is None or dt.utcoffset() is None:
        raise ValueError("Naive datetime cannot be converted to IST; attach a timezone first.")
    return dt.astimezone(IST)
