"""Queries on ``admin_blocks``: reads only, no business rules, no commits."""

import uuid
from collections.abc import Collection
from datetime import date, datetime, time, timedelta
from typing import NamedTuple

from sqlalchemy import DateTime, Interval, cast, delete, func, literal, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.admin_block import AdminBlock
from app.models.sport import Sport, Venue
from app.models.user import User


def _require_aware(*values: datetime) -> None:
    """Reject naive datetimes: their meaning would depend on the server's local time zone."""
    for value in values:
        if value.tzinfo is None or value.utcoffset() is None:
            raise ValueError("Block times must be timezone-aware datetimes.")


async def find_overlapping(
    session: AsyncSession,
    venue_ids: Collection[int],
    start: datetime,
    end: datetime,
    *,
    exclude_ids: Collection[uuid.UUID] = (),
) -> list[AdminBlock]:
    """Blocks on ``venue_ids`` that overlap the half-open range ``[start, end)``.

    Touching ranges do not overlap: a block ending at 17:00 does not cover a slot starting at
    17:00. ``exclude_ids`` leaves out blocks by id, e.g. the block or series being edited.
    Ordered by court, then start time. Raises ``ValueError`` unless ``start < end``: an empty
    range overlaps nothing (as in ``ex_admin_blocks_no_overlap``), and a reversed one is a bug.
    """
    _require_aware(start, end)
    if start >= end:
        raise ValueError("start must be before end.")
    stmt = (
        select(AdminBlock)
        .where(
            AdminBlock.venue_id.in_(list(venue_ids)),
            AdminBlock.start_time < end,
            AdminBlock.end_time > start,
        )
        .order_by(AdminBlock.venue_id, AdminBlock.start_time)
    )
    if exclude_ids:
        stmt = stmt.where(AdminBlock.id.not_in(list(exclude_ids)))
    return list((await session.scalars(stmt)).all())


async def list_for_day(
    session: AsyncSession,
    venue_ids: Collection[int],
    block_date: date,
) -> list[AdminBlock]:
    """Blocks on ``venue_ids`` for one IST ``block_date``, ordered by court, then start time."""
    stmt = (
        select(AdminBlock)
        .where(
            AdminBlock.venue_id.in_(list(venue_ids)),
            AdminBlock.block_date == block_date,
        )
        .order_by(AdminBlock.venue_id, AdminBlock.start_time)
    )
    return list((await session.scalars(stmt)).all())


async def list_series(session: AsyncSession, recurrence_group_id: uuid.UUID) -> list[AdminBlock]:
    """Every row of one recurring series, ordered by ``block_date``, court, then start time."""
    stmt = (
        select(AdminBlock)
        .where(AdminBlock.recurrence_group_id == recurrence_group_id)
        .order_by(AdminBlock.block_date, AdminBlock.venue_id, AdminBlock.start_time)
    )
    return list((await session.scalars(stmt)).all())


class UpcomingBlock(NamedTuple):
    """One ``admin_blocks`` row with its court and sport names, for the staff Home (#62)."""

    id: uuid.UUID
    recurrence_group_id: uuid.UUID | None
    block_date: date
    start_time: datetime
    end_time: datetime
    reason: str
    venue_id: int
    venue_name: str
    sport_name: str


async def list_upcoming_with_courts(
    session: AsyncSession, *, now: datetime, horizon: datetime
) -> list[UpcomingBlock]:
    """Blocks that have not ended at ``now`` (``end_time > now``) and start before ``horizon``.

    Every court and sport, open or closed. Ordered by start, end and reason (so the rows of one
    multi-court block are next to each other), then sport name, court name and court id.
    """
    _require_aware(now, horizon)
    stmt = (
        select(
            AdminBlock.id,
            AdminBlock.recurrence_group_id,
            AdminBlock.block_date,
            AdminBlock.start_time,
            AdminBlock.end_time,
            AdminBlock.reason,
            Venue.id,
            Venue.name,
            Sport.name,
        )
        .join(Venue, Venue.id == AdminBlock.venue_id)
        .join(Sport, Sport.id == Venue.sport_id)
        .where(AdminBlock.end_time > now, AdminBlock.start_time < horizon)
        .order_by(
            AdminBlock.start_time,
            AdminBlock.end_time,
            AdminBlock.reason,
            Sport.name,
            Venue.name,
            Venue.id,
        )
    )
    return [UpcomingBlock(*row) for row in await session.execute(stmt)]


async def get(session: AsyncSession, block_id: uuid.UUID) -> AdminBlock | None:
    """One block by id, read fresh (no lock)."""
    stmt = (
        select(AdminBlock)
        .where(AdminBlock.id == block_id)
        .execution_options(populate_existing=True)
    )
    return (await session.scalars(stmt)).one_or_none()


