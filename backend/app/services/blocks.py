"""Blocks CRUD with weekly recurrence (booking-engine.md §3; #64).

Create and edit run in one transaction: ``lock_venues`` -> write the block rows -> ``preempt``
(cancel every overlapping booking, one email per student) -> audit -> commit.

Reuse for the clash preview (#65): ``plan_blocks`` validates a ``BlockCreateRequest`` and expands
it into ``PlannedBlock`` rows (read-only, no writes); ``find_block_conflicts`` lists the existing
blocks those rows would overlap; ``expand_recurrence`` turns a recurrence into dates.

A recurring series that starts today skips an occurrence of today whose end has already passed
(an explicit ``dates`` entry for that is refused instead).

The reason (decision H22) is required and at most ``BLOCK_REASON_MAX_LENGTH`` (120) characters,
cleaned like the other reasons staff write (``clean_block_reason``).
"""

import re
import unicodedata
import uuid
from collections import Counter
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from typing import Final

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import IST, now_ist
from app.db.errors import map_integrity_error
from app.models.admin_block import BLOCK_REASON_MAX_LENGTH, AdminBlock
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget
from app.models.sport import Sport, Venue
from app.models.system_settings import SystemSettings
from app.models.user import User
from app.repositories import admin_blocks as blocks_repo
from app.repositories.audit_targets import CourtName
from app.repositories.staff_bookings import staff_booking_ids
from app.repositories.system_settings import get_system_settings
from app.schemas.admin_users import clean_reason, visible_length
from app.schemas.blocks import (
    AffectedBooking,
    BlockConflict,
    BlockCreated,
    BlockCreatePreview,
    BlockCreateRequest,
    BlockDeleted,
    BlockItem,
    BlockList,
    BlockRecurrence,
    BlockScope,
    BlockSeries,
    BlockUpdated,
    BlockUpdatePreview,
    BlockUpdateRequest,
)
from app.schemas.booking import INT4_MAX
from app.services.activity_log import court_label
from app.services.audit import changed_fields, record_audit
from app.services.blocks_preemption import (
    BlockSpan,
    Interval,
    PreemptionResult,
    blocks_overlapping,
    bookings_under_blocks,
    find_affected_bookings,
    lock_venues,
    preempt,
    students_notified_by_block,
)

__all__ = [
    "MAX_BLOCK_ROWS",
    "MAX_DATES",
    "MAX_VENUES",
    "BlockPlan",
    "PlannedBlock",
    "clean_block_reason",
    "create_blocks",
    "delete_block",
    "expand_recurrence",
    "find_block_conflicts",
    "list_blocks",
    "plan_blocks",
    "preview_create",
    "preview_update",
    "update_block",
]

MAX_BLOCK_ROWS: Final = 2000
MAX_VENUES: Final = 50
MAX_PREVIEW_BOOKINGS: Final = 200
MAX_DATES: Final = 31
_HHMM: Final = re.compile(r"([01]\d|2[0-3]):([0-5]\d)")
# Unicode line and paragraph separators break a line like "\n" does; ``clean_reason`` turns line
# breaks into one space, so they are handed to it as "\n".
_LINE_SEPARATORS: Final = re.compile(r"[\u2028\u2029]")
_ENDED_MESSAGE: Final = "That block has already ended, so it can no longer be changed."


@dataclass(frozen=True)
class PlannedBlock:
    """One block row to write: a court on one IST date."""

    venue_id: int
    block_date: date
    start_time: datetime
    end_time: datetime


@dataclass(frozen=True)
class BlockPlan:
    """A validated create request expanded into rows (courts x dates)."""

    venue_ids: list[int]
    dates: list[date]
    start: time
    end: time
    reason: str
    rows: list[PlannedBlock]
    is_series: bool

    @property
    def intervals(self) -> list[Interval]:
        """One ``[start, end)`` per date; the same for every court, so courts are not repeated."""
        return [(_at(day, self.start), _at(day, self.end)) for day in self.dates]


