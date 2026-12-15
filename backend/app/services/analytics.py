"""``GET /admin/analytics``: usage numbers for History & export (#73).

Counts are SQL aggregates (``app.repositories.analytics``); utilisation is interval arithmetic
over the rows of the range (``app.services.analytics_utilization``). Read-only. Aggregates only.

Choices the docs leave open:
* The schedule timeline comes from ``SETTINGS_UPDATED`` audit rows with ``effective_at``: before
  the first one the hours it replaced (``details.before``), then each ``details.after``. With no
  such row the current settings apply to the whole range. On the day of a change the old hours
  hold until ``effective_at`` and the new ones after.
* Courts that are inactive now (court or sport) are listed and counted only if they had
  ``CONFIRMED`` or ``NO_SHOW`` bookings in the range (there is no deactivation history).
* ``by_hour`` lists every hour inside any opening hours of the range, plus any hour with
  bookings; ``by_weekday`` all 7 days; ``monthly`` every month the range touches.
  ``peak_hours``: up to 3 hours with the most bookings (ties: earlier hour first), only those
  with bookings. ``low_usage_hours``: up to 3 listed hours with the fewest (ties: earlier
  first); both empty when there are no bookings.
"""

from datetime import date, datetime, time
from typing import Any, Final

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import IST, to_ist
from app.models.system_settings import SystemSettings
from app.repositories import analytics as repo
from app.repositories import users as users_repo
from app.schemas.analytics import (
    AnalyticsCourtOut,
    AnalyticsHourOut,
    AnalyticsMonthOut,
    AnalyticsOut,
    AnalyticsTotalsOut,
    AnalyticsWeekdayOut,
)
from app.services.analytics_utilization import (
    Hours,
    Interval,
    ScheduleChange,
    ScheduleTimeline,
    court_minutes,
    days_between,
    utilization_pct,
)

MAX_RANGE_DAYS: Final = 366
TOP_HOURS: Final = 3
RANGE_INVALID: Final = "from_date must be on or before to_date."
RANGE_TOO_LONG: Final = f"The range can be at most {MAX_RANGE_DAYS} days."


def validate_range(first: date, last: date) -> None:
    if first > last:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, RANGE_INVALID)
    if (last - first).days + 1 > MAX_RANGE_DAYS:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, RANGE_TOO_LONG)


def months_in(first: date, last: date) -> list[str]:
    out: list[str] = []
    year, month = first.year, first.month
    while (year, month) <= (last.year, last.month):
        out.append(f"{year:04d}-{month:02d}")
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def _hours(raw: Any) -> Hours | None:
    try:
        opening = time.fromisoformat(raw["opening_time"])
        closing = time.fromisoformat(raw["closing_time"])
    except (KeyError, TypeError, ValueError):
        return None
    return Hours(opening, closing) if opening < closing else None


def build_timeline(
    settings: SystemSettings, audit_rows: list[tuple[datetime, dict[str, Any]]]
) -> ScheduleTimeline:
    """Rebuild the opening hours over time from the schedule-change audit rows."""
    changes: list[ScheduleChange] = []
    first_before: Hours | None = None
    for created_at, details in audit_rows:
        before = _hours(details.get("before"))
        after = _hours(details.get("after"))
        if after is None:
            continue
        try:
            effective = datetime.fromisoformat(details["effective_at"])
        except (KeyError, TypeError, ValueError):
            effective = created_at
        if effective.tzinfo is None:
            effective = effective.replace(tzinfo=IST)
        if first_before is None and before is not None:
            first_before = before
        changes.append(ScheduleChange(effective_at=effective, hours=after))
    current = Hours(settings.opening_time, settings.closing_time)
    return ScheduleTimeline.build(first_before or current, changes)


def top_hours(by_hour: dict[int, int], listed: list[int]) -> tuple[list[int], list[int]]:
    if not any(by_hour.values()):
        return [], []
    peak = sorted((h for h in listed if by_hour.get(h, 0) > 0), key=lambda h: (-by_hour[h], h))
    low = sorted(listed, key=lambda h: (by_hour.get(h, 0), h))
    return peak[:TOP_HOURS], low[:TOP_HOURS]