async def list_future_series(
    session: AsyncSession, recurrence_group_id: uuid.UUID, now: datetime
) -> list[AdminBlock]:
    """Rows of one series that have not ended at ``now`` (``end_time > now``), by date and court."""
    _require_aware(now)
    stmt = (
        select(AdminBlock)
        .where(AdminBlock.recurrence_group_id == recurrence_group_id, AdminBlock.end_time > now)
        .order_by(AdminBlock.block_date, AdminBlock.venue_id)
        .execution_options(populate_existing=True)
    )
    return list((await session.scalars(stmt)).all())


async def lock_by_ids(session: AsyncSession, ids: Collection[uuid.UUID]) -> list[AdminBlock]:
    """The rows ``FOR UPDATE``, ordered by date and court, re-read from the database."""
    stmt = (
        select(AdminBlock)
        .where(AdminBlock.id.in_(list(ids)))
        .order_by(AdminBlock.block_date, AdminBlock.venue_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return list((await session.scalars(stmt)).all())


async def list_on_dates(
    session: AsyncSession, venue_ids: Collection[int], dates: Collection[date]
) -> list[AdminBlock]:
    """Blocks on the courts whose IST ``block_date`` is one of ``dates``."""
    stmt = select(AdminBlock).where(
        AdminBlock.venue_id.in_(list(venue_ids)), AdminBlock.block_date.in_(list(dates))
    )
    return list((await session.scalars(stmt)).all())


async def set_times_and_reason(
    session: AsyncSession,
    ids: Collection[uuid.UUID],
    *,
    start: time | None,
    end: time | None,
    reason: str | None,
) -> None:
    """One ``UPDATE`` moving every row to ``start``/``end`` IST on its own ``block_date``.

    A value left ``None`` is not touched, so each row keeps its own (a series edit that only
    renames keeps an occurrence that was moved on its own where it is). Rows keep their dates, so
    siblings of a series never overlap; the exclusion constraint is still checked per row (a
    clash with another block raises ``IntegrityError``, ``23P01``).
    """
    midnight = cast(AdminBlock.block_date, DateTime)

    def at(value: time) -> object:
        offset = timedelta(hours=value.hour, minutes=value.minute)
        return func.timezone(IST.key, midnight + literal(offset, Interval()))

    values: dict[str, object] = {}
    if start is not None:
        values["start_time"] = at(start)
    if end is not None:
        values["end_time"] = at(end)
    if reason is not None:
        values["reason"] = reason
    if not values or not ids:
        return
    stmt = (
        update(AdminBlock)
        .where(AdminBlock.id.in_(list(ids)))
        .values(values)
        .execution_options(synchronize_session=False)
    )
    await session.execute(stmt)


async def delete_by_ids(session: AsyncSession, ids: Collection[uuid.UUID]) -> None:
    stmt = (
        delete(AdminBlock)
        .where(AdminBlock.id.in_(list(ids)))
        .execution_options(synchronize_session=False)
    )
    await session.execute(stmt)


class AdminBlockRow(NamedTuple):
    block: AdminBlock
    venue_name: str
    sport_id: int
    sport_name: str
    created_by_name: str | None


async def list_for_admin(
    session: AsyncSession,
    *,
    venue_id: int | None,
    ends_from: datetime,
    to_date: date | None,
    limit: int,
) -> list[AdminBlockRow]:
    """Blocks ending at or after ``ends_from`` (and dated up to ``to_date``), by start time."""
    _require_aware(ends_from)
    stmt = (
        select(AdminBlock, Venue.name, Sport.id, Sport.name, User.full_name)
        .join(Venue, Venue.id == AdminBlock.venue_id)
        .join(Sport, Sport.id == Venue.sport_id)
        .join(User, User.id == AdminBlock.created_by)
        .where(AdminBlock.end_time >= ends_from)
        .order_by(AdminBlock.start_time, Venue.id, AdminBlock.id)
        .limit(limit)
        .execution_options(populate_existing=True)
    )
    if venue_id is not None:
        stmt = stmt.where(AdminBlock.venue_id == venue_id)
    if to_date is not None:
        stmt = stmt.where(AdminBlock.block_date <= to_date)
    return [AdminBlockRow(*row) for row in await session.execute(stmt)]


async def series_dates(
    session: AsyncSession, group_ids: Collection[uuid.UUID]
) -> list[tuple[uuid.UUID, date, datetime]]:
    """``(group id, block_date, end_time)`` of every row of the groups."""
    if not group_ids:
        return []
    stmt = select(AdminBlock.recurrence_group_id, AdminBlock.block_date, AdminBlock.end_time).where(
        AdminBlock.recurrence_group_id.in_(list(group_ids))
    )
    return [(g, d, e) for g, d, e in await session.execute(stmt) if g is not None]