def _invalid(field: str, message: str) -> ApiError:
    return ApiError(400, ErrorCode.INVALID_BLOCK_RANGE, message, {"field": field})


def _at(day: date, value: time) -> datetime:
    return datetime.combine(day, value, tzinfo=IST)


def _parse_time(value: str, field: str, granularity: int) -> time:
    match = _HHMM.fullmatch(value)
    if match is None:
        raise _invalid(field, "Use a time like 16:00 (24-hour, HH:MM).")
    hours, minutes = int(match[1]), int(match[2])
    if (hours * 60 + minutes) % granularity != 0:
        raise _invalid(field, f"Blocks start and end on a multiple of {granularity} minutes.")
    return time(hours, minutes)


def clean_block_reason(value: str) -> str:
    """The reason students see on the slot and in the email (decision H22).

    Cleaned like the other reasons staff write (``clean_reason``): each run of line breaks or
    tabs (and Unicode line or paragraph separators) becomes one space, direction controls and
    other control characters are removed, and spaces and invisible characters are trimmed from
    both ends; joiners inside the text are kept. Required: at least one character the student
    can see. At most ``BLOCK_REASON_MAX_LENGTH`` characters in all, as the database counts them
    (``char_length``). Raises ``400 INVALID_BLOCK_RANGE`` with ``details.field = "reason"``.
    """
    if any(unicodedata.category(ch) == "Cs" for ch in value):
        # A lone surrogate (a JSON "\ud800" escape) cannot be stored as UTF-8 text.
        raise _invalid("reason", "Write the reason as plain text.")
    reason = clean_reason(_LINE_SEPARATORS.sub("\n", value))
    if visible_length(reason) == 0:
        raise _invalid("reason", "Give a reason for the block.")
    if len(reason) > BLOCK_REASON_MAX_LENGTH:
        raise _invalid(
            "reason", f"Keep the reason to {BLOCK_REASON_MAX_LENGTH} characters or fewer."
        )
    return reason


def _check_order(start: time, end: time) -> None:
    if start >= end:
        raise _invalid("end_time", "The block must end after it starts.")


def expand_recurrence(recurrence: BlockRecurrence, *, today: date, max_days: int) -> list[date]:
    """Every date from ``from_date`` to ``to_date`` whose weekday is listed (0 = Monday).

    Raises ``400 INVALID_BLOCK_RANGE`` for an empty or invalid weekday list, a start before
    ``today``, an end before the start, or a span over ``max_days``.
    """
    weekdays = recurrence.weekdays
    if not weekdays or len(set(weekdays)) != len(weekdays) or any(w < 0 or w > 6 for w in weekdays):
        raise _invalid("recurrence.weekdays", "Pick each weekday once, from 0 (Mon) to 6 (Sun).")
    if recurrence.from_date < today:
        raise _invalid("recurrence.from_date", "A repeating block can't start in the past.")
    if recurrence.to_date < recurrence.from_date:
        raise _invalid("recurrence.to_date", "The last date can't be before the first.")
    # The span is counted as days after the first date (api-design.md: ``to_date - from_date <=
    # max_block_series_days``); the New block form's last allowed day is the same (22 Dec 2026).
    if (recurrence.to_date - recurrence.from_date).days > max_days:
        raise _invalid(
            "recurrence.to_date",
            f"A repeating block can end at most {max_days} days after its first day.",
        )
    days = (recurrence.to_date - recurrence.from_date).days + 1
    wanted = set(weekdays)
    return [
        day
        for offset in range(days)
        if (day := recurrence.from_date + timedelta(days=offset)).weekday() in wanted
    ]


async def _check_venues(session: AsyncSession, venue_ids: Sequence[int]) -> None:
    if not 1 <= len(venue_ids) <= MAX_VENUES or len(set(venue_ids)) != len(venue_ids):
        raise _invalid("venue_ids", f"Pick 1 to {MAX_VENUES} different courts.")
    in_range = [v for v in venue_ids if 1 <= v <= INT4_MAX]
    found = set((await session.scalars(select(Venue.id).where(Venue.id.in_(in_range)))).all())
    missing = [v for v in venue_ids if v not in found]
    if missing:
        raise ApiError(404, ErrorCode.NOT_FOUND, "We couldn't find one of those courts.")


