"""Read-only aggregates for ``GET /admin/analytics`` (#73).

All counts are grouped in SQL by IST ``booking_date``. ``bookings`` means ``CONFIRMED``. Court
utilisation is one SQL statement (``court_utilization``) that does the interval
arithmetic of ``app.services.analytics_utilization`` with ``generate_series`` and window functions.
"""

import json
from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Any

from sqlalchemy import Date, Integer, cast, distinct, extract, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.audit_log import AuditLog
from app.models.booking import Booking
from app.models.enums import AuditAction, BookingStatus, Role
from app.models.sport import Sport, Venue
from app.models.user import User
from app.repositories.staff_bookings import booked_by_staff

_USES_QUOTA = (BookingStatus.CONFIRMED,)
_CANCELLED = (BookingStatus.CANCELLED_BY_USER, BookingStatus.CANCELLED_BY_ADMIN)


@dataclass(frozen=True, slots=True)
class MonthCounts:
    month: str
    bookings: int
    played: int
    cancellations: int
    active_users: int
    # Of ``bookings``, the staff members' own (ADR-017, open item 36).
    staff_bookings: int
    total_players: int
    reported_bookings: int


@dataclass(frozen=True, slots=True)
class UsageCounts:
    """Confirmed bookings, summed party size and how many bookings recorded headcount."""

    bookings: int
    total_players: int
    reported_bookings: int


def _month(column: Any) -> Any:
    return func.to_char(column, "YYYY-MM")


async def month_counts(
    session: AsyncSession, first: date, last: date, now: datetime
) -> list[MonthCounts]:
    stmt = (
        select(
            _month(Booking.booking_date).label("month"),
            func.count().filter(Booking.status.in_(_USES_QUOTA)),
            func.count().filter(Booking.status == BookingStatus.CONFIRMED, Booking.end_time <= now),
            func.count().filter(Booking.status.in_(_CANCELLED)),
            func.count(distinct(Booking.user_id)).filter(Booking.status.in_(_USES_QUOTA)),
            func.count().filter(Booking.status.in_(_USES_QUOTA), booked_by_staff()),
            func.coalesce(
                func.sum(Booking.player_count).filter(Booking.status.in_(_USES_QUOTA)), 0
            ),
            func.count(Booking.player_count).filter(Booking.status.in_(_USES_QUOTA)),
        )
        .where(Booking.booking_date.between(first, last))
        .group_by("month")
        .order_by("month")
    )
    return [MonthCounts(*row) for row in (await session.execute(stmt)).all()]


async def period_active_users(session: AsyncSession, first: date, last: date) -> int:
    stmt = select(func.count(distinct(Booking.user_id))).where(
        Booking.booking_date.between(first, last), Booking.status.in_(_USES_QUOTA)
    )
    return (await session.execute(stmt)).scalar_one()


async def new_users_by_month(session: AsyncSession, first: date, last: date) -> dict[str, int]:
    """Students created on an IST date in the range, per month."""
    created = func.timezone(IST.key, User.created_at)
    stmt = (
        select(_month(created).label("month"), func.count())
        .where(
            User.role == Role.STUDENT,
            cast(created, Date).between(first, last),
        )
        .group_by("month")
    )
    return {month: count for month, count in (await session.execute(stmt)).all()}


async def _grouped_usage(
    session: AsyncSession, key_col: Any, first: date, last: date
) -> dict[int, UsageCounts]:
    stmt = (
        select(
            key_col.label("k"),
            func.count(),
            func.coalesce(func.sum(Booking.player_count), 0),
            func.count(Booking.player_count),
        )
        .where(Booking.booking_date.between(first, last), Booking.status.in_(_USES_QUOTA))
        .group_by("k")
    )
    return {
        k: UsageCounts(int(bookings), int(players), int(reported))
        for k, bookings, players, reported in (await session.execute(stmt)).all()
    }


async def bookings_by_hour(
    session: AsyncSession, first: date, last: date
) -> dict[int, UsageCounts]:
    hour = cast(extract("hour", func.timezone(IST.key, Booking.start_time)), Integer)
    return await _grouped_usage(session, hour, first, last)


