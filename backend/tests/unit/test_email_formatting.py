"""Shared email wording helpers (#76): dates, slots in IST and the first-name greeting."""

from datetime import UTC, date, datetime, timedelta, timezone

import pytest

from app.services.email.formatting import (
    first_name,
    format_date,
    format_short_date,
    format_slot,
)

IST = timezone(timedelta(hours=5, minutes=30))


@pytest.mark.parametrize(
    ("day", "long", "short"),
    [
        (date(2027, 6, 30), "30 June 2027", "30 Jun 2027"),
        (date(2027, 1, 1), "1 January 2027", "1 Jan 2027"),
        (date(2028, 2, 29), "29 February 2028", "29 Feb 2028"),
    ],
)
def test_dates_have_no_leading_zero(day: date, long: str, short: str) -> None:
    assert format_date(day) == long
    assert format_short_date(day) == short


def test_a_slot_is_shown_in_ist_with_one_meridiem() -> None:
    start = datetime(2026, 12, 11, 11, 30, tzinfo=UTC)  # 17:00 IST
    assert format_slot(start, start + timedelta(hours=1)) == "Fri 11 Dec, 5:00\u20136:00 PM"


def test_a_slot_across_noon_names_both_meridiems() -> None:
    start = datetime(2026, 12, 11, 11, 0, tzinfo=IST)
    assert format_slot(start, start + timedelta(hours=1)) == "Fri 11 Dec, 11:00 AM\u201312:00 PM"


def test_a_slot_near_ist_midnight_uses_the_ist_day() -> None:
    start = datetime(2026, 12, 10, 18, 30, tzinfo=UTC)  # 00:00 IST on the 11th
    assert format_slot(start, start + timedelta(minutes=45)) == "Fri 11 Dec, 12:00\u201312:45 AM"


@pytest.mark.parametrize(
    ("full_name", "expected"),
    [
        ("Asha Rao", "Asha"),
        ("asha", "asha"),
        (None, "there"),
        ("", "there"),
        ("  \t ", "there"),
        ("\u200b\u2060\ufeff", "there"),
        ("\u3164 \u3164", "there"),
        ("\u202e\u202d", "there"),
        ("\u202eAsha Rao", "Asha"),
        ("Asha\u200b Rao", "Asha"),
        ("નમ્\u200dરતા શાહ", "નમ્\u200dરતા"),
        ("Asha\nRao", "Asha"),
        ("Asha\x00Rao", "AshaRao"),
    ],
)
def test_first_name(full_name: str | None, expected: str) -> None:
    assert first_name(full_name) == expected
