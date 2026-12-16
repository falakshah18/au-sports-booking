"""Migration 0024 (16 Dec 2026 decision, #89): courts close at 21:00 by default, not 20:00.

The upgrade moves the ``closing_time`` server default to 21:00 and moves the existing row to 21:00
only while it still holds the old default and no Super admin has ever saved Booking rules
(``updated_by IS NULL``). Hours a Super admin chose are never overwritten. The downgrade undoes
both the same careful way. Every test leaves the shared test database at head.
"""

import asyncio
import uuid
from datetime import time
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

REVISION = "0024"
HOURS = "SELECT to_char(opening_time, 'HH24:MI') || '-' || to_char(closing_time, 'HH24:MI') "
HOURS_OF_ROW = HOURS + "FROM system_settings WHERE id = 1"
STAFF = (
    "INSERT INTO users (email, full_name, role, verification_status) "
    "VALUES (:email, 'Sonia Mehta', 'super_admin', 'APPROVED') RETURNING id"
)


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


async def _migrate(engine: AsyncEngine, action: str, target: str) -> None:
    await asyncio.to_thread(getattr(command, action), _config(engine), target)


async def _scalar(engine: AsyncEngine, sql: str, **params: Any) -> Any:
    async with engine.begin() as conn:
        result = await conn.execute(text(sql), params)
        return result.scalar() if result.returns_rows else None


def _before(engine: AsyncEngine) -> str:
    before = ScriptDirectory.from_config(_config(engine)).get_revision(REVISION).down_revision
    assert isinstance(before, str)
    return before


async def _default_row_hours(engine: AsyncEngine) -> str:
    """The hours ``INSERT ... (id) VALUES (1)`` gets now (the row is put back afterwards)."""
    async with engine.connect() as conn:
        transaction = await conn.begin()
        await conn.execute(text("DELETE FROM system_settings"))
        await conn.execute(text("INSERT INTO system_settings (id) VALUES (1)"))
        hours = (await conn.execute(text(HOURS_OF_ROW))).scalar()
        await transaction.rollback()
    assert isinstance(hours, str)
    return hours


async def _round_trip(
    engine: AsyncEngine, row_sql: str, **params: Any
) -> tuple[str | None, str | None, str | None]:
    """Insert the row at 0023, then upgrade, downgrade and upgrade: the row's hours after each."""
    before = _before(engine)
    try:
        await _migrate(engine, "downgrade", before)
        await _scalar(engine, row_sql, **params)
        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _scalar(engine, HOURS_OF_ROW)
        await _migrate(engine, "downgrade", before)
        downgraded = await _scalar(engine, HOURS_OF_ROW)
        await _migrate(engine, "upgrade", REVISION)
        again = await _scalar(engine, HOURS_OF_ROW)
    finally:
        await _migrate(engine, "upgrade", "head")
    return upgraded, downgraded, again


async def test_the_server_default_moves_to_21_00_and_back(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    before = _before(engine)
    try:
        await _migrate(engine, "downgrade", before)
        old = await _default_row_hours(engine)
        await _migrate(engine, "upgrade", REVISION)
        new = await _default_row_hours(engine)
        await _migrate(engine, "downgrade", before)
        restored = await _default_row_hours(engine)
    finally:
        await _migrate(engine, "upgrade", "head")
    assert (old, new, restored) == ("08:00-20:00", "08:00-21:00", "08:00-20:00")


async def test_a_row_no_one_has_edited_follows_the_new_default(committed_db: CommittedDb) -> None:
    # The row a fresh install gets (the seed / bootstrap inserts only the id).
    hours = await _round_trip(committed_db.engine, "INSERT INTO system_settings (id) VALUES (1)")
    assert hours == ("08:00-21:00", "08:00-20:00", "08:00-21:00")


async def test_hours_a_super_admin_saved_are_never_overwritten(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    staff = await _scalar(engine, STAFF, email=f"s.{uuid.uuid4().hex[:8]}@ahduni.edu.in")
    # Saved 08:00-20:00 on purpose: stays 20:00 through the upgrade.
    hours = await _round_trip(
        engine, "INSERT INTO system_settings (id, updated_by) VALUES (1, :staff)", staff=staff
    )
    assert hours == ("08:00-20:00", "08:00-20:00", "08:00-20:00")


async def test_a_saved_21_00_is_kept_by_the_downgrade(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    staff = await _scalar(engine, STAFF, email=f"s.{uuid.uuid4().hex[:8]}@ahduni.edu.in")
    hours = await _round_trip(
        engine,
        "INSERT INTO system_settings (id, closing_time, updated_by) VALUES (1, '21:00', :staff)",
        staff=staff,
    )
    assert hours == ("08:00-21:00", "08:00-21:00", "08:00-21:00")


@pytest.mark.parametrize("closing", ["19:30", "20:30", "22:00"])
async def test_other_closing_times_are_left_alone(committed_db: CommittedDb, closing: str) -> None:
    hours = await _round_trip(
        committed_db.engine,
        "INSERT INTO system_settings (id, closing_time) VALUES (1, :closing)",
        closing=time.fromisoformat(closing),
    )
    assert hours == (f"08:00-{closing}",) * 3


async def test_the_downgrade_never_breaks_the_hours_order_check(
    committed_db: CommittedDb,
) -> None:
    # Unedited but opening at 20:30 (inserted by hand): 20:00 would close before it opens.
    hours = await _round_trip(
        committed_db.engine,
        "INSERT INTO system_settings (id, opening_time, closing_time) VALUES (1, '20:30', '21:00')",
    )
    assert hours == ("20:30-21:00",) * 3


async def test_no_settings_row_is_fine(committed_db: CommittedDb) -> None:
    hours = await _round_trip(committed_db.engine, "SELECT 1")
    assert hours == (None, None, None)
    assert await _scalar(committed_db.engine, "SELECT count(*) FROM system_settings") == 0
