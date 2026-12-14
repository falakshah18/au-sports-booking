"""The G39 migration (``*_bookings_cancelled_by_block.py``) on a populated database.

It adds the nullable ``bookings.cancelled_by_block_id`` (FK to ``admin_blocks``, ``ON DELETE SET
NULL``) with its partial index and ``ck_bookings_block_cancel_is_admin_cancel``, and caps block
reasons at 120 characters (H22, ``ck_admin_blocks_reason_max_length``), first shortening any
longer stored reason. Revision ids are read from the migration module, never written here, so the
file can be renumbered without touching this test. Every test leaves the database at head.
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

LINK_CHECK = "ck_bookings_block_cancel_is_admin_cancel"
REASON_CHECK = "ck_admin_blocks_reason_max_length"
FK = "fk_bookings_cancelled_by_block_id_admin_blocks"
INDEX = "idx_bookings_cancelled_by_block"
LONG_REASON = "  Inter-college tournament " + "x" * 120


def _migration() -> ModuleType:
    (path,) = (BACKEND_DIR / "alembic" / "versions").glob("*_bookings_cancelled_by_block.py")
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
        "fks": {str(fk["name"]): fk for fk in inspector.get_foreign_keys("bookings")},
        "indexes": {str(i["name"]): i for i in inspector.get_indexes("bookings")},
        "booking_checks": {str(c["name"]) for c in inspector.get_check_constraints("bookings")},
        "block_checks": {str(c["name"]) for c in inspector.get_check_constraints("admin_blocks")},
    }


async def _schema(engine: AsyncEngine) -> dict[str, Any]:
    async with engine.connect() as conn:
        return await conn.run_sync(_describe)


async def _populate_before(engine: AsyncEngine) -> None:
    """A court with a block (one reason too long for H22), a booking it cancelled under #58's
    reason matching, and a confirmed booking elsewhere in the day."""
    await _execute(engine, "INSERT INTO sports (name) VALUES ('Badminton')")
    await _execute(engine, "INSERT INTO venues (sport_id, name) SELECT id, 'Court 1' FROM sports")
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status) VALUES "
        "('admin@ahduni.edu.in', 'super_admin', 'APPROVED'), "
        "('student@ahduni.edu.in', 'student', 'PENDING')",
    )
    await _execute(
        engine,
        "INSERT INTO admin_blocks (venue_id, block_date, start_time, end_time, reason, created_by) "
        "SELECT v.id, DATE '2026-12-14', TIMESTAMPTZ '2026-12-14 16:00+05:30', "
        "TIMESTAMPTZ '2026-12-14 17:00+05:30', :reason, u.id "
        "FROM venues v, users u WHERE u.role = 'super_admin'",
        {"reason": LONG_REASON},
    )
    for hour, status, reason in ((16, "CANCELLED_BY_ADMIN", LONG_REASON), (18, "CONFIRMED", None)):
        start = datetime(2026, 12, 14, hour, tzinfo=IST)
        await _execute(
            engine,
            "INSERT INTO bookings (user_id, venue_id, sport_id, booking_date, start_time, "
            "end_time, spot_no, status, cancellation_reason) "
            "SELECT u.id, v.id, v.sport_id, DATE '2026-12-14', :start, :end, 1, :status, :reason "
            "FROM users u, venues v WHERE u.role = 'student'",
            {"start": start, "end": start + timedelta(hours=1), "status": status, "reason": reason},
        )


async def test_upgrade_downgrade_upgrade_keeps_rows(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    bookings_sql = "SELECT status, cancelled_by_block_id FROM bookings ORDER BY start_time"
    try:
        await _migrate(engine, "downgrade", BEFORE)
        old = await _schema(engine)
        await _populate_before(engine)

        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _rows(engine, bookings_sql)
        reasons = await _rows(engine, "SELECT reason FROM admin_blocks")
        new = await _schema(engine)
        # The link can now be stored (preemption sets it); then the block is deleted.
        await _execute(
            engine,
            "UPDATE bookings SET cancelled_by_block_id = (SELECT id FROM admin_blocks) "
            "WHERE status = 'CANCELLED_BY_ADMIN'",
        )
        linked = await _rows(engine, bookings_sql)

        await _migrate(engine, "downgrade", BEFORE)
        downgraded = await _rows(engine, "SELECT status FROM bookings ORDER BY start_time")
        down = await _schema(engine)

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, bookings_sql)
        await _execute(engine, "DELETE FROM admin_blocks")
        after_delete = await _rows(engine, "SELECT status FROM bookings ORDER BY start_time")
    finally:
        await _migrate(engine, "upgrade", "head")

    assert "cancelled_by_block_id" not in old["columns"]

    # Existing bookings get NULL: nothing recorded which block cancelled them before G39.
    assert upgraded == [
        {"status": "CANCELLED_BY_ADMIN", "cancelled_by_block_id": None},
        {"status": "CONFIRMED", "cancelled_by_block_id": None},
    ]
    column = new["columns"]["cancelled_by_block_id"]
    assert column["nullable"] is True
    assert str(column["type"]) == "UUID"
    fk = new["fks"][FK]
    assert fk["referred_table"] == "admin_blocks"
    assert fk["constrained_columns"] == ["cancelled_by_block_id"]
    assert fk["options"].get("ondelete") == "SET NULL"
    assert new["indexes"][INDEX]["column_names"] == ["cancelled_by_block_id"]
    assert LINK_CHECK in new["booking_checks"]
    assert REASON_CHECK in new["block_checks"]
    # The too-long reason was shortened to 120 characters, outer spaces trimmed first.
    assert reasons == [{"reason": LONG_REASON.strip()[:120]}]
    assert linked[0]["cancelled_by_block_id"] is not None

    # The downgrade drops the column, its FK, index and CHECK and the reason cap; rows stay.
    assert downgraded == [{"status": "CANCELLED_BY_ADMIN"}, {"status": "CONFIRMED"}]
    assert "cancelled_by_block_id" not in down["columns"]
    assert FK not in down["fks"]
    assert INDEX not in down["indexes"]
    assert down["booking_checks"] == old["booking_checks"]
    assert down["block_checks"] == old["block_checks"]

    # Upgrading again works; the link removed by the downgrade is not invented back.
    assert [row["cancelled_by_block_id"] for row in again] == [None, None]
    # Deleting a block never restores the bookings it cancelled.
    assert after_delete == [{"status": "CANCELLED_BY_ADMIN"}, {"status": "CONFIRMED"}]


async def test_the_migration_follows_the_current_head_chain(committed_db: CommittedDb) -> None:
    """One head: the database is at head after the suite's upgrade, and this file is on the
    chain (its ``down_revision`` is the revision before it)."""
    script = ScriptDirectory.from_config(_config(committed_db.engine))
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert revision.down_revision == BEFORE
    assert len(script.get_heads()) == 1


async def test_after_upgrade_a_long_block_reason_is_refused(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    await _populate_short_block(engine)

    with pytest.raises(IntegrityError) as excinfo:
        await _execute(engine, "UPDATE admin_blocks SET reason = repeat('é', 121)")

    assert constraint_name(excinfo.value) == REASON_CHECK
    await _execute(engine, "UPDATE admin_blocks SET reason = repeat('é', 120)")


async def _populate_short_block(engine: AsyncEngine) -> None:
    await _execute(engine, "INSERT INTO sports (name) VALUES ('Squash')")
    await _execute(engine, "INSERT INTO venues (sport_id, name) SELECT id, 'Court A' FROM sports")
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status) "
        "VALUES ('boss@ahduni.edu.in', 'super_admin', 'APPROVED')",
    )
    await _execute(
        engine,
        "INSERT INTO admin_blocks (venue_id, block_date, start_time, end_time, reason, created_by) "
        "SELECT v.id, DATE '2026-12-14', TIMESTAMPTZ '2026-12-14 09:00+05:30', "
        "TIMESTAMPTZ '2026-12-14 10:00+05:30', 'WSP', u.id FROM venues v, users u",
    )
