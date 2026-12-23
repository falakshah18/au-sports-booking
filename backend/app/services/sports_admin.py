"""Sports & courts: the Super admin adds sports and sets how many whole courts each has.

ADR-014 (decision of 18 Dec 2026): a sport has a name and a number of courts, every court is a
whole court (capacity 1) named "Court 1" to "Court N", and only a Super admin changes any of it
(``MANAGE_SETUP``). ``POST`` makes a sport and its courts in one transaction; ``PATCH`` renames
it, sets the number of courts (``app.services.court_plan`` says which courts that reopens,
creates or retires) and closes or reopens it, again in one transaction, one audit row.

Retiring courts and closing a sport cancel the future ``CONFIRMED`` bookings on them in the same
transaction, as ``CANCELLED_BY_ADMIN`` with a reason, one email per student (cause
``COURT_CLOSED`` naming the courts, or ``SPORT_CLOSED`` naming the sport). Courts are never
deleted (``is_active = false`` instead), so history keeps its court. ``?preview=true`` counts what
the same body would cancel and saves nothing.

Locks follow booking-engine.md section 3 (``users`` -> ``sports`` -> ``venues`` -> ``bookings``):
a change takes the sport ``FOR UPDATE`` (waiting for bookings in flight, which hold it ``FOR
SHARE``), then every court of the sport ``FOR UPDATE`` in ascending ``id`` order, then the
bookings it cancels. Renaming and creating first take the sport-name advisory lock, so two Super
admins submitting at once cannot both claim a name. A change is absolute ("4 courts", not "add
one"), so a double submit finds nothing left to do: ``200``, no audit row, no second email.
"""

from collections import defaultdict
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from datetime import datetime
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
from app.schemas.sports_admin import (
    PREVIEW_BOOKINGS_LIMIT,
    AdminSport,
    AffectedBooking,
    AffectedCourt,
    SportChangePreview,
    SportChangeResult,
    sport_name_key,
)
from app.services.audit import changed_fields, record_audit
from app.services.court_plan import (
    CourtPlan,
    CourtRef,
    court_names_phrase,
    court_number,
    plan_court_count,
)
from app.services.notifications import CancellationCause, enqueue_booking_cancelled

__all__ = ["create_sport", "list_admin_sports", "update_sport"]

SPORT_NOT_FOUND_MESSAGE: Final = "We couldn't find that sport."


@contextmanager
def _integrity_as_api_error() -> Iterator[None]:
    """Turn a unique-name clash the advisory lock did not cover into a ``409``."""
    try:
        yield
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc


def _out(sport: Sport, court_count: int, upcoming: int) -> AdminSport:
    return AdminSport(
        id=sport.id,
        name=sport.name,
        is_active=sport.is_active,
        court_count=court_count,
        upcoming_bookings_count=upcoming,
    )


async def list_admin_sports(session: AsyncSession, now: datetime) -> list[AdminSport]:
    """Every sport, open or closed, by name: its open courts and its upcoming bookings."""
    rows = await sports_repo.list_sports_with_counts(session, now)
    return [_out(row.sport, row.court_count, row.upcoming_bookings_count) for row in rows]


async def _sport_view(session: AsyncSession, sport: Sport, now: datetime) -> AdminSport:
    courts = await sports_repo.count_open_courts(session, sport.id)
    upcoming = await sports_repo.count_upcoming_bookings(session, sport.id, now)
    return _out(sport, courts, upcoming)


async def _assert_name_free(
    session: AsyncSession, name: str, *, exclude_id: int | None = None
) -> None:
    """``409 DUPLICATE_RESOURCE`` when another sport (open or closed) has this name in any case."""
    key = sport_name_key(name)
    for sport in await sports_repo.list_all_sports(session):
        if sport.id != exclude_id and sport_name_key(sport.name) == key:
            raise ApiError(
                409,
                ErrorCode.DUPLICATE_RESOURCE,
                f'There is already a sport called "{sport.name}". Pick a different name.',
            )


