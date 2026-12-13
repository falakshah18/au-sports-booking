"""Courts & spots: sports and courts (venues) CRUD for Super admins (#66).

Locks follow booking-engine.md §3 (``users`` -> ``sports`` -> ``venues`` -> ``bookings``): a sport
``PATCH`` and a court creation lock the sport ``FOR UPDATE`` (waiting for bookings in flight, which
hold it ``FOR SHARE``); a court ``PATCH`` locks its sport ``FOR SHARE`` and then the court ``FOR
UPDATE``, so it never waits for a booking on another court of the sport. Name checks take an
advisory lock first (sports) or right after the sport lock (courts of that sport).

Closing a sport or court cancels every future ``CONFIRMED`` booking on it in the same transaction,
audits the ids and queues one email per student. Capacity changes never cancel anything. There is
no delete: closing is how a court is retired.
"""

from collections import defaultdict
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import datetime, timedelta
from typing import Final

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.db.errors import map_integrity_error
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.models.sport import Sport, Venue
from app.models.user import User
from app.repositories import bookings as bookings_repo
from app.repositories import sports as sports_repo
from app.repositories.system_settings import get_system_settings
from app.schemas.programs import program_name_key
from app.schemas.setup import (
    AdminSport,
    AdminVenue,
    AffectedBooking,
    ClosurePreview,
    SportUpdateResult,
    VenueUpdateResult,
)
from app.services.admin_settings import bookings_keep_times_warning
from app.services.audit import changed_fields, record_audit
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

__all__ = [
    "create_sport",
    "create_venue",
    "list_admin_sports",
    "update_sport",
    "update_venue",
]

SPORT_NOT_FOUND_MESSAGE: Final = "We couldn't find that sport."
VENUE_NOT_FOUND_MESSAGE: Final = "We couldn't find that court."
SPORT_INACTIVE_MESSAGE: Final = (
    "This sport is closed. Open the sport first, then add or reopen its courts."
)
PREVIEW_BODY_MESSAGE: Final = 'A preview needs the body {"is_active": false}.'


@contextmanager
def _integrity_as_api_error() -> Iterator[None]:
    """Turn a unique-name clash the advisory lock did not cover into a ``409``."""
    try:
        yield
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc


def _venue_out(venue: Venue, upcoming: int) -> AdminVenue:
    return AdminVenue(
        id=venue.id,
        sport_id=venue.sport_id,
        name=venue.name,
        capacity=venue.capacity,
        is_active=venue.is_active,
        upcoming_bookings_count=upcoming,
    )


def _sport_out(sport: Sport, venues: Sequence[Venue], counts: dict[int, int]) -> AdminSport:
    return AdminSport(
        id=sport.id,
        name=sport.name,
        is_active=sport.is_active,
        daily_quota_override=sport.daily_quota_override,
        slot_duration_override=sport.slot_duration_override,
        venues=[_venue_out(v, counts.get(v.id, 0)) for v in venues],
    )


async def _sport_view(session: AsyncSession, sport: Sport, now: datetime) -> AdminSport:
    venues = await sports_repo.list_all_venues(session, sport.id)
    counts = await sports_repo.upcoming_booking_counts(session, now, [v.id for v in venues])
    return _sport_out(sport, venues, counts)


async def list_admin_sports(session: AsyncSession, now: datetime) -> list[AdminSport]:
    """Every sport (open or closed) by name with all its courts and their upcoming bookings."""
    sports = await sports_repo.list_all_sports(session)
    by_sport: dict[int, list[Venue]] = defaultdict(list)
    for venue in await sports_repo.list_all_venues(session):
        by_sport[venue.sport_id].append(venue)
    counts = await sports_repo.upcoming_booking_counts(session, now)
    return [_sport_out(s, by_sport.get(s.id, []), counts) for s in sports]


# --- name checks ---------------------------------------------------------------------------------