async def plan_blocks(
    session: AsyncSession, request: BlockCreateRequest, *, now: datetime | None = None
) -> BlockPlan:
    """Validate a create request and expand it into rows. Read-only; also used by the preview.

    Raises ``400 INVALID_BLOCK_RANGE`` (``details.field``) for a bad value and ``404 NOT_FOUND``
    for an unknown court.
    """
    now = now or now_ist()
    settings: SystemSettings = await get_system_settings(session)
    today = now.astimezone(IST).date()
    venue_ids = list(request.venue_ids)
    if not 1 <= len(venue_ids) <= MAX_VENUES or len(set(venue_ids)) != len(venue_ids):
        raise _invalid("venue_ids", f"Pick 1 to {MAX_VENUES} different courts.")
    granularity = settings.block_granularity_mins
    start = _parse_time(request.start_time, "start_time", granularity)
    end = _parse_time(request.end_time, "end_time", granularity)
    _check_order(start, end)
    reason = clean_block_reason(request.reason)
    if request.dates is not None and request.recurrence is None:
        dates = request.dates
        if not 1 <= len(dates) <= MAX_DATES or len(set(dates)) != len(dates):
            raise _invalid("dates", f"Pick 1 to {MAX_DATES} different dates.")
        if any(day < today for day in dates):
            raise _invalid("dates", "A block can't be on a past date.")
        if any(_at(day, end) <= now for day in dates):
            raise _invalid("dates", "That block has already ended today.")
        dates = sorted(dates)
    elif request.recurrence is not None and request.dates is None:
        expanded = expand_recurrence(
            request.recurrence, today=today, max_days=settings.max_block_series_days
        )
        dates = [day for day in expanded if _at(day, end) > now]
        if not expanded:
            raise _invalid("recurrence.weekdays", "No date in that range falls on those weekdays.")
        if not dates:
            raise _invalid(
                "end_time", "Every matching block in that range has already ended today."
            )
    else:
        raise _invalid("dates", "Send either dates or a recurrence, not both and not neither.")
    if len(venue_ids) * len(dates) > MAX_BLOCK_ROWS:
        raise _invalid("venue_ids", f"That would create more than {MAX_BLOCK_ROWS} blocks.")
    await _check_venues(session, venue_ids)
    rows = [
        PlannedBlock(venue, day, _at(day, start), _at(day, end))
        for day in dates
        for venue in sorted(venue_ids)
    ]
    return BlockPlan(
        venue_ids=sorted(venue_ids),
        dates=dates,
        start=start,
        end=end,
        reason=reason,
        rows=rows,
        is_series=request.recurrence is not None,
    )


async def find_block_conflicts(
    session: AsyncSession,
    rows: Sequence[PlannedBlock],
    *,
    exclude_ids: Sequence[uuid.UUID] = (),
) -> list[AdminBlock]:
    """Existing blocks overlapping any planned row on the same court, ordered by date and court.

    ``exclude_ids`` leaves out the rows being moved by an edit.
    """
    if not rows:
        return []
    candidates = await blocks_repo.list_on_dates(
        session, {r.venue_id for r in rows}, {r.block_date for r in rows}
    )
    skip = set(exclude_ids)
    planned: dict[tuple[int, date], PlannedBlock] = {(r.venue_id, r.block_date): r for r in rows}
    clashes = [
        block
        for block in candidates
        if block.id not in skip
        and (row := planned.get((block.venue_id, block.block_date))) is not None
        and block.start_time < row.end_time
        and block.end_time > row.start_time
    ]
    return sorted(clashes, key=lambda b: (b.block_date, b.venue_id, b.start_time))