async def create_sport(
    session: AsyncSession, *, actor: User, name: str, court_count: int
) -> AdminSport:
    """Add an open sport with ``court_count`` whole courts, all in one transaction.

    ``409 DUPLICATE_RESOURCE`` when another sport has the name in any case. The name lock makes
    two simultaneous submits one ``201`` and one ``409``.
    """
    await sports_repo.lock_sport_names(session)
    await _assert_name_free(session, name)
    plan = plan_court_count([], court_count)
    with _integrity_as_api_error():
        sport = await sports_repo.add_sport(
            session,
            name=name,
            daily_quota_override=None,
            slot_duration_override=None,
            is_active=True,
        )
        await sports_repo.add_venues(session, sport_id=sport.id, names=plan.create)
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.SPORT_CREATED,
        target_type=AuditTarget.SPORT,
        target_id=sport.id,
        after={"name": sport.name, "court_count": court_count, "is_active": True},
    )
    with _integrity_as_api_error():
        await session.commit()
    return _out(sport, court_count, 0)


# --- what a change does --------------------------------------------------------------------------


def _wants(
    sport: Sport, venues: Sequence[Venue], changes: dict[str, object]
) -> tuple[CourtPlan, bool, list[Venue]]:
    """``(plan, closing, courts whose bookings are cancelled)`` for ``changes`` on ``sport``.

    Closing cancels the bookings on every court of the sport (by number); otherwise only those
    on the courts the plan retires (highest number first). Nothing is read or written here.
    """
    target = changes.get("court_count")
    refs = [CourtRef(v.id, v.name, v.is_active) for v in venues]
    plan = plan_court_count(refs, target) if isinstance(target, int) else CourtPlan()
    closing = sport.is_active and changes.get("is_active") is False
    by_id = {v.id: v for v in venues}
    if closing:
        cancel = sorted(venues, key=lambda v: (court_number(v.name), v.id))
    else:
        cancel = [by_id[i] for i in plan.retire]
    return plan, closing, cancel


async def _preview(
    session: AsyncSession,
    sport: Sport,
    venues: Sequence[Venue],
    changes: dict[str, object],
    now: datetime,
) -> SportChangePreview:
    _plan, _closing, cancel = _wants(sport, venues, changes)
    ids = [v.id for v in cancel]
    impact = await sports_repo.closure_impact(session, ids, now)
    # The courts the change takes away: the ones open now (and a retired court that somehow
    # still has a booking, so the list adds up to the total). A retired court has nothing to lose.
    listed = [v for v in cancel if v.is_active or impact.per_venue.get(v.id, 0)]
    sample = await sports_repo.sample_closure_bookings(
        session, ids, now, limit=PREVIEW_BOOKINGS_LIMIT
    )
    return SportChangePreview(
        affected_bookings_count=impact.bookings,
        affected_students_count=impact.students,
        courts=[
            AffectedCourt(name=v.name, bookings_count=impact.per_venue.get(v.id, 0)) for v in listed
        ],
        bookings=[
            AffectedBooking(
                booking_id=str(row.booking_id),
                student_name=row.student_name,
                booked_by_staff=row.booked_by_staff,
                venue_name=row.venue_name,
                start_time=to_ist(row.start_time),
                end_time=to_ist(row.end_time),
            )
            for row in sample
        ],
    )


async def _cancel_bookings(
    session: AsyncSession,
    sport: Sport,
    venues: Sequence[Venue],
    now: datetime,
    *,
    cause: CancellationCause,
) -> list[Booking]:
    """Cancel every future ``CONFIRMED`` booking on the (already locked) courts; email students.

    All of them, games in progress included, as ``CANCELLED_BY_ADMIN`` (which gives each student
    the daily limit back, Rule 2). The reason is stored on the booking and sent in the one email
    per student: "closed Badminton" for a sport, "closed Court 3 and Court 4" naming the courts
    that student lost. Nothing is committed.
    """
    bookings = await bookings_repo.list_confirmed_for_venues_ending_after(
        session, [v.id for v in venues], now, lock=True
    )
    by_student: dict[object, list[Booking]] = defaultdict(list)
    for booking in bookings:
        by_student[booking.user_id].append(booking)
    reasons: dict[object, str] = {}
    for user_id, student_bookings in by_student.items():
        closed = (
            sport.name
            if cause is CancellationCause.SPORT_CLOSED
            else court_names_phrase(b.venue.name for b in student_bookings)
        )
        reasons[user_id] = f"The sports office has closed {closed} for bookings."
        for booking in student_bookings:
            booking.status = BookingStatus.CANCELLED_BY_ADMIN
            booking.cancellation_reason = reasons[user_id]
            booking.cancelled_at = now
    await session.flush()
    for user_id, student_bookings in by_student.items():
        await enqueue_booking_cancelled(
            session, student_bookings[0].user, student_bookings, reasons[user_id], cause
        )
    return bookings


