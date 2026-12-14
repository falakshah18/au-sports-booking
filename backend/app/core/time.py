"""Timezone-aware IST (Asia/Kolkata) and UTC time helpers.

Every "now" in the app comes from ``now_utc`` / ``now_ist``. The Playwright stack (#91) moves that
clock back with ``TEST_CLOCK_OFFSET_SECONDS`` (seconds, at most a day, never forward: session
``iat`` is checked against the real clock), so no end-to-end journey crosses midnight or depends
on the time of day. The offset applies only when the ``APP_ENV`` environment variable is exactly
``test``; ``AppConfig`` also refuses to start with it set anywhere else.
"""

import os
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

IST = ZoneInfo("Asia/Kolkata")

TEST_CLOCK_OFFSET_ENV = "TEST_CLOCK_OFFSET_SECONDS"
MAX_TEST_CLOCK_OFFSET_SECONDS = 86_400


def e2e_clock_offset() -> timedelta:
    """The E2E clock offset: zero unless ``APP_ENV=test`` and a valid backward offset is set."""
    if os.environ.get("APP_ENV") != "test":
        return timedelta(0)
    raw = os.environ.get(TEST_CLOCK_OFFSET_ENV, "").strip()
    try:
        seconds = int(raw)
    except ValueError:
        return timedelta(0)
    if not -MAX_TEST_CLOCK_OFFSET_SECONDS <= seconds <= 0:
        return timedelta(0)
    return timedelta(seconds=seconds)


def now_utc() -> datetime:
    """Return the current timezone-aware UTC datetime."""
    return datetime.now(UTC) + e2e_clock_offset()


def now_ist() -> datetime:
    """Return the current timezone-aware IST datetime."""
    return now_utc().astimezone(IST)


def today_ist() -> date:
    """Return today's calendar date in IST."""
    return now_ist().date()


def to_ist(dt: datetime) -> datetime:
    """Convert an aware datetime to IST; reject naive datetimes."""
    if dt.tzinfo is None or dt.utcoffset() is None:
        raise ValueError("Naive datetime cannot be converted to IST; attach a timezone first.")
    return dt.astimezone(IST)
