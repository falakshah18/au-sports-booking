"""Migration 0026 (``bookings.cancelled_at``) on a populated database.

It adds the nullable ``TIMESTAMPTZ`` ``bookings.cancelled_at`` and
``ck_bookings_cancelled_at_only_when_cancelled``; existing rows keep ``NULL`` (nothing recorded
when they were cancelled). Revision ids are read from the migration module. Every test leaves the
database at head.
"""

import asyncio
import importlib.util
from datetime import datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.time import IST
from app.db.errors import constraint_name
from tests.conftest import BACKEND_DIR, CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

CHECK = "ck_bookings_cancelled_at_only_when_cancelled"


def _migration() -> ModuleType:
    (path,) = (BACKEND_DIR / "alembic" / "versions").glob("*_bookings_cancelled_at.py")
    spec = importlib.util.spec_from_file_location(Path(path).stem, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


MIGRATION = _migration()
REVISION: str = MIGRATION.revision
BEFORE: str = MIGRATION.down_revision


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


async def _migrate(engine: AsyncEngine, action: str, target: str) -> None:
    await asyncio.to_thread(getattr(command, action), _config(engine), target)


async def _execute(engine: AsyncEngine, sql: str, params: dict[str, Any] | None = None) -> None:
    async with engine.begin() as conn:
        await conn.execute(text(sql), params or {})


async def _rows(engine: AsyncEngine, sql: str) -> list[dict[str, Any]]:
    async with engine.connect() as conn:
        return [dict(row) for row in (await conn.execute(text(sql))).mappings()]


def _describe(sync: Connection) -> dict[str, Any]:
    inspector = inspect(sync)
    return {
        "columns": {c["name"]: c for c in inspector.get_columns("bookings")},
        "checks": {str(c["name"]) for c in inspector.get_check_constraints("bookings")},
    }


async def _schema(engine: AsyncEngine) -> dict[str, Any]:
    async with engine.connect() as conn:
        return await conn.run_sync(_describe)


async def _populate(engine: AsyncEngine) -> None:
    """One court, one student: a booking the office cancelled, one they cancelled, one confirmed."""
    await _execute(engine, "INSERT INTO sports (name) VALUES ('Badminton')")
    await _execute(engine, "INSERT INTO venues (sport_id, name) SELECT id, 'Court 1' FROM sports")
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status) "
        "VALUES ('student@ahduni.edu.in', 'student', 'PENDING')",
    )
    rows = (
        (16, "CANCELLED_BY_ADMIN", "Court maintenance"),
        (17, "CANCELLED_BY_USER", None),
        (18, "CONFIRMED", None),
    )
    for hour, status, reason in rows:
        start = datetime(2026, 12, 14, hour, tzinfo=IST)
        await _execute(
            engine,
            "INSERT INTO bookings (user_id, venue_id, sport_id, booking_date, start_time, "
            "end_time, spot_no, status, cancellation_reason) "
            "SELECT u.id, v.id, v.sport_id, DATE '2026-12-14', :start, :end, 1, :status, :reason "
            "FROM users u, venues v",
            {"start": start, "end": start + timedelta(hours=1), "status": status, "reason": reason},
        )


async def test_upgrade_downgrade_upgrade_keeps_rows(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    sql = "SELECT status, cancelled_at FROM bookings ORDER BY start_time"
    try:
        await _migrate(engine, "downgrade", BEFORE)
        old = await _schema(engine)
        await _populate(engine)

        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _rows(engine, sql)
        new = await _schema(engine)
        # The app can now stamp a cancelled row.
        await _execute(
            engine,
            "UPDATE bookings SET cancelled_at = TIMESTAMPTZ '2026-12-14 12:00+05:30' "
            "WHERE status = 'CANCELLED_BY_ADMIN'",
        )

        await _migrate(engine, "downgrade", BEFORE)
        downgraded = await _rows(engine, "SELECT status FROM bookings ORDER BY start_time")
        down = await _schema(engine)

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, sql)
    finally:
        await _migrate(engine, "upgrade", "head")

    assert "cancelled_at" not in old["columns"]
    # Existing rows get NULL, cancelled or not: nothing recorded when they were cancelled.
    assert upgraded == [
        {"status": "CANCELLED_BY_ADMIN", "cancelled_at": None},
        {"status": "CANCELLED_BY_USER", "cancelled_at": None},
        {"status": "CONFIRMED", "cancelled_at": None},
    ]
    column = new["columns"]["cancelled_at"]
    assert column["nullable"] is True
    assert str(column["type"]) == "TIMESTAMP"
    assert column["type"].timezone is True
    assert CHECK in new["checks"]

    # The downgrade drops the column and the CHECK; the bookings stay.
    assert downgraded == [
        {"status": "CANCELLED_BY_ADMIN"},
        {"status": "CANCELLED_BY_USER"},
        {"status": "CONFIRMED"},
    ]
    assert "cancelled_at" not in down["columns"]
    assert down["checks"] == old["checks"]
    # Upgrading again works; the stamp the downgrade dropped is not invented back.
    assert [row["cancelled_at"] for row in again] == [None, None, None]


async def test_a_confirmed_booking_is_refused_a_cancellation_time(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    await _populate(engine)

    with pytest.raises(IntegrityError) as excinfo:
        await _execute(
            engine, "UPDATE bookings SET cancelled_at = now() WHERE status = 'CONFIRMED'"
        )

    assert constraint_name(excinfo.value) == CHECK


async def test_the_migration_follows_the_current_head_chain(committed_db: CommittedDb) -> None:
    script = ScriptDirectory.from_config(_config(committed_db.engine))
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert revision.down_revision == BEFORE
    assert len(script.get_heads()) == 1