async def bookings_by_weekday(
    session: AsyncSession, first: date, last: date
) -> dict[int, UsageCounts]:
    """Monday = 0."""
    weekday = cast(extract("isodow", Booking.booking_date), Integer) - 1
    return await _grouped_usage(session, weekday, first, last)


async def bookings_by_venue(
    session: AsyncSession, first: date, last: date
) -> dict[int, UsageCounts]:
    return await _grouped_usage(session, Booking.venue_id, first, last)


async def courts(session: AsyncSession) -> list[tuple[Venue, Sport]]:
    stmt = (
        select(Venue, Sport)
        .join(Sport, Sport.id == Venue.sport_id)
        .order_by(Sport.name, Venue.name, Venue.id)
    )
    return [(v, s) for v, s in (await session.execute(stmt)).all()]


# Union length of a set of intervals per (venue, day): sort by start, start a new island whenever
# an interval begins after everything before it ended (touching intervals join), and add up the
# islands. ``{src}`` is a CTE with ``venue_id, day, s, e`` (timestamptz).
def _union_seconds(name: str, src: str) -> str:
    return f"""
    {name}_flag AS (
        SELECT venue_id, day, s, e,
               CASE WHEN s > max(e) OVER (
                        PARTITION BY venue_id, day ORDER BY s, e
                        ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
                    ) THEN 1 ELSE 0 END AS breaks
        FROM {src}
        WHERE s < e
    ),
    {name}_grp AS (
        SELECT venue_id, day, s, e,
               sum(breaks)
                   OVER (PARTITION BY venue_id, day ORDER BY s, e) AS island
        FROM {name}_flag
    ),
    {name} AS (
        SELECT venue_id, day, sum(extract(epoch FROM hi - lo)) AS secs
        FROM (
            SELECT venue_id, day, island, min(s) AS lo, max(e) AS hi
            FROM {name}_grp GROUP BY venue_id, day, island
        ) islands
        GROUP BY venue_id, day
    )"""  # noqa: S608 - only module constants are interpolated


# Utilisation in SQL (#73). Dates are bound as ISO text because asyncpg turns date.max into
# 'infinity'. Per court and IST day:
#   operating O = union(opening windows in force, CONFIRMED bookings); blocks B = union(blocks)
#   booked    = sum of CONFIRMED booking lengths (every one lies inside O by construction)
#   available = capacity * (|O| - |B clipped to O|) = capacity * (|O u B| - |B|)
# which is exactly ``app.services.analytics_utilization.court_minutes`` (kept as the oracle).
_UTILISATION_SQL = f"""
WITH days AS (
    SELECT CAST(CAST(:first AS text) AS date) + n AS day
    FROM generate_series(
        0, CAST(CAST(:last AS text) AS date) - CAST(CAST(:first AS text) AS date)
    ) AS n
),
periods AS (
    SELECT CAST(p->>'o' AS time) AS opening, CAST(p->>'c' AS time) AS closing,
           coalesce(CAST(p->>'s' AS timestamptz), '-infinity') AS since,
           coalesce(CAST(p->>'u' AS timestamptz), 'infinity') AS until
    FROM jsonb_array_elements(CAST(:periods AS jsonb)) AS p
),
windows AS (
    SELECT v.id AS venue_id, d.day,
           greatest((d.day + p.opening) AT TIME ZONE 'Asia/Kolkata', p.since) AS s,
           least((d.day + p.closing) AT TIME ZONE 'Asia/Kolkata', p.until) AS e
    FROM venues v CROSS JOIN days d CROSS JOIN periods p
),
bk AS (
    SELECT venue_id, booking_date AS day, start_time AS s, end_time AS e
    FROM bookings
    WHERE booking_date BETWEEN CAST(CAST(:first AS text) AS date)
          AND CAST(CAST(:last AS text) AS date) AND status = 'CONFIRMED'
),
blk AS (
    SELECT venue_id, block_date AS day, start_time AS s, end_time AS e
    FROM admin_blocks
    WHERE block_date BETWEEN CAST(CAST(:first AS text) AS date)
          AND CAST(CAST(:last AS text) AS date)
),
-- Spots of one slot share an interval: one row per distinct interval is enough for the unions.
op_src AS (SELECT * FROM windows UNION ALL SELECT DISTINCT venue_id, day, s, e FROM bk),
all_src AS (SELECT * FROM op_src UNION ALL SELECT * FROM blk),
{_union_seconds("blocked", "blk")},
{_union_seconds("operating_blocked", "all_src")},
booked AS (
    SELECT venue_id, sum(extract(epoch FROM e - s)) AS secs FROM bk GROUP BY venue_id
),
available AS (
    SELECT ob.venue_id, sum(ob.secs - coalesce(b.secs, 0)) AS secs
    FROM operating_blocked ob
    LEFT JOIN blocked b ON b.venue_id = ob.venue_id AND b.day = ob.day
    GROUP BY ob.venue_id
)
SELECT v.id AS venue_id,
       coalesce(bo.secs, 0) AS booked_seconds,
       v.capacity * coalesce(av.secs, 0) AS available_seconds
FROM venues v
LEFT JOIN booked bo ON bo.venue_id = v.id
LEFT JOIN available av ON av.venue_id = v.id
"""  # noqa: S608 - only module constants are interpolated