async def _venue_names(session: AsyncSession, venue_ids: Sequence[int]) -> dict[int, str]:
    stmt = select(Venue.id, Venue.name).where(Venue.id.in_(list(venue_ids)))
    return {vid: name for vid, name in await session.execute(stmt)}


async def _court_labels(session: AsyncSession, venue_ids: Sequence[int]) -> dict[int, str]:
    """``"Badminton · Court 1"`` per court, for audit labels read out of context: five sports
    have a ``Court 1``, so the court name alone does not say which one was blocked."""
    stmt = (
        select(Venue.id, Venue.name, Sport.name)
        .join(Sport, Sport.id == Venue.sport_id)
        .where(Venue.id.in_(list(venue_ids)))
    )
    return {
        venue_id: court_label(CourtName(venue_name=venue_name, sport_name=sport_name))
        for venue_id, venue_name, sport_name in await session.execute(stmt)
    }


def _hhmm(value: datetime) -> str:
    return value.astimezone(IST).strftime("%H:%M")


async def _raise_if_clash(
    session: AsyncSession, rows: Sequence[PlannedBlock], exclude_ids: Sequence[uuid.UUID] = ()
) -> None:
    clashes = await find_block_conflicts(session, rows, exclude_ids=exclude_ids)
    if not clashes:
        return
    first = clashes[0]
    names = await _venue_names(session, [first.venue_id])
    raise ApiError(
        409,
        ErrorCode.SLOT_UNAVAILABLE,
        f"{names.get(first.venue_id, 'That court')} is already blocked on "
        f"{first.block_date:%d %b %Y} from {_hhmm(first.start_time)} to {_hhmm(first.end_time)} "
        f'("{first.reason}").',
        {"conflicts": len(clashes)},
    )


@contextmanager
def _clash_as_conflict() -> Iterator[None]:
    """A ``ex_admin_blocks_no_overlap`` violation that slipped past the pre-check is a 409."""
    try:
        yield
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc


def _counts(result: PreemptionResult) -> dict[str, object]:
    return {
        "cancelled_booking_ids": [str(i) for i in result.cancelled_booking_ids],
        "affected_students_count": result.affected_students_count,
    }


async def create_blocks(
    session: AsyncSession, *, actor: User, request: BlockCreateRequest
) -> BlockCreated:
    """``POST /admin/blocks``: validate, lock, write, preempt, audit, commit."""
    now = now_ist()
    plan = await plan_blocks(session, request, now=now)
    await lock_venues(session, plan.venue_ids)
    await _raise_if_clash(session, plan.rows)
    group_id = uuid.uuid4() if plan.is_series else None
    blocks = [
        AdminBlock(
            venue_id=row.venue_id,
            recurrence_group_id=group_id,
            block_date=row.block_date,
            start_time=row.start_time,
            end_time=row.end_time,
            reason=plan.reason,
            created_by=actor.id,
        )
        for row in plan.rows
    ]
    session.add_all(blocks)
    with _clash_as_conflict():
        await session.flush()
    result = await preempt(
        session,
        intervals=plan.intervals,
        venue_ids=plan.venue_ids,
        reason=plan.reason,
        now=now,
    )
    after: dict[str, object] = {
        "venue_ids": plan.venue_ids,
        "start_time": plan.start.strftime("%H:%M"),
        "end_time": plan.end.strftime("%H:%M"),
        "reason": plan.reason,
    }
    if request.recurrence is not None:
        after["recurrence"] = {
            "weekdays": sorted(request.recurrence.weekdays),
            "from_date": request.recurrence.from_date.isoformat(),
            "to_date": request.recurrence.to_date.isoformat(),
        }
    else:
        after["dates"] = [d.isoformat() for d in plan.dates]
    names = await _court_labels(session, plan.venue_ids)
    label = (
        f"{', '.join(names[v] for v in plan.venue_ids)}, "
        f"{plan.dates[0]:%d %b %Y}{' onwards' if group_id else ''}"
    )
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BLOCK_CREATED,
        target_type=AuditTarget.BLOCK_SERIES if group_id else AuditTarget.ADMIN_BLOCK,
        target_id=group_id if group_id else blocks[0].id,
        after=after,
        extra={"blocks_created": len(blocks), **_counts(result)},
        target_label=label[:200],
    )
    await session.commit()
    return BlockCreated(
        blocks_created=len(blocks),
        recurrence_group_id=group_id,
        block_ids=[b.id for b in blocks],
        affected_bookings_count=result.affected_bookings_count,
        affected_students_count=result.affected_students_count,
        affected_dates=result.affected_dates,
    )


