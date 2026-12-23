"""Pure interval arithmetic and helpers of ``GET /admin/analytics`` (#73)."""

from datetime import date, datetime, time
from types import SimpleNamespace

import pytest

from app.core.errors import ApiError
from app.core.time import IST
from app.services.analytics import build_timeline, months_in, top_hours, validate_range
from app.services.analytics_utilization import (
    Hours,
    ScheduleChange,
    ScheduleTimeline,
    court_minutes,
    days_between,
    merge,
    operating_windows,
    utilization_pct,
)

D1 = date(2026, 11, 2)


def at(h: int, m: int = 0, day: date = D1) -> datetime:
    return datetime(day.year, day.month, day.day, h, m, tzinfo=IST)


DEFAULT = ScheduleTimeline.build(Hours(time(8), time(20)), [])


def test_merge_joins_touching_and_overlapping() -> None:
    assert merge([(at(9), at(10)), (at(10), at(11)), (at(8), at(9, 30)), (at(13), at(14))]) == [
        (at(8), at(11)),
        (at(13), at(14)),
    ]


def test_utilization_zero_denominator_and_rounding() -> None:
    assert utilization_pct(10, 0) == 0.0
    assert utilization_pct(10, -5) == 0.0
    assert utilization_pct(18600, 34560) == 53.8


def test_a_booked_court_never_reads_as_unused() -> None:
    # 120 minutes over a year of open time is 0.0432%: rounding to one decimal gave 0.0, and the
    # History chart then said no court had been used while its table listed the bookings.
    assert utilization_pct(120, 277_620) == 0.1
    assert utilization_pct(1, 10_000_000) == 0.1
    # Nothing booked is still nothing.
    assert utilization_pct(0, 277_620) == 0.0


def test_whole_court_partly_booked() -> None:
    # 12 operating hours = 720 min; two one-hour bookings = 120 min.
    result = court_minutes(
        days=[D1],
        capacity=1,
        timeline=DEFAULT,
        bookings=[(at(9), at(10)), (at(15), at(16))],
        blocks=[],
    )
    assert (result.booked, result.available) == (120, 720)
    assert result.utilization_pct == 16.7


def test_shared_court_counts_player_minutes() -> None:
    result = court_minutes(
        days=[D1],
        capacity=4,
        timeline=DEFAULT,
        bookings=[(at(9), at(10))] * 3,
        blocks=[],
    )
    assert (result.booked, result.available) == (180, 2880)


def test_block_minutes_are_subtracted_and_merged() -> None:
    result = court_minutes(
        days=[D1],
        capacity=1,
        timeline=DEFAULT,
        bookings=[],
        blocks=[(at(10), at(11, 30)), (at(11), at(11, 30))],  # overlap: a safeguard only
    )
    assert result.available == 720 - 90


def test_block_outside_hours_is_clipped_away() -> None:
    result = court_minutes(
        days=[D1], capacity=1, timeline=DEFAULT, bookings=[], blocks=[(at(19), at(22))]
    )
    assert result.available == 720 - 60


def test_court_blocked_all_day_is_zero_not_an_error() -> None:
    result = court_minutes(
        days=[D1], capacity=2, timeline=DEFAULT, bookings=[], blocks=[(at(6), at(23))]
    )
    assert result.available == 0
    assert result.utilization_pct == 0.0


def test_hours_change_mid_range_uses_old_then_new() -> None:
    day2, day3 = date(2026, 11, 3), date(2026, 11, 4)
    timeline = ScheduleTimeline.build(
        Hours(time(8), time(20)),
        [ScheduleChange(effective_at=at(0, day=day3), hours=Hours(time(10), time(18)))],
    )
    result = court_minutes(
        days=[D1, day2, day3], capacity=1, timeline=timeline, bookings=[], blocks=[]
    )
    assert result.available == 720 * 2 + 480


def test_change_during_a_day_splits_at_effective_at() -> None:
    timeline = ScheduleTimeline.build(
        Hours(time(8), time(20)),
        [ScheduleChange(effective_at=at(12), hours=Hours(time(14), time(18)))],
    )
    # Old hours 08:00-12:00 (240), new hours 14:00-18:00 (240).
    assert operating_windows(D1, timeline) == [(at(8), at(12)), (at(14), at(18))]


def test_booking_kept_from_old_hours_still_counts() -> None:
    timeline = ScheduleTimeline.build(Hours(time(10), time(18)), [])
    result = court_minutes(
        days=[D1], capacity=1, timeline=timeline, bookings=[(at(19), at(20))], blocks=[]
    )
    assert result.booked == 60
    assert result.available == 480 + 60


def test_days_between_inclusive() -> None:
    assert len(days_between(date(2026, 11, 1), date(2026, 11, 30))) == 30


def _settings() -> SimpleNamespace:
    return SimpleNamespace(opening_time=time(9), closing_time=time(21))


def test_timeline_without_audit_rows_uses_current_settings() -> None:
    timeline = build_timeline(_settings(), [])  # type: ignore[arg-type]
    assert timeline.initial == Hours(time(9), time(21))
    assert timeline.changes == ()


def test_timeline_from_audit_rows() -> None:
    rows = [
        (
            at(11, day=date(2026, 11, 10)),
            {
                "before": {"opening_time": "08:00", "closing_time": "20:00"},
                "after": {"opening_time": "09:00", "closing_time": "21:00"},
                "effective_at": "2026-11-10T11:00:00+05:30",
            },
        ),
        ("bad", {"effective_at": "x", "after": {}}),
    ]
    timeline = build_timeline(_settings(), rows[:1])  # type: ignore[arg-type]
    assert timeline.initial == Hours(time(8), time(20))
    assert timeline.changes == (
        ScheduleChange(datetime(2026, 11, 10, 11, tzinfo=IST), Hours(time(9), time(21))),
    )


def test_top_hours() -> None:
    counts = {17: 240, 18: 200, 16: 100, 8: 1}
    peak, low = top_hours(counts, [8, 13, 14, 16, 17, 18])
    assert peak == [17, 18, 16]
    assert low == [13, 14, 8]
    assert top_hours({}, [8, 9]) == ([], [])


def test_months_in() -> None:
    assert months_in(date(2025, 11, 20), date(2026, 1, 2)) == ["2025-11", "2025-12", "2026-01"]


def test_validate_range() -> None:
    validate_range(date(2026, 1, 1), date(2026, 12, 31))  # 365 days
    validate_range(date(2024, 1, 1), date(2024, 12, 31))  # 366 days (leap year)
    with pytest.raises(ApiError):
        validate_range(date(2026, 1, 2), date(2026, 1, 1))
    with pytest.raises(ApiError):
        validate_range(date(2025, 1, 1), date(2026, 1, 2))  # 367 days