@dataclass(frozen=True, slots=True)
class CourtSeconds:
    booked: float
    available: float


async def court_utilization(
    session: AsyncSession,
    first: date,
    last: date,
    periods: list[tuple[datetime | None, datetime | None, time, time]],
) -> dict[int, CourtSeconds]:
    """``{venue_id: booked and available seconds}`` over the range, computed in SQL.

    ``periods`` is the schedule timeline as ``(from, until, opening, closing)`` (``None`` =
    unbounded): the global opening hours in force, which the SQL cuts to each IST day.
    """
    payload = json.dumps(
        [
            {
                "o": opening.isoformat(),
                "c": closing.isoformat(),
                "s": since.isoformat() if since else None,
                "u": until.isoformat() if until else None,
            }
            for since, until, opening, closing in periods
        ]
    )
    # No JIT for this statement: the planner multiplies venues x days x jsonb_array_elements (100
    # rows by default), and autovacuum never ANALYZEs a table as small as venues, so a year is
    # estimated at tens of millions of rows and PostgreSQL spent 5-12 s compiling a statement
    # that runs in milliseconds. SET LOCAL ends with the transaction; DEFAULT restores it sooner.
    await session.execute(text("SET LOCAL jit = off"))
    rows = (
        await session.execute(
            text(_UTILISATION_SQL),
            {"first": first.isoformat(), "last": last.isoformat(), "periods": payload},
        )
    ).all()
    await session.execute(text("SET LOCAL jit TO DEFAULT"))
    return {
        venue_id: CourtSeconds(float(booked), float(available))
        for venue_id, booked, available in rows
    }


async def schedule_audit_details(session: AsyncSession) -> list[tuple[datetime, dict[str, Any]]]:
    """``(created_at, details)`` of every ``SETTINGS_UPDATED`` row that carries ``effective_at``
    (a schedule change), oldest first."""
    stmt = (
        select(AuditLog.created_at, AuditLog.details)
        .where(
            AuditLog.action_type == AuditAction.SETTINGS_UPDATED.value,
            AuditLog.details.has_key("effective_at"),
        )
        .order_by(AuditLog.created_at, AuditLog.id)
    )
    return [(c, d) for c, d in (await session.execute(stmt)).all()]


__all__ = [
    "CourtSeconds",
    "MonthCounts",
    "UsageCounts",
    "bookings_by_hour",
    "bookings_by_venue",
    "bookings_by_weekday",
    "court_utilization",
    "courts",
    "month_counts",
    "new_users_by_month",
    "period_active_users",
    "schedule_audit_details",
]