async def _target_rows(
    session: AsyncSession,
    block_id: uuid.UUID,
    scope: BlockScope,
    now: datetime,
    *,
    lock: bool = True,
) -> list[AdminBlock]:
    """The rows an edit or delete touches, locked ``FOR UPDATE`` after their courts.

    ``lock=False`` (the edit preview, #65) reads the same rows without taking any lock.

    ``404`` for an unknown id, ``400`` when the block has ended. A series is every row of the group
    that has not ended; a row without a group behaves like ``single``.
    """
    block = await blocks_repo.get(session, block_id)
    if block is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, "We couldn't find that block.")
    if block.end_time <= now:
        raise _invalid("block", _ENDED_MESSAGE)
    if scope == "series" and block.recurrence_group_id is not None:
        candidates = await blocks_repo.list_future_series(session, block.recurrence_group_id, now)
    else:
        candidates = [block]
    if lock:
        await lock_venues(session, {b.venue_id for b in candidates})
        rows = await blocks_repo.lock_by_ids(session, [b.id for b in candidates])
    else:
        rows = sorted(candidates, key=lambda b: b.id)
    rows = [r for r in rows if r.end_time > now]
    if not any(r.id == block_id for r in rows):
        raise ApiError(404, ErrorCode.NOT_FOUND, "We couldn't find that block.")
    return rows


def _snapshot(block: AdminBlock) -> dict[str, object]:
    return {
        "id": str(block.id),
        "venue_id": block.venue_id,
        "block_date": block.block_date.isoformat(),
        "start_time": _hhmm(block.start_time),
        "end_time": _hhmm(block.end_time),
        "reason": block.reason,
    }


def _audit_target(rows: Sequence[AdminBlock], scope: BlockScope) -> tuple[AuditTarget, uuid.UUID]:
    group = rows[0].recurrence_group_id
    if scope == "series" and group is not None:
        return AuditTarget.BLOCK_SERIES, group
    return AuditTarget.ADMIN_BLOCK, rows[0].id


async def _label(session: AsyncSession, rows: Sequence[AdminBlock], scope: BlockScope) -> str:
    names = await _court_labels(session, sorted({r.venue_id for r in rows}))
    courts = ", ".join(sorted(names.values()))
    first = rows[0]
    when = f"{first.block_date:%d %b %Y} {_hhmm(first.start_time)}-{_hhmm(first.end_time)}"
    suffix = f" ({len(rows)} blocks)" if len(rows) > 1 else ""
    return f"{courts}, {when}{suffix}"[:200]


def _moved(row: AdminBlock, start: time | None, end: time | None) -> PlannedBlock:
    """``row`` with the edited times on its own IST date; a time left ``None`` stays the row's."""
    return PlannedBlock(
        row.venue_id,
        row.block_date,
        _at(row.block_date, start) if start is not None else row.start_time,
        _at(row.block_date, end) if end is not None else row.end_time,
    )


@dataclass(frozen=True)
class _EditPlan:
    """A validated edit: the fields it sets (``None`` = each row keeps its own) and the rows as
    they would be after it."""

    target: AdminBlock
    start: time | None
    end: time | None
    reason: str | None
    moved: list[PlannedBlock]
    unchanged: bool


