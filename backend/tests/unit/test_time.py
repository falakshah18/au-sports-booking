"""Unit tests for IST and UTC time helpers."""

from datetime import UTC, date, datetime

import pytest
import time_machine

from app.core.time import IST, now_ist, now_utc, to_ist, today_ist


def test_to_ist_rejects_naive_datetime() -> None:
    naive = datetime(2026, 12, 11, 10, 0, 0)  # noqa: DTZ001

    with pytest.raises(ValueError, match="Naive datetime"):
        to_ist(naive)


def test_to_ist_converts_utc_datetime() -> None:
    utc_dt = datetime(2026, 12, 11, 18, 45, 0, tzinfo=UTC)
    ist_dt = to_ist(utc_dt)

    assert ist_dt.tzinfo == IST
    assert ist_dt.year == 2026
    assert ist_dt.month == 12
    assert ist_dt.day == 12
    assert ist_dt.hour == 0
    assert ist_dt.minute == 15


def test_today_ist_rolls_over_at_1845_utc() -> None:
    with time_machine.travel(datetime(2026, 12, 11, 18, 45, 0, tzinfo=UTC), tick=False):
        assert today_ist() == date(2026, 12, 12)
        current = now_ist()
        assert current.tzinfo == IST
        assert (current.hour, current.minute) == (0, 15)


def test_now_helpers_return_aware_datetimes() -> None:
    assert now_utc().tzinfo == UTC
    assert now_ist().tzinfo == IST
