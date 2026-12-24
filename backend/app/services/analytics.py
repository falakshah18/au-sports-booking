"""``GET /admin/analytics``: usage numbers for History & export (#73).

Counts and utilisation are SQL aggregates (``app.repositories.analytics``; the utilisation's
interval arithmetic uses ``generate_series`` and window functions, and
``app.services.analytics_utilization.court_minutes`` is the pure-Python reference it must equal).
Read-only. Aggregates only.

Choices the docs leave open:
* The schedule timeline comes from ``SETTINGS_UPDATED`` audit rows with ``effective_at``: before
  the first one the hours it replaced (``details.before``), then each ``details.after``. With no
  such row the current settings apply to the whole range. On the day of a change the old hours
  hold until ``effective_at`` and the new ones after.
* Courts that are inactive now (court or sport) are listed and counted only if they had
  ``CONFIRMED`` bookings in the range (there is no deactivation history).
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
    AnalyticsSportOut,
    AnalyticsTotalsOut,
    AnalyticsWeekdayOut,
)
from app.services.analytics_utilization import (
    SECONDS_PER_MINUTE,
    CourtMinutes,
    Hours,
    ScheduleChange,
    ScheduleTimeline,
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


def _avg_party_size(total_players: int, reported_bookings: int) -> float | None:
    if reported_bookings <= 0:
        return None
    return round(total_players / reported_bookings, 1)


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
                active_users=c.active_users if c else 0,
                new_users=new_by_month.get(month, 0),
                total_players=c.total_players if c else 0,
            )
        )
    total_players = sum(c.total_players for c in counts.values())
    reported_bookings = sum(c.reported_bookings for c in counts.values())
    totals = AnalyticsTotalsOut(
        bookings=sum(c.bookings for c in counts.values()),
        played=sum(c.played for c in counts.values()),
        cancellations=sum(c.cancellations for c in counts.values()),
        staff_bookings=sum(c.staff_bookings for c in counts.values()),
        total_players=total_players,
        reported_bookings=reported_bookings,
        avg_party_size=_avg_party_size(total_players, reported_bookings),
    )

    timeline = build_timeline(settings, await repo.schedule_audit_details(session))
    hour_usage = await repo.bookings_by_hour(session, first, last)
    hour_counts = {h: u.bookings for h, u in hour_usage.items()}
    open_hours = {
        h
        for hours in timeline.all_hours()
        for h in range(hours.opening.hour, hours.closing.hour + (1 if hours.closing.minute else 0))
    }
    listed = sorted(open_hours | set(hour_counts))
    peak, low = top_hours(hour_counts, listed)
    weekday_usage = await repo.bookings_by_weekday(session, first, last)

    per_venue = await repo.bookings_by_venue(session, first, last)
    seconds = await repo.court_utilization(
        session,
        first,
        last,
        [
            (since, until, hours.opening, hours.closing)
            for since, until, hours in timeline.periods()
        ],
    )

    by_court: list[AnalyticsCourtOut] = []
    # Keep sport insertion order from repo.courts (already ordered by Sport.name).
    sport_acc: dict[int, dict[str, Any]] = {}
    total_booked = 0.0
    total_available = 0.0
    empty_usage = repo.UsageCounts(0, 0, 0)
    for venue, sport in await repo.courts(session):
        if not (venue.is_active and sport.is_active) and venue.id not in per_venue:
            continue
        court = seconds.get(venue.id, repo.CourtSeconds(0.0, 0.0))
        result = CourtMinutes(
            booked=court.booked / SECONDS_PER_MINUTE,
            available=court.available / SECONDS_PER_MINUTE,
        )
        usage = per_venue.get(venue.id, empty_usage)
        total_booked += result.booked
        total_available += result.available
        by_court.append(
            AnalyticsCourtOut(
                venue_id=venue.id,
                venue_name=venue.name,
                sport_name=sport.name,
                capacity=venue.capacity,
                bookings=usage.bookings,
                total_players=usage.total_players,
                avg_party_size=_avg_party_size(usage.total_players, usage.reported_bookings),
                booked_minutes=round(result.booked),
                available_minutes=round(result.available),
                utilization_pct=result.utilization_pct,
            )
        )
        acc = sport_acc.setdefault(
            sport.id,
            {
                "sport_id": sport.id,
                "sport_name": sport.name,
                "bookings": 0,
                "total_players": 0,
                "reported_bookings": 0,
                "booked_minutes": 0.0,
                "available_minutes": 0.0,
            },
        )
        acc["bookings"] += usage.bookings
        acc["total_players"] += usage.total_players
        acc["reported_bookings"] += usage.reported_bookings
        acc["booked_minutes"] += result.booked
        acc["available_minutes"] += result.available

    by_sport = [
        AnalyticsSportOut(
            sport_id=acc["sport_id"],
            sport_name=acc["sport_name"],
            bookings=acc["bookings"],
            total_players=acc["total_players"],
            avg_party_size=_avg_party_size(acc["total_players"], acc["reported_bookings"]),
            booked_minutes=round(acc["booked_minutes"]),
            available_minutes=round(acc["available_minutes"]),
            utilization_pct=utilization_pct(acc["booked_minutes"], acc["available_minutes"]),
        )
        for acc in sport_acc.values()
    ]

    queue = await users_repo.pending_queue(session)
    return AnalyticsOut(
        from_date=first,
        to_date=last,
        pending_approvals_count=queue.waiting_count,
        totals=totals,
        monthly=monthly,
        by_sport=by_sport,
        by_court=by_court,
        by_hour=[
            AnalyticsHourOut(
                hour=h,
                bookings=hour_usage[h].bookings if h in hour_usage else 0,
                total_players=hour_usage[h].total_players if h in hour_usage else 0,
            )
            for h in listed
        ],
        by_weekday=[
            AnalyticsWeekdayOut(
                weekday=d,
                bookings=weekday_usage[d].bookings if d in weekday_usage else 0,
                total_players=weekday_usage[d].total_players if d in weekday_usage else 0,
            )
            for d in range(7)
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