async def _plan_edit(
    session: AsyncSession,
    rows: Sequence[AdminBlock],
    block_id: uuid.UUID,
    body: BlockUpdateRequest,
    now: datetime,
) -> _EditPlan:
    """Validate an edit and build the rows as they would be after it (read-only, shared by the
    preview). A field left out keeps each row's own value, so a series edit that only renames, or
    only moves the start, never moves an occurrence that was edited on its own back into line."""
    target = next(r for r in rows if r.id == block_id)
    granularity = (await get_system_settings(session)).block_granularity_mins
    start = (
        _parse_time(body.start_time, "start_time", granularity)
        if body.start_time is not None
        else None
    )
    end = _parse_time(body.end_time, "end_time", granularity) if body.end_time is not None else None
    if start is not None and end is not None:
        _check_order(start, end)
    reason = clean_block_reason(body.reason) if body.reason is not None else None
    moved = [_moved(r, start, end) for r in rows]
    if any(m.start_time >= m.end_time for m in moved):
        raise _invalid("end_time", "The block must end after it starts.")
    if any(m.end_time <= now for m in moved):
        raise _invalid("end_time", "A block can't be moved so that it has already ended.")
    unchanged = all(
        r.start_time == m.start_time
        and r.end_time == m.end_time
        and (reason is None or r.reason == reason)
        for r, m in zip(rows, moved, strict=True)
    )
    return _EditPlan(target, start, end, reason, moved, unchanged)


async def update_block(
    session: AsyncSession,
    *,
    actor: User,
    block_id: uuid.UUID,
    scope: BlockScope,
    body: BlockUpdateRequest,
) -> BlockUpdated:
    """``PATCH ...`` with ``confirm: true``: change times and/or reason of one row or the series.

    A field left out keeps each row's own value (``_plan_edit``). Bookings the edit cancels carry
    the new reason, or the clicked block's when the edit leaves it out (one reason per save, so
    each student still gets one email).
    """
    now = now_ist()
    rows = await _target_rows(session, block_id, scope, now)
    edit = await _plan_edit(session, rows, block_id, body, now)
    target, start, end, reason, moved = edit.target, edit.start, edit.end, edit.reason, edit.moved
    ids = [r.id for r in rows]
    before = [_snapshot(r) for r in rows]
    group = target.recurrence_group_id
    result = PreemptionResult([], 0, 0, [])
    unchanged = edit.unchanged
    if not unchanged:
        await _raise_if_clash(session, moved, ids)
        with _clash_as_conflict():
            await blocks_repo.set_times_and_reason(
                session, ids, start=start, end=end, reason=reason
            )
        rows = await blocks_repo.lock_by_ids(session, ids)
        result = await preempt(
            session,
            intervals=sorted({(m.start_time, m.end_time) for m in moved}),
            venue_ids=sorted({m.venue_id for m in moved}),
            reason=reason if reason is not None else target.reason,
            now=now,
        )
        was = before[ids.index(block_id)]
        asked: dict[str, object] = {
            key: value
            for key, value in (
                ("start_time", start.strftime("%H:%M") if start is not None else None),
                ("end_time", end.strftime("%H:%M") if end is not None else None),
                ("reason", reason),
            )
            if value is not None
        }
        old, new = changed_fields({k: was[k] for k in asked}, asked)
        if not new:  # the clicked row already had these values; other rows of the series moved
            old, new = {k: was[k] for k in asked}, asked
        target_type, target_id = _audit_target(rows, scope)
        await record_audit(
            session,
            actor=actor,
            action=AuditAction.BLOCK_UPDATED,
            target_type=target_type,
            target_id=target_id,
            before=old,
            after=new,
            extra={"blocks_updated": len(rows), "scope": scope, **_counts(result)},
        )
    await session.commit()
    return BlockUpdated(
        blocks_updated=0 if unchanged else len(rows),
        recurrence_group_id=group,
        block_ids=ids,
        affected_bookings_count=result.affected_bookings_count,
        affected_students_count=result.affected_students_count,
        affected_dates=result.affected_dates,
    )


