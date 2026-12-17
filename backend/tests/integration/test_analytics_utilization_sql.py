"""The SQL utilisation (``repo.court_utilization``, #73) equals the Python reference.

``analytics_utilization.court_minutes`` is the readable definition of the formula; production runs
the same arithmetic in SQL. Random bookings (inside and outside the hours, several spots), blocks
and schedule changes (one mid-day) are loaded, and both must give the same seconds per court.
"""

import random
from datetime import date, datetime, time, timedelta
from typing import Any

import pytest
from sqlalchemy import event, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST, to_ist
from app.models import AdminBlock, Booking
from app.models.enums import AuditAction, AuditTarget, BookingStatus
from app.repositories import analytics as repo
from app.services.analytics import build_timeline
from app.services.analytics_utilization import court_minutes, days_between
from app.services.audit import record_audit
from tests.factories import (
    make_block,
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

FIRST, LAST = date(2026, 11, 1), date(2026, 11, 14)


def at(day: date, h: int, m: int = 0) -> datetime:
    return datetime(day.year, day.month, day.day, h, m, tzinfo=IST)


@pytest.mark.parametrize("seed", [1, 2, 3])
async def test_sql_matches_the_python_reference(db_session: AsyncSession, seed: int) -> None:
    rng = random.Random(seed)  # noqa: S311 - test data, not security
    settings = await make_settings(db_session, opening_time=time(9), closing_time=time(17))
    staff = await make_staff(db_session)
    sport = await make_sport(db_session)
    venues = [await make_venue(db_session, sport, capacity=c) for c in (1, 3, 4)]
    students = [await make_student(db_session) for _ in range(4)]
    for before, after, effective in [
        (("08:00", "20:00"), ("10:00", "18:00"), at(date(2026, 11, 4), 0)),
        (("10:00", "18:00"), ("09:00", "17:00"), at(date(2026, 11, 9), 13, 30)),
    ]:
        await record_audit(
            db_session,
            actor=staff,
            action=AuditAction.SETTINGS_UPDATED,
            target_type=AuditTarget.SYSTEM_SETTINGS,
            target_id=1,
            before={"opening_time": before[0], "closing_time": before[1]},
            after={"opening_time": after[0], "closing_time": after[1]},
            extra={"effective_at": effective},
        )

    used: set[tuple[int, datetime, object]] = set()
    for venue in venues:
        for day in days_between(FIRST, LAST):
            for start_h in (9, 14):
                if rng.random() < 0.35:
                    start = at(day, start_h, rng.choice((0, 30)))
                    await make_block(
                        db_session, venue, start, start + timedelta(minutes=rng.choice((60, 90)))
                    )
            for _ in range(rng.randint(0, 6)):
                start = at(day, rng.randint(6, 21), rng.choice((0, 30)))
                end = start + timedelta(minutes=rng.choice((30, 60, 90)))
                free = [u for u in students if (venue.id, start, u.id) not in used]
                status = rng.choice(
                    [BookingStatus.CONFIRMED] * 4 + [BookingStatus.CANCELLED_BY_USER]
                )
                try:
                    await make_booking(db_session, free[0], venue, start, end=end, status=status)
                except ValueError:  # every spot of the slot is taken: skip this draw
                    continue
                used.add((venue.id, start, free[0].id))

    timeline = build_timeline(settings, await repo.schedule_audit_details(db_session))
    got = await repo.court_utilization(
        db_session,
        FIRST,
        LAST,
        [(s, u, h.opening, h.closing) for s, u, h in timeline.periods()],
    )

    for venue in venues:
        bookings = [
            (to_ist(b.start_time), to_ist(b.end_time))
            for b in (
                await db_session.execute(
                    select(Booking).where(
                        Booking.venue_id == venue.id, Booking.status == BookingStatus.CONFIRMED
                    )
                )
            ).scalars()
        ]
        blocks = [
            (to_ist(b.start_time), to_ist(b.end_time))
            for b in (
                await db_session.execute(select(AdminBlock).where(AdminBlock.venue_id == venue.id))
            ).scalars()
        ]
        expected = court_minutes(
            days=days_between(FIRST, LAST),
            capacity=venue.capacity,
            timeline=timeline,
            bookings=bookings,
            blocks=blocks,
        )
        assert got[venue.id].booked == pytest.approx(expected.booked * 60)
        assert got[venue.id].available == pytest.approx(expected.available * 60)
        assert expected.available > 0 and expected.booked > 0


async def test_the_statement_runs_without_jit(db_session: AsyncSession) -> None:
    """The planner multiplies venues x days x ``jsonb_array_elements`` (100 rows by default).
    ``venues`` is a tiny table autovacuum never ANALYZEs, so for a year the estimate reaches tens
    of millions of rows and PostgreSQL 16 (``jit = on`` by default, LLVM in postgres:16-alpine)
    spent 5-12 s JIT-compiling a statement that runs in ~20 ms. It must run with JIT off, and the
    setting must come back for the rest of the transaction."""
    await db_session.execute(text("SET LOCAL jit = on"))
    statements: list[str] = []

    def capture(
        conn: Any, cursor: Any, statement: str, params: Any, context: Any, many: bool
    ) -> None:
        statements.append(" ".join(statement.split()))

    connection = (await db_session.connection()).sync_connection
    assert connection is not None
    event.listen(connection, "before_cursor_execute", capture)
    try:
        await repo.court_utilization(
            db_session, date(2025, 12, 16), date(2026, 12, 15), [(None, None, time(8), time(21))]
        )
    finally:
        event.remove(connection, "before_cursor_execute", capture)

    main = next(n for n, sql in enumerate(statements) if sql.startswith("WITH days AS"))
    assert main > 0 and statements[main - 1] == "SET LOCAL jit = off"
    jit, default = (
        await db_session.execute(
            text("SELECT setting, reset_val FROM pg_settings WHERE name = 'jit'")
        )
    ).one()
    assert jit == default
