"""``GET /me/bookings`` and ``GET /me/quota/today`` (api-design.md; booking-engine.md §2 step 7).

Read-only, always scoped to the signed-in user. Quota numbers come from ``app.services.quota``,
the same functions as ``GET /slots`` and ``POST /bookings``.
"""

from datetime import date, datetime, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.enums import BookingStatus, QuotaScope
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.repositories import sports as sports_repo
from app.repositories.bookings import MyBookingRow
from app.schemas.my_bookings import (
    MyBookingOut,
    MyBookingsOut,
    QuotaOut,
    SportQuotaOut,
    VenueQuotaOut,
)
from app.services.quota import effective_daily_quota, load_day_usage

UNDO_GRACE = timedelta(minutes=3)  # a fixed rule, not a setting (system_settings.py)
WINDOW_MESSAGE = "You can only check your bookings from today up to {days} day(s) ahead."


def _out(row: MyBookingRow, settings: SystemSettings, now: datetime) -> MyBookingOut:
    b = row.booking
    start, end = to_ist(b.start_time), to_ist(b.end_time)
    live = b.status == BookingStatus.CONFIRMED and end > now and settings.enable_self_cancellation
    cancel_until = start - timedelta(minutes=settings.self_cancel_cutoff_mins) if live else None
    grace_end = min(to_ist(b.created_at) + UNDO_GRACE, end)
    undo_until = grace_end if live and now < grace_end else None
    # Same rule as the cancel endpoint: free before the cutoff, or inside the grace window.
    can_cancel = (cancel_until is not None and now < start and now <= cancel_until) or (
        undo_until is not None
    )
    return MyBookingOut(
        id=b.id,
        user_id=b.user_id,
        venue_id=b.venue_id,
        venue_name=row.venue_name,
        sport_id=b.sport_id,
        sport_name=row.sport_name,
        booking_date=b.booking_date,
        start_time=start,
        end_time=end,
        status=b.status,
        spot_no=b.spot_no,
        cancellation_reason=b.cancellation_reason,
        created_at=to_ist(b.created_at),
        capacity=row.capacity,
        booked_count=row.booked_count,
        cancel_until=cancel_until,
        undo_until=undo_until,
        can_cancel=can_cancel,
    )


async def get_my_bookings(
    session: AsyncSession, settings: SystemSettings, user: User, now: datetime, past_limit: int
) -> MyBookingsOut:
    """The caller's ``upcoming`` and ``past`` bookings (staff have none, so both are empty)."""
    now = to_ist(now)
    upcoming, past = await bookings_repo.list_my_bookings(
        session, user.id, now, past_limit=past_limit
    )
    return MyBookingsOut(
        upcoming=[_out(r, settings, now) for r in upcoming],
        past=[_out(r, settings, now) for r in past],
    )


async def get_quota_today(
    session: AsyncSession, settings: SystemSettings, user: User, day: date | None, now: datetime
) -> QuotaOut:
    """Used / limit / remaining for ``day`` (default today IST); ``400 INVALID_WINDOW`` outside
    ``[today, today + advance_booking_days]``."""
    now = to_ist(now)
    day = day or now.date()
    if not 0 <= (day - now.date()).days <= settings.advance_booking_days:
        raise ApiError(
            400, ErrorCode.INVALID_WINDOW, WINDOW_MESSAGE.format(days=settings.advance_booking_days)
        )
    usage = await load_day_usage(session, user, day)
    sports_out: list[SportQuotaOut] = []
    venues_out: list[VenueQuotaOut] = []
    for sport, venues in await sports_repo.list_active_sports_with_venues(session):
        limit = effective_daily_quota(settings, sport)
        if settings.quota_scope == QuotaScope.PER_SPORT:
            used = sum(1 for b in usage if b.sport_id == sport.id)
            sports_out.append(
                SportQuotaOut(
                    sport_id=sport.id,
                    sport_name=sport.name,
                    used=used,
                    limit=limit,
                    remaining=max(limit - used, 0),
                )
            )
        else:
            for v in venues:
                used = sum(1 for b in usage if b.venue_id == v.id)
                venues_out.append(
                    VenueQuotaOut(
                        venue_id=v.id,
                        name=v.name,
                        used=used,
                        limit=limit,
                        remaining=max(limit - used, 0),
                    )
                )
    return QuotaOut(
        date=day,
        quota_scope=settings.quota_scope,
        sports=sports_out,
        venues=venues_out,
        max_courts_per_day=settings.max_courts_per_day,
        courts_used=len({b.venue_id for b in usage}),
    )