async def delete_block(
    session: AsyncSession, *, actor: User, block_id: uuid.UUID, scope: BlockScope
) -> BlockDeleted:
    """``DELETE``: remove one row or the series' rows not ended; bookings stay cancelled."""
    now = now_ist()
    rows = await _target_rows(session, block_id, scope, now)
    before = [_snapshot(r) for r in rows]
    target_type, target_id = _audit_target(rows, scope)
    label = await _label(session, rows, scope)
    await blocks_repo.delete_by_ids(session, [r.id for r in rows])
    await record_audit(
        session,
        actor=actor,
        action=AuditAction.BLOCK_DELETED,
        target_type=target_type,
        target_id=target_id,
        before={"blocks": before},
        extra={"deleted_count": len(rows), "scope": scope},
        target_label=label,
    )
    await session.commit()
    return BlockDeleted(deleted_count=len(rows))


def _short_name(full_name: str | None) -> str:
    """First name plus the last initial: "Aarav Patel" -> "Aarav P."; one word stays as is."""
    parts = (full_name or "").split()
    if not parts:
        return "Student"
    return parts[0] if len(parts) == 1 else f"{parts[0]} {parts[-1][0]}."


async def _bookings_the_save_cancels(
    session: AsyncSession,
    rows: Sequence[PlannedBlock],
    exclude_ids: Sequence[uuid.UUID],
    now: datetime,
) -> list[Booking]:
    """Exactly the bookings ``preempt`` would cancel once ``rows`` are written, without writing.

    ``preempt`` cancels the bookings that a block row on their own court covers, among the rows on
    the save's courts overlapping its times *after* the save. Those rows are the planned rows plus
    the other blocks there, without the rows an edit moves (``exclude_ids``); a court and time with
    no row (an occurrence deleted from a series, or a row moved on its own) is left alone.
    """
    venue_ids = sorted({r.venue_id for r in rows})
    intervals = sorted({(r.start_time, r.end_time) for r in rows})
    candidates = await find_affected_bookings(session, venue_ids, intervals, now, lock=False)
    if not candidates:
        return []
    after = [BlockSpan(None, r.venue_id, r.start_time, r.end_time) for r in rows]
    after += await blocks_overlapping(session, venue_ids, intervals, exclude_ids=exclude_ids)
    return [booking for booking, _ in bookings_under_blocks(candidates, after)]


async def _clash_preview(
    session: AsyncSession,
    rows: Sequence[PlannedBlock],
    exclude_ids: Sequence[uuid.UUID],
    now: datetime,
) -> tuple[list[BlockConflict], list[AffectedBooking], int, int, list[date], bool]:
    """Existing-block clashes and the bookings the rows would cancel. Read-only, no locks."""
    clashes = await find_block_conflicts(session, rows, exclude_ids=exclude_ids)
    names = await _venue_names(session, sorted({b.venue_id for b in clashes}))
    conflicts = [
        BlockConflict(
            block_id=b.id,
            venue_id=b.venue_id,
            venue_name=names.get(b.venue_id, ""),
            block_date=b.block_date,
            start_time=b.start_time.astimezone(IST),
            end_time=b.end_time.astimezone(IST),
            reason=b.reason,
        )
        for b in clashes
    ]
    bookings = sorted(
        await _bookings_the_save_cancels(session, rows, exclude_ids, now),
        key=lambda b: (b.start_time, b.id),
    )
    listed = bookings[:MAX_PREVIEW_BOOKINGS]
    staff_ids = await staff_booking_ids(session, [b.id for b in listed])
    items = [
        AffectedBooking(
            booking_id=b.id,
            user_id=b.user_id,
            student_name=(b.user.full_name or "").strip() or "Student",
            student_short_name=_short_name(b.user.full_name),
            booked_by_staff=b.id in staff_ids,
            venue_id=b.venue_id,
            venue_name=b.venue.name,
            sport_name=b.sport.name,
            start_time=b.start_time.astimezone(IST),
            end_time=b.end_time.astimezone(IST),
        )
        for b in listed
    ]
    return (
        conflicts,
        items,
        len(bookings),
        len({b.user_id for b in bookings}),
        sorted({b.booking_date for b in bookings}),
        len(bookings) > MAX_PREVIEW_BOOKINGS,
    )