async def get_analytics(
    session: AsyncSession, *, settings: SystemSettings, first: date, last: date, now: datetime
) -> AnalyticsOut:
    validate_range(first, last)
    now = to_ist(now)

    counts = {m.month: m for m in await repo.month_counts(session, first, last, now)}
    new_by_month = await repo.new_users_by_month(session, first, last)
    monthly = []
    for month in months_in(first, last):
        c = counts.get(month)
        monthly.append(
            AnalyticsMonthOut(
                month=month,
                bookings=c.bookings if c else 0,
                cancellations=c.cancellations if c else 0,
                no_shows=c.no_shows if c else 0,
                active_users=c.active_users if c else 0,
                new_users=new_by_month.get(month, 0),
            )
        )
    totals = AnalyticsTotalsOut(
        bookings=sum(c.bookings for c in counts.values()),
        played=sum(c.played for c in counts.values()),
        cancellations=sum(c.cancellations for c in counts.values()),
        no_shows=sum(c.no_shows for c in counts.values()),
    )

    timeline = build_timeline(settings, await repo.schedule_audit_details(session))
    hour_counts = await repo.bookings_by_hour(session, first, last)
    open_hours = {
        h
        for hours in timeline.all_hours()
        for h in range(hours.opening.hour, hours.closing.hour + (1 if hours.closing.minute else 0))
    }
    listed = sorted(open_hours | set(hour_counts))
    peak, low = top_hours(hour_counts, listed)
    weekday_counts = await repo.bookings_by_weekday(session, first, last)

    days = days_between(first, last)
    per_venue = await repo.bookings_by_venue(session, first, last)
    booking_ivs: dict[int, list[Interval]] = {}
    for venue_id, start, end in await repo.confirmed_intervals(session, first, last):
        booking_ivs.setdefault(venue_id, []).append((to_ist(start), to_ist(end)))
    block_ivs: dict[int, list[Interval]] = {}
    for venue_id, start, end in await repo.block_intervals(session, first, last):
        block_ivs.setdefault(venue_id, []).append((to_ist(start), to_ist(end)))

    by_court: list[AnalyticsCourtOut] = []
    total_booked = 0.0
    total_available = 0.0
    for venue, sport in await repo.courts(session):
        if not (venue.is_active and sport.is_active) and venue.id not in per_venue:
            continue
        result = court_minutes(
            days=days,
            capacity=venue.capacity,
            timeline=timeline,
            bookings=booking_ivs.get(venue.id, ()),
            blocks=block_ivs.get(venue.id, ()),
        )
        total_booked += result.booked
        total_available += result.available
        by_court.append(
            AnalyticsCourtOut(
                venue_id=venue.id,
                venue_name=venue.name,
                sport_name=sport.name,
                capacity=venue.capacity,
                bookings=per_venue.get(venue.id, 0),
                booked_minutes=round(result.booked),
                available_minutes=round(result.available),
                utilization_pct=result.utilization_pct,
            )
        )

    queue = await users_repo.pending_queue(session)
    return AnalyticsOut(
        from_date=first,
        to_date=last,
        pending_approvals_count=queue.waiting_count,
        totals=totals,
        monthly=monthly,
        by_court=by_court,
        by_hour=[AnalyticsHourOut(hour=h, bookings=hour_counts.get(h, 0)) for h in listed],
        by_weekday=[
            AnalyticsWeekdayOut(weekday=d, bookings=weekday_counts.get(d, 0)) for d in range(7)
        ],
        peak_hours=peak,
        low_usage_hours=low,
        utilization_pct=utilization_pct(total_booked, total_available),
        active_users=await repo.period_active_users(session, first, last),
        new_users=sum(new_by_month.values()),
    )


__all__ = [
    "MAX_RANGE_DAYS",
    "build_timeline",
    "get_analytics",
    "months_in",
    "top_hours",
    "validate_range",
]
