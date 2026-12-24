"""``GET /me/bookings`` and ``GET /me/quota/today`` (api-design.md; booking-engine.md §2 step 7).

Read-only, always scoped to the signed-in user. Quota numbers come from ``app.services.quota``,
the same functions as ``GET /slots`` and ``POST /bookings``; the cancel window of every booking
comes from ``app.services.cancellation.self_cancel_window``, the function the cancel endpoint
uses, so My bookings never offers a Cancel the server refuses. Staff see their own bookings and
quota the same way: they book courts for themselves with the same per-person quota (ADR-017).
"""

from datetime import date, datetime

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.enums import QuotaScope
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.repositories import sports as sports_repo
from app.repositories.bookings import DayBooking, MyBookingRow
from app.schemas.booking import BookingOut
from app.schemas.my_bookings import MyBookingsOut, QuotaOut, SportQuotaOut, VenueQuotaOut
from app.services.cancellation import self_cancel_window
from app.services.quota import effective_daily_quota, load_day_usage

WINDOW_MESSAGE = "You can only check your bookings from today up to {days} day(s) ahead."


def _out(row: MyBookingRow, settings: SystemSettings, now: datetime) -> BookingOut:
    b = row.booking
    cancel_until, undo_until, can_cancel = self_cancel_window(b, settings, now)
    return BookingOut(
        id=b.id,
        user_id=b.user_id,
        venue_id=b.venue_id,
        venue_name=row.venue_name,
        sport_id=b.sport_id,
        sport_name=row.sport_name,
        booking_date=b.booking_date,
        start_time=to_ist(b.start_time),
        end_time=to_ist(b.end_time),
        status=b.status,
        spot_no=b.spot_no,
        player_count=b.player_count,
        cancellation_reason=b.cancellation_reason,
        cancelled_at=to_ist(b.cancelled_at) if b.cancelled_at else None,
        created_at=to_ist(b.created_at),
        capacity=row.capacity,
        booked_count=row.booked_count,
        cancel_until=to_ist(cancel_until) if cancel_until else None,
        undo_until=to_ist(undo_until) if undo_until else None,
        can_cancel=can_cancel,
    )


async def get_my_bookings(
    session: AsyncSession, settings: SystemSettings, user: User, now: datetime, past_limit: int
) -> MyBookingsOut:
    """The caller's own ``upcoming`` and ``past`` bookings and the server clock.

    Staff get theirs too: they book courts for themselves (ADR-017, 19 Dec 2026).
    """
    now = to_ist(now)
    upcoming, past = await bookings_repo.list_my_bookings(
        session, user.id, now, past_limit=past_limit
    )
    return MyBookingsOut(
        upcoming=[_out(r, settings, now) for r in upcoming],
        past=[_out(r, settings, now) for r in past],
        server_time=now,
    )


async def get_quota_today(
    session: AsyncSession, settings: SystemSettings, user: User, day: date | None, now: datetime
) -> QuotaOut:
    """Used / limit / remaining for ``day`` (default today IST); ``400 INVALID_WINDOW`` outside
    ``[today, today + advance_booking_days]``.

    ``sports`` has one row per active sport in both scopes: its ``limit`` is the sport's daily
    quota (per student in ``per_sport``, per court in ``per_court``), and the frontend reads it
    there in both. ``venues`` has one row per active court of an active sport, only in
    ``per_court``, where those rows decide what is left.
    """
    now = to_ist(now)
    day = day or now.date()
    if not 0 <= (day - now.date()).days <= settings.advance_booking_days:
        raise ApiError(
            400, ErrorCode.INVALID_WINDOW, WINDOW_MESSAGE.format(days=settings.advance_booking_days)
        )
    usage: list[DayBooking] = list(await load_day_usage(session, user, day))
    sports_out: list[SportQuotaOut] = []
    venues_out: list[VenueQuotaOut] = []
    per_court = settings.quota_scope == QuotaScope.PER_COURT
    for sport, venues in await sports_repo.list_active_sports_with_venues(session):
        limit = effective_daily_quota(settings, sport)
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
        if per_court:
            for v in venues:
                on_court = sum(1 for b in usage if b.venue_id == v.id)
                venues_out.append(
                    VenueQuotaOut(
                        venue_id=v.id,
                        name=v.name,
                        used=on_court,
                        limit=limit,
                        remaining=max(limit - on_court, 0),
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
