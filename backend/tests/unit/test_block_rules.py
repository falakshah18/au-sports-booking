"""Pure block rules (#64): the reason (decision H22) and the weekly expansion.

No database: ``clean_block_reason`` and ``expand_recurrence`` are plain functions.
"""

from datetime import date, timedelta

import pytest

from app.core.errors import ApiError, ErrorCode
from app.models.admin_block import BLOCK_REASON_MAX_LENGTH
from app.schemas.blocks import BlockRecurrence
from app.services.blocks import clean_block_reason, expand_recurrence

TODAY = date(2026, 12, 14)  # a Monday


def _refused(call: object, field: str) -> None:
    assert isinstance(call, ApiError)
    assert call.status_code == 400
    assert call.error_code == ErrorCode.INVALID_BLOCK_RANGE
    assert call.details == {"field": field}


# --- Reason (H22: required, at most 120, cleaned like other reasons) ---------------------------


@pytest.mark.parametrize(
    ("raw", "stored"),
    [
        ("  Team training  ", "Team training"),
        ("Team\ntraining", "Team training"),
        ("Team\r\n\t training", "Team  training"),
        ("Team\u2028training", "Team training"),
        ("Team\u2029\u2029training", "Team training"),
        ("\u202eevil\u202c reason", "evil reason"),
        ("WSP\u2066 match\u2069", "WSP match"),
        ("\u200bWSP\u200b", "WSP"),
        ("\x00Repairs\x07", "Repairs"),
        (
            "\U0001f468\u200d\U0001f469\u200d\U0001f467 family day",
            "\U0001f468\u200d\U0001f469\u200d\U0001f467 family day",
        ),
        ("\u0a95\u0acd\u200d\u0ab7 practice", "\u0a95\u0acd\u200d\u0ab7 practice"),
    ],
)
def test_reason_is_cleaned_like_other_reasons(raw: str, stored: str) -> None:
    assert clean_block_reason(raw) == stored


@pytest.mark.parametrize(
    "raw",
    ["", "   ", "\n\t", "\u200b\u200b", "\u202e\u202c", "\u3164", "\u2800 \u034f", "\x00"],
)
def test_a_reason_with_nothing_to_see_is_refused(raw: str) -> None:
    with pytest.raises(ApiError) as caught:
        clean_block_reason(raw)
    _refused(caught.value, "reason")


def test_the_limit_is_120_characters_after_cleaning() -> None:
    assert BLOCK_REASON_MAX_LENGTH == 120
    longest = "x" * BLOCK_REASON_MAX_LENGTH
    assert clean_block_reason(longest) == longest
    assert clean_block_reason(f"  {longest}\n") == longest
    assert clean_block_reason("\u202e" + longest) == longest
    with pytest.raises(ApiError) as caught:
        clean_block_reason(longest + "y")
    _refused(caught.value, "reason")


def test_invisible_characters_inside_count_towards_the_limit() -> None:
    """The database counts every character (``char_length``), so the API does too."""
    with pytest.raises(ApiError) as caught:
        clean_block_reason("x" * 55 + "\u200d" * 11 + "x" * 55)
    _refused(caught.value, "reason")


def test_a_lone_surrogate_is_refused_not_a_500() -> None:
    with pytest.raises(ApiError) as caught:
        clean_block_reason("Practice \ud800")
    _refused(caught.value, "reason")


# --- Weekly expansion -------------------------------------------------------------------------


def _rec(weekdays: list[int], start: date, end: date) -> BlockRecurrence:
    return BlockRecurrence(weekdays=weekdays, from_date=start, to_date=end)


def test_weekdays_are_python_weekday_numbers() -> None:
    week = expand_recurrence(
        _rec([0, 6], TODAY, TODAY + timedelta(days=13)), today=TODAY, max_days=183
    )
    assert week == [date(2026, 12, 14), date(2026, 12, 20), date(2026, 12, 21), date(2026, 12, 27)]
    assert [d.weekday() for d in week] == [0, 6, 0, 6]


def test_expansion_crosses_the_year_end() -> None:
    days = expand_recurrence(
        _rec([3, 4], date(2026, 12, 28), date(2027, 1, 8)), today=TODAY, max_days=183
    )
    assert days == [date(2026, 12, 31), date(2027, 1, 1), date(2027, 1, 7), date(2027, 1, 8)]


def test_a_series_of_one_day_and_the_longest_span() -> None:
    assert expand_recurrence(_rec([0], TODAY, TODAY), today=TODAY, max_days=183) == [TODAY]
    longest = expand_recurrence(
        _rec(list(range(7)), TODAY, TODAY + timedelta(days=183)), today=TODAY, max_days=183
    )
    assert len(longest) == 184
    with pytest.raises(ApiError) as caught:
        expand_recurrence(_rec([0], TODAY, TODAY + timedelta(days=184)), today=TODAY, max_days=183)
    _refused(caught.value, "recurrence.to_date")


def test_expansion_refusals() -> None:
    cases: list[tuple[BlockRecurrence, str]] = [
        (_rec([], TODAY, TODAY), "recurrence.weekdays"),
        (_rec([7], TODAY, TODAY), "recurrence.weekdays"),
        (_rec([-1], TODAY, TODAY), "recurrence.weekdays"),
        (_rec([1, 1], TODAY, TODAY), "recurrence.weekdays"),
        (_rec([0], TODAY - timedelta(days=1), TODAY), "recurrence.from_date"),
        (_rec([0], TODAY + timedelta(days=2), TODAY + timedelta(days=1)), "recurrence.to_date"),
    ]
    for recurrence, field in cases:
        with pytest.raises(ApiError) as caught:
            expand_recurrence(recurrence, today=TODAY, max_days=183)
        _refused(caught.value, field)


def test_the_last_possible_date_does_not_overflow() -> None:
    last = date.max
    days = expand_recurrence(
        _rec(list(range(7)), last - timedelta(days=6), last), today=TODAY, max_days=183
    )
    assert days[-1] == last
    assert len(days) == 7


@pytest.mark.parametrize(("span", "allowed"), [(182, True), (183, True), (184, False)])
def test_the_series_limit_counts_days_after_the_first_day(span: int, allowed: bool) -> None:
    """Raters, 22 Dec 2026: the server and the New block form disagreed by one day.

    api-design.md is the contract: ``to_date - from_date <= max_block_series_days``. So with the
    default 183 the last date may be 183 days after the first (184 dates counting both ends);
    the form (blockModel.ts ``lastAllowedDay``) now allows exactly that day too.
    """
    recurrence = _rec(list(range(7)), TODAY, TODAY + timedelta(days=span))
    if allowed:
        assert len(expand_recurrence(recurrence, today=TODAY, max_days=183)) == span + 1
        return
    with pytest.raises(ApiError) as caught:
        expand_recurrence(recurrence, today=TODAY, max_days=183)
    _refused(caught.value, "recurrence.to_date")
    assert caught.value.message == (
        "A repeating block can end at most 183 days after its first day."
    )