# --- changing a sport ----------------------------------------------------------------------------


async def update_sport(
    session: AsyncSession,
    *,
    actor: User,
    sport_id: int,
    changes: dict[str, object],
    preview: bool,
    now: datetime,
) -> SportChangeResult | SportChangePreview:
    """Rename a sport, set its number of courts, close or reopen it. ``changes`` has the sent keys.

    With ``preview`` nothing is written and the answer says what the same body would cancel.
    Otherwise the sport and its courts are locked, the plan is applied (reopen, create, retire),
    the bookings on retired courts (all courts when closing) are cancelled and emailed, one audit
    row records the change, and everything commits together. A body that changes nothing, such
    as a repeated submit, is a ``200`` with no audit row and no cancellation.
    """
    if preview:
        found = await sports_repo.get_sport(session, sport_id)
        if found is None:
            raise ApiError(404, ErrorCode.NOT_FOUND, SPORT_NOT_FOUND_MESSAGE)
        return await _preview(
            session, found, await sports_repo.list_all_venues(session, sport_id), changes, now
        )

    if "name" in changes:
        await sports_repo.lock_sport_names(session)
    sport = await sports_repo.lock_sport_for_update(session, sport_id)
    if sport is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, SPORT_NOT_FOUND_MESSAGE)
    venues = await sports_repo.lock_venues_of_sport(session, sport.id)

    plan, closing, cancel = _wants(sport, venues, changes)
    open_before = sum(v.is_active for v in venues)
    current: dict[str, object] = {
        "name": sport.name,
        "court_count": open_before,
        "is_active": sport.is_active,
    }
    before, after = changed_fields(current, {**current, **changes})
    if not after:
        return SportChangeResult(
            sport=await _sport_view(session, sport, now),
            cancelled_bookings_count=0,
            cancelled_students_count=0,
        )
    if "name" in after:
        await _assert_name_free(session, str(after["name"]), exclude_id=sport.id)

    cancelled: list[Booking] = []
    if cancel:
        cause = CancellationCause.SPORT_CLOSED if closing else CancellationCause.COURT_CLOSED
        cancelled = await _cancel_bookings(session, sport, cancel, now, cause=cause)
    by_id = {v.id: v for v in venues}
    for venue_id in plan.retire:
        by_id[venue_id].is_active = False
    for venue_id in plan.reactivate:
        by_id[venue_id].is_active = True
    with _integrity_as_api_error():
        if plan.create:
            await sports_repo.add_venues(session, sport_id=sport.id, names=plan.create)
        if "name" in after:
            sport.name = str(after["name"])
        if "is_active" in after:
            sport.is_active = bool(after["is_active"])
        await session.flush()

    students = len({b.user_id for b in cancelled})
    # The sport's name when this happened, so an older line in the Activity log keeps it after a
    # rename (SAD-09; review of #354, backend-1).
    extra: dict[str, object] = {"sport_name": sport.name}
    if plan.changes_anything:
        extra["retired_courts"] = [by_id[i].name for i in plan.retire]
        extra["reopened_courts"] = [by_id[i].name for i in plan.reactivate]
        extra["created_courts"] = list(plan.create)
    if cancel:  # something was in scope: say how many it cancelled, even none
        extra["affected_bookings_count"] = len(cancelled)
        extra["affected_students_count"] = students
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.SPORT_UPDATED,
        target_type=AuditTarget.SPORT,
        target_id=sport.id,
        before=before,
        after=after,
        extra=extra,
    )
    result = SportChangeResult(
        sport=await _sport_view(session, sport, now),
        cancelled_bookings_count=len(cancelled),
        cancelled_students_count=students,
    )
    with _integrity_as_api_error():
        await session.commit()
    return result
