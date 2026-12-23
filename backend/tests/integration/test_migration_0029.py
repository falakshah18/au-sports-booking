"""Migration 0029 (``bookings.player_count``) on a populated database.

Adds the nullable ``player_count`` integer column and ``ck_bookings_player_count_min``
check constraint (`player_count IS NULL OR player_count >= 1`) to ``bookings``.
Existing rows stay ``NULL`` on upgrade; downgrade drops the constraint and column.
Every test leaves the database at head.
"""

import asyncio
import importlib.util
from datetime import datetime, timedelta
from pathlib import Path
from types import ModuleType
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.errors import constraint_name
from tests.conftest import BACKEND_DIR, CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

IST = ZoneInfo("Asia/Kolkata")


def _migration() -> ModuleType:
    (path,) = (BACKEND_DIR / "alembic" / "versions").glob("*_bookings_player_count.py")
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
    await _execute(engine, "INSERT INTO sports (name) VALUES ('Badminton')")
    await _execute(engine, "INSERT INTO venues (sport_id, name) SELECT id, 'Court 1' FROM sports")
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status) "
        "VALUES ('student@ahduni.edu.in', 'student', 'PENDING')",
    )
    start = datetime(2026, 12, 14, 18, tzinfo=IST)
    await _execute(
        engine,
        "INSERT INTO bookings (user_id, venue_id, sport_id, booking_date, start_time, "
        "end_time, spot_no, status) "
        "SELECT u.id, v.id, v.sport_id, DATE '2026-12-14', :start, :end, 1, 'CONFIRMED' "
        "FROM users u, venues v",
        {"start": start, "end": start + timedelta(hours=1)},
    )


async def test_upgrade_downgrade_upgrade_keeps_rows(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        old = await _schema(engine)
        await _populate(engine)

        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _rows(engine, "SELECT status, player_count FROM bookings")
        new = await _schema(engine)
        await _execute(engine, "UPDATE bookings SET player_count = 4")

        await _migrate(engine, "downgrade", BEFORE)
        downgraded = await _rows(engine, "SELECT status FROM bookings")
        down = await _schema(engine)

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, "SELECT status, player_count FROM bookings")
    finally:
        await _migrate(engine, "upgrade", "head")

    assert "player_count" not in old["columns"]
    assert "ck_bookings_player_count_min" not in old["checks"]
    assert upgraded == [{"status": "CONFIRMED", "player_count": None}]
    assert new["columns"]["player_count"]["nullable"] is True
    assert "ck_bookings_player_count_min" in new["checks"]
    assert downgraded == [{"status": "CONFIRMED"}]
    assert "player_count" not in down["columns"]
    assert "ck_bookings_player_count_min" not in down["checks"]
    assert again == [{"status": "CONFIRMED", "player_count": None}]


@pytest.mark.parametrize("bad_count", [0, -1])
async def test_player_count_below_one_is_rejected(
    committed_db: CommittedDb, bad_count: int
) -> None:
    engine = committed_db.engine
    await _populate(engine)

    with pytest.raises(IntegrityError) as exc:
        await _execute(
            engine,
            "UPDATE bookings SET player_count = :count",
            {"count": bad_count},
        )

    assert constraint_name(exc.value) == "ck_bookings_player_count_min"


async def test_the_migration_follows_0028_and_is_the_single_head(
    committed_db: CommittedDb,
) -> None:
    script = ScriptDirectory.from_config(_config(committed_db.engine))
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert (REVISION, BEFORE) == ("0029", "0028")
    assert script.get_heads() == [REVISION]