async def _assert_sport_name_free(
    session: AsyncSession, name: str, *, exclude_id: int | None = None
) -> None:
    key = program_name_key(name)
    for sport in await sports_repo.list_all_sports(session):
        if sport.id != exclude_id and program_name_key(sport.name) == key:
            raise ApiError(
                409,
                ErrorCode.DUPLICATE_RESOURCE,
                f'There is already a sport called "{sport.name}". Pick a different name.',
            )


async def _assert_venue_name_free(
    session: AsyncSession, sport_id: int, name: str, *, exclude_id: int | None = None
) -> None:
    key = program_name_key(name)
    for venue in await sports_repo.list_all_venues(session, sport_id):
        if venue.id != exclude_id and program_name_key(venue.name) == key:
            raise ApiError(
                409,
                ErrorCode.DUPLICATE_RESOURCE,
                f'There is already a court called "{venue.name}" in this sport. '
                "Pick a different name.",
            )


# --- closing -------------------------------------------------------------------------------------


def _student_name(user: User) -> str:
    return user.full_name or user.email


async def _closure_preview(
    session: AsyncSession, venue_ids: Sequence[int], now: datetime
) -> ClosurePreview:
    bookings = await bookings_repo.list_confirmed_for_venues_ending_after(
        session, venue_ids, now, lock=False
    )
    ordered = sorted(bookings, key=lambda b: (b.start_time, b.venue.name, str(b.id)))
    return ClosurePreview(
        affected_bookings_count=len(ordered),
        affected_students_count=len({b.user_id for b in ordered}),
        bookings=[
            AffectedBooking(
                booking_id=str(b.id),
                student_name=_student_name(b.user),
                sport_name=b.sport.name,
                venue_name=b.venue.name,
                spot_no=b.spot_no,
                start_time=to_ist(b.start_time),
                end_time=to_ist(b.end_time),
            )
            for b in ordered
        ],
    )


async def _cancel_for_closure(
    session: AsyncSession, venue_ids: Sequence[int], now: datetime, reason: str
) -> list[Booking]:
    """Cancel every future ``CONFIRMED`` booking on the (already locked) courts, email students.

    All spots, in-progress games included, as ``CANCELLED_BY_ADMIN`` with ``reason`` (which
    restores each student's quota, Rule 2); one ``BOOKING_CANCELLED_BY_ADMIN`` email per student
    carries the same reason. Nothing is committed.
    """
    bookings = await bookings_repo.list_confirmed_for_venues_ending_after(
        session, venue_ids, now, lock=True
    )
    for booking in bookings:
        booking.status = BookingStatus.CANCELLED_BY_ADMIN
        booking.cancellation_reason = reason
    await session.flush()
    by_student: dict[object, list[Booking]] = defaultdict(list)
    for booking in bookings:
        by_student[booking.user_id].append(booking)
    for student_bookings in by_student.values():
        await enqueue_booking_cancelled(
            session,
            student_bookings[0].user,
            student_bookings,
            reason,
            CancellationCause.COURT_CLOSED,
        )
    return bookings


# --- sports --------------------------------------------------------------------------------------


async def create_sport(
    session: AsyncSession,
    *,
    actor: User,
    name: str,
    daily_quota_override: int | None,
    slot_duration_override: int | None,
    is_active: bool,
) -> AdminSport:
    """Add a sport; ``409 DUPLICATE_RESOURCE`` when another has the same name in any case."""
    await sports_repo.lock_sport_names(session)
    await _assert_sport_name_free(session, name)
    with _integrity_as_api_error():
        sport = await sports_repo.add_sport(
            session,
            name=name,
            daily_quota_override=daily_quota_override,
            slot_duration_override=slot_duration_override,
            is_active=is_active,
        )
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.SPORT_CREATED,
        target_type=AuditTarget.SPORT,
        target_id=sport.id,
        after={
            "name": sport.name,
            "daily_quota_override": sport.daily_quota_override,
            "slot_duration_override": sport.slot_duration_override,
            "is_active": sport.is_active,
        },
    )
    with _integrity_as_api_error():
        await session.commit()
    return _sport_out(sport, [], {})


