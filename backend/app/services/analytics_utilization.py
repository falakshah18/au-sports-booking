"""Court utilisation for ``GET /admin/analytics`` (#73; booking-engine.md section 1).

Pure interval arithmetic, no database. Production computes this in SQL
(``app.repositories.analytics.court_utilization``); ``court_minutes`` here is the readable
reference implementation that the SQL is tested against, and the timeline/formula helpers the
service still uses.

``utilization_pct = sum CONFIRMED booked minutes / sum over courts (capacity x (operating minutes -
merged, clipped block minutes)) x 100``, ``0.0`` when the denominator is ``<= 0``.

* **Operating set** of a court on an IST day: the union of the opening windows in force at each
  moment of that day (the schedule timeline rebuilt from the ``SETTINGS_UPDATED`` audit rows:
  before the first change the hours it replaced, from each ``effective_at`` its new hours) and
  the intervals of the court's ``CONFIRMED`` bookings that day (a booking kept after a settings
  change may lie outside today's hours; it still counts).
* **Booked minutes** are the ``CONFIRMED`` booking minutes inside that set (player-minutes: two
  spots booked for an hour are 120). Cancelled bookings are never counted.
* **Block minutes** are the union of the court's blocks that day, clipped to the set.
"""

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Final

from app.core.time import IST

type Interval = tuple[datetime, datetime]

SECONDS_PER_MINUTE: Final = 60


@dataclass(frozen=True, slots=True)
class Hours:
    """Opening hours (IST wall-clock): ``opening_time < closing_time``."""

    opening: time
    closing: time


@dataclass(frozen=True, slots=True)
class ScheduleChange:
    """From ``effective_at`` on, ``hours`` are in force."""

    effective_at: datetime
    hours: Hours


@dataclass(frozen=True, slots=True)
class ScheduleTimeline:
    """The opening hours over time: ``initial`` until the first change, then each change."""

    initial: Hours
    changes: tuple[ScheduleChange, ...] = ()

    @classmethod
    def build(cls, initial: Hours, changes: Iterable[ScheduleChange]) -> "ScheduleTimeline":
        return cls(initial=initial, changes=tuple(sorted(changes, key=lambda c: c.effective_at)))

    def periods(self) -> list[tuple[datetime | None, datetime | None, Hours]]:
        """``(from, until, hours)`` periods (``None`` = unbounded), in order."""
        starts = [None, *(c.effective_at for c in self.changes)]
        ends = [*(c.effective_at for c in self.changes), None]
        hours = [self.initial, *(c.hours for c in self.changes)]
        return list(zip(starts, ends, hours, strict=True))

    def all_hours(self) -> list[Hours]:
        return [self.initial, *(c.hours for c in self.changes)]


def merge(intervals: Iterable[Interval]) -> list[Interval]:
    """Sorted, non-overlapping union; touching intervals join."""
    merged: list[Interval] = []
    for start, end in sorted(intervals):
        if start >= end:
            continue
        if merged and start <= merged[-1][1]:
            if end > merged[-1][1]:
                merged[-1] = (merged[-1][0], end)
        else:
            merged.append((start, end))
    return merged


def clip(intervals: Sequence[Interval], bounds: Sequence[Interval]) -> list[Interval]:
    """The parts of ``intervals`` inside ``bounds`` (both already merged)."""
    out: list[Interval] = []
    for start, end in intervals:
        for b_start, b_end in bounds:
            lo, hi = max(start, b_start), min(end, b_end)
            if lo < hi:
                out.append((lo, hi))
    return merge(out)


def minutes(intervals: Iterable[Interval]) -> float:
    """Total length of ``intervals`` in minutes (they must not overlap)."""
    return sum((end - start).total_seconds() for start, end in intervals) / SECONDS_PER_MINUTE


def operating_windows(day: date, timeline: ScheduleTimeline) -> list[Interval]:
    """The opening windows in force on IST ``day``, merged: each period's hours, cut to the
    moments that period lasted."""
    windows: list[Interval] = []
    for since, until, hours in timeline.periods():
        start = datetime.combine(day, hours.opening, tzinfo=IST)
        end = datetime.combine(day, hours.closing, tzinfo=IST)
        if since is not None:
            start = max(start, since)
        if until is not None:
            end = min(end, until)
        windows.append((start, end))
    return merge(windows)


@dataclass(frozen=True, slots=True)
class CourtMinutes:
    """One court over the range: ``booked`` player-minutes and ``available`` capacity-minutes."""

    booked: float
    available: float

    @property
    def utilization_pct(self) -> float:
        return utilization_pct(self.booked, self.available)


def utilization_pct(booked: float, available: float) -> float:
    """``booked / available x 100`` to 1 decimal; ``0.0`` when ``available <= 0``.

    A booked court never answers ``0.0``: a couple of hours across a year is 0.04%, which rounds
    to nothing at one decimal and made the app say no court had been used.
    """
    if available <= 0:
        return 0.0
    pct = round(booked / available * 100, 1)
    return pct if pct > 0 or booked <= 0 else 0.1


def days_between(first: date, last: date) -> list[date]:
    return [first + timedelta(days=n) for n in range((last - first).days + 1)]


def court_minutes(
    *,
    days: Sequence[date],
    capacity: int,
    timeline: ScheduleTimeline,
    bookings: Iterable[Interval],
    blocks: Iterable[Interval],
) -> CourtMinutes:
    """Booked and available minutes of one court over ``days``.

    ``bookings`` are the court's ``CONFIRMED`` intervals and ``blocks`` its blocks, each interval
    on the IST day of its start (a booking or block never crosses midnight).
    """
    bookings_by_day: dict[date, list[Interval]] = {}
    for interval in bookings:
        bookings_by_day.setdefault(interval[0].astimezone(IST).date(), []).append(interval)
    blocks_by_day: dict[date, list[Interval]] = {}
    for interval in blocks:
        blocks_by_day.setdefault(interval[0].astimezone(IST).date(), []).append(interval)

    booked = 0.0
    available = 0.0
    for day in days:
        day_bookings = merge(bookings_by_day.get(day, ()))
        # Spots are separate bookings on one interval: sum their lengths, never merge them.
        operating = merge([*operating_windows(day, timeline), *day_bookings])
        for interval in bookings_by_day.get(day, ()):
            booked += minutes(clip([interval], operating))
        blocked = clip(merge(blocks_by_day.get(day, ())), operating)
        available += capacity * (minutes(operating) - minutes(blocked))
    return CourtMinutes(booked=booked, available=available)
