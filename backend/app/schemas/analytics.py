"""Response of ``GET /admin/analytics`` (#73; api-design.md "Home & Numbers").

Aggregates only: counts, minutes and court names, never a student's name, email or id.
``weekday`` 0 is Monday; ``hour`` is the IST start hour; ``month`` is ``YYYY-MM`` (IST booking
date). Mirrors ``Analytics`` in ``frontend/src/lib/api/types.ts``.
"""

from datetime import date

from pydantic import BaseModel, Field


class AnalyticsTotalsOut(BaseModel):
    bookings: int
    played: int
    cancellations: int
    # Of ``bookings``, the staff members' own (ADR-017, open item 36: counted, shown as staff).
    staff_bookings: int
    # Sum of tentative party sizes (1 + companions) across bookings with headcount (#348).
    total_players: int
    reported_bookings: int
    avg_party_size: float | None


class AnalyticsMonthOut(BaseModel):
    month: str = Field(pattern=r"^\d{4}-\d{2}$")
    bookings: int
    cancellations: int
    active_users: int
    new_users: int
    total_players: int


class AnalyticsSportOut(BaseModel):
    sport_id: int
    sport_name: str
    bookings: int
    total_players: int
    avg_party_size: float | None
    booked_minutes: int
    available_minutes: int
    utilization_pct: float


class AnalyticsCourtOut(BaseModel):
    venue_id: int
    venue_name: str
    sport_name: str
    capacity: int
    bookings: int
    total_players: int
    avg_party_size: float | None
    booked_minutes: int
    available_minutes: int
    utilization_pct: float


class AnalyticsHourOut(BaseModel):
    hour: int
    bookings: int
    total_players: int


class AnalyticsWeekdayOut(BaseModel):
    weekday: int
    bookings: int
    total_players: int


class AnalyticsOut(BaseModel):
    """``GET /admin/analytics``."""

    from_date: date
    to_date: date
    pending_approvals_count: int
    totals: AnalyticsTotalsOut
    monthly: list[AnalyticsMonthOut]
    by_sport: list[AnalyticsSportOut]
    by_court: list[AnalyticsCourtOut]
    by_hour: list[AnalyticsHourOut]
    by_weekday: list[AnalyticsWeekdayOut]
    peak_hours: list[int]
    low_usage_hours: list[int]
    utilization_pct: float
    active_users: int
    new_users: int