async def update_sport(
    session: AsyncSession,
    *,
    actor: User,
    sport_id: int,
    changes: dict[str, object],
    preview: bool,
    now: datetime,
) -> SportUpdateResult | ClosurePreview:
    """Rename a sport, set its overrides, open or close it. ``changes`` holds only sent keys.

    With ``preview`` (body ``{"is_active": false}``) nothing is written and the answer says what
    closing would cancel. Closing locks the sport ``FOR UPDATE`` and then all its courts, cancels
    their future bookings and emails the students in the same transaction. A body that changes
    nothing is a ``200`` with no audit row.
    """
    if preview:
        if changes != {"is_active": False}:
            raise ApiError(422, ErrorCode.VALIDATION_ERROR, PREVIEW_BODY_MESSAGE)
        if await sports_repo.get_sport(session, sport_id) is None:
            raise ApiError(404, ErrorCode.NOT_FOUND, SPORT_NOT_FOUND_MESSAGE)
        venues = await sports_repo.list_all_venues(session, sport_id)
        return await _closure_preview(session, [v.id for v in venues], now)

    if "name" in changes:
        await sports_repo.lock_sport_names(session)
    sport = await sports_repo.lock_sport_for_update(session, sport_id)
    if sport is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, SPORT_NOT_FOUND_MESSAGE)

    current = {
        "name": sport.name,
        "daily_quota_override": sport.daily_quota_override,
        "slot_duration_override": sport.slot_duration_override,
        "is_active": sport.is_active,
    }
    before, after = changed_fields(current, {**current, **changes})
    if not after:
        return SportUpdateResult(sport=await _sport_view(session, sport, now), warnings=[])

    if "name" in after:
        await _assert_sport_name_free(session, str(after["name"]), exclude_id=sport.id)
    closing = sport.is_active and after.get("is_active") is False
    cancelled: list[Booking] = []
    if closing:
        venues = await sports_repo.lock_venues_of_sport(session, sport.id)
        reason = f"The sports office has closed {sport.name} for bookings."
        cancelled = await _cancel_for_closure(session, [v.id for v in venues], now, reason)
    for key, value in after.items():
        setattr(sport, key, value)
    with _integrity_as_api_error():
        await session.flush()
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.SPORT_UPDATED,
        target_type=AuditTarget.SPORT,
        target_id=sport.id,
        before=before,
        after=after,
        extra={"cancelled_booking_ids": [str(b.id) for b in cancelled]} if closing else None,
    )

    warnings: list[str] = []
    if "slot_duration_override" in after:
        counts = await bookings_repo.count_confirmed_not_ended_by_date(
            session, now, sport_id=sport.id
        )
        if (warning := bookings_keep_times_warning(counts, to_ist(now).date())) is not None:
            warnings.append(warning)
    result = SportUpdateResult(sport=await _sport_view(session, sport, now), warnings=warnings)
    with _integrity_as_api_error():
        await session.commit()
    return result


# --- courts --------------------------------------------------------------------------------------


async def create_venue(
    session: AsyncSession,
    *,
    actor: User,
    sport_id: int,
    name: str,
    capacity: int,
    is_active: bool,
) -> AdminVenue:
    """Add a court under a sport (locked ``FOR UPDATE``).

    ``404 NOT_FOUND`` for an unknown sport, ``409 SPORT_INACTIVE`` under a closed one,
    ``409 DUPLICATE_RESOURCE`` for a name another court of the sport has (in any case).
    """
    sport = await sports_repo.lock_sport_for_update(session, sport_id)
    if sport is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, SPORT_NOT_FOUND_MESSAGE)
    if not sport.is_active:
        raise ApiError(409, ErrorCode.SPORT_INACTIVE, SPORT_INACTIVE_MESSAGE)
    await sports_repo.lock_venue_names(session, sport.id)
    await _assert_venue_name_free(session, sport.id, name)
    with _integrity_as_api_error():
        venue = await sports_repo.add_venue(
            session, sport_id=sport.id, name=name, capacity=capacity, is_active=is_active
        )
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.VENUE_CREATED,
        target_type=AuditTarget.VENUE,
        target_id=venue.id,
        after={
            "sport_id": sport.id,
            "name": venue.name,
            "capacity": venue.capacity,
            "is_active": venue.is_active,
        },
    )
    with _integrity_as_api_error():
        await session.commit()
    return _venue_out(venue, 0)