async def preview_create(session: AsyncSession, request: BlockCreateRequest) -> BlockCreatePreview:
    """``POST /admin/blocks/preview``: what saving would do. Same validation as create; writes
    nothing and takes no lock. An overlap with an existing block is reported, never a 409."""
    now = now_ist()
    plan = await plan_blocks(session, request, now=now)
    conflicts, items, count, students, affected_dates, truncated = await _clash_preview(
        session, plan.rows, (), now
    )
    return BlockCreatePreview(
        can_create=not conflicts,
        block_conflicts=conflicts,
        dates=plan.dates,
        blocks_count=len(plan.rows),
        affected_bookings_count=count,
        affected_students_count=students,
        affected_dates=affected_dates,
        bookings=items,
        bookings_truncated=truncated,
    )


async def preview_update(
    session: AsyncSession,
    *,
    block_id: uuid.UUID,
    scope: BlockScope,
    body: BlockUpdateRequest,
) -> BlockUpdatePreview:
    """``PATCH`` without ``confirm``: the same validation as the edit, for the new times. Writes
    nothing and takes no lock; the rows being moved are ignored by the overlap check."""
    now = now_ist()
    rows = await _target_rows(session, block_id, scope, now, lock=False)
    edit = await _plan_edit(session, rows, block_id, body, now)
    changed = [] if edit.unchanged else edit.moved
    conflicts, items, count, students, affected_dates, truncated = await _clash_preview(
        session, changed, [r.id for r in rows], now
    )
    return BlockUpdatePreview(
        can_update=not conflicts,
        block_conflicts=conflicts,
        dates=sorted({m.block_date for m in changed}),
        blocks_count=len(changed),
        affected_bookings_count=count,
        affected_students_count=students,
        affected_dates=affected_dates,
        bookings=items,
        bookings_truncated=truncated,
    )


async def list_blocks(
    session: AsyncSession,
    *,
    venue_id: int | None,
    from_date: date | None,
    to_date: date | None,
) -> BlockList:
    """``GET /admin/blocks``: blocks that end on or after ``from_date`` (default today)."""
    now = now_ist()
    start_day = from_date or now.date()
    found = await blocks_repo.list_for_admin(
        session,
        venue_id=venue_id,
        ends_from=_at(start_day, time(0, 0)),
        to_date=to_date,
        limit=MAX_BLOCK_ROWS,
    )
    notified = await students_notified_by_block(session, [r.block.id for r in found])
    groups = {r.block.recurrence_group_id for r in found if r.block.recurrence_group_id}
    by_group: dict[uuid.UUID, list[tuple[date, datetime]]] = {}
    for group, day, ended in await blocks_repo.series_dates(session, groups):
        by_group.setdefault(group, []).append((day, ended))
    series: dict[uuid.UUID, BlockSeries] = {}
    for group, members in by_group.items():
        days = [d for d, _ in members]
        series[group] = BlockSeries(
            weekdays=sorted(Counter(d.weekday() for d in days)),
            first_date=min(days),
            last_date=max(days),
            remaining=sum(1 for _, e in members if e > now),
        )
    items = [
        BlockItem(
            id=r.block.id,
            venue_id=r.block.venue_id,
            venue_name=r.venue_name,
            sport_id=r.sport_id,
            sport_name=r.sport_name,
            block_date=r.block.block_date,
            start_time=r.block.start_time.astimezone(IST),
            end_time=r.block.end_time.astimezone(IST),
            reason=r.block.reason,
            recurrence_group_id=r.block.recurrence_group_id,
            series=series.get(r.block.recurrence_group_id) if r.block.recurrence_group_id else None,
            created_by_name=r.created_by_name,
            created_at=r.block.created_at.astimezone(IST),
            students_notified=notified.get(r.block.id, 0),
        )
        for r in found
    ]
    return BlockList(items=items)