def _capacity_warning(slots: int) -> str | None:
    if slots == 0:
        return None
    if slots == 1:
        return (
            "1 upcoming game already has more players than the new limit. "
            "It keeps its spots and shows Full."
        )
    return (
        f"{slots} upcoming games already have more players than the new limit. "
        "They keep their spots and show Full."
    )


async def update_venue(
    session: AsyncSession,
    *,
    actor: User,
    venue_id: int,
    changes: dict[str, object],
    preview: bool,
    now: datetime,
) -> VenueUpdateResult | ClosurePreview:
    """Rename a court, change its capacity, open or close it. ``changes`` holds only sent keys.

    Locks the sport ``FOR SHARE`` and then the court ``FOR UPDATE``. A new capacity applies to new
    bookings only (a warning counts the games already over it). Closing cancels the court's future
    bookings and emails the students in the same transaction; reopening under a closed sport is
    ``409 SPORT_INACTIVE``. With ``preview`` (body ``{"is_active": false}``) nothing is written.
    """
    first = await sports_repo.get_venue(session, venue_id)
    if first is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, VENUE_NOT_FOUND_MESSAGE)
    if preview:
        if changes != {"is_active": False}:
            raise ApiError(422, ErrorCode.VALIDATION_ERROR, PREVIEW_BODY_MESSAGE)
        return await _closure_preview(session, [venue_id], now)

    sport = await sports_repo.lock_sport_shared(session, first.sport_id)
    if sport is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, VENUE_NOT_FOUND_MESSAGE)
    if "name" in changes:
        await sports_repo.lock_venue_names(session, sport.id)
    venue = await sports_repo.lock_venue(session, venue_id)
    if venue is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, VENUE_NOT_FOUND_MESSAGE)

    current = {"name": venue.name, "capacity": venue.capacity, "is_active": venue.is_active}
    before, after = changed_fields(current, {**current, **changes})
    if not after:
        counts = await sports_repo.upcoming_booking_counts(session, now, [venue.id])
        return VenueUpdateResult(venue=_venue_out(venue, counts.get(venue.id, 0)), warnings=[])

    if after.get("is_active") is True and not sport.is_active:
        raise ApiError(409, ErrorCode.SPORT_INACTIVE, SPORT_INACTIVE_MESSAGE)
    if "name" in after:
        await _assert_venue_name_free(session, sport.id, str(after["name"]), exclude_id=venue.id)

    closing = after.get("is_active") is False
    cancelled: list[Booking] = []
    if closing:
        reason = f"The sports office has closed {venue.name} for bookings."
        cancelled = await _cancel_for_closure(session, [venue.id], now, reason)
    old_capacity = venue.capacity
    for key, value in after.items():
        setattr(venue, key, value)
    with _integrity_as_api_error():
        await session.flush()
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.VENUE_UPDATED,
        target_type=AuditTarget.VENUE,
        target_id=venue.id,
        before=before,
        after=after,
        extra={"cancelled_booking_ids": [str(b.id) for b in cancelled]} if closing else None,
    )

    warnings: list[str] = []
    if venue.capacity < old_capacity:
        window_end = to_ist(now).date() + timedelta(
            days=(await get_system_settings(session)).advance_booking_days
        )
        slots = await sports_repo.count_slots_over_capacity(
            session, venue.id, venue.capacity, now, window_end
        )
        if (warning := _capacity_warning(slots)) is not None:
            warnings.append(warning)
    counts = await sports_repo.upcoming_booking_counts(session, now, [venue.id])
    result = VenueUpdateResult(venue=_venue_out(venue, counts.get(venue.id, 0)), warnings=warnings)
    with _integrity_as_api_error():
        await session.commit()
    return result
