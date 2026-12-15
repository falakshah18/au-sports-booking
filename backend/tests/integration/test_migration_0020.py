"""Migration 0020 (#30): the UNLOGGED ``rate_limit_counters`` table, up, down and up again.

The counters are throwaway (a crash empties an UNLOGGED table, which only resets the counts), so
the downgrade drops the table with whatever it holds and the upgrade starts empty. Every test
leaves the shared test database at head, whatever happens.
"""

import asyncio
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

REVISION = "0020"
PERSISTENCE = (
    "SELECT relpersistence::text FROM pg_class "
    "WHERE oid = to_regclass('public.rate_limit_counters')"
)
INSERT = (
    "INSERT INTO rate_limit_counters (key, window_start, count) "
    "VALUES (:key, TIMESTAMPTZ '2026-12-14 10:00:00+05:30', :count)"
)


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


async def _migrate(engine: AsyncEngine, action: str, target: str) -> None:
    await asyncio.to_thread(getattr(command, action), _config(engine), target)


async def _scalar(engine: AsyncEngine, sql: str) -> Any:
    async with engine.connect() as conn:
        return (await conn.execute(text(sql))).scalar()


async def _execute(engine: AsyncEngine, sql: str, **params: Any) -> None:
    async with engine.begin() as conn:
        await conn.execute(text(sql), params)


async def test_upgrade_downgrade_upgrade_with_counters_in_the_table(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    before = ScriptDirectory.from_config(_config(engine)).get_revision(REVISION).down_revision
    assert isinstance(before, str)
    try:
        await _migrate(engine, "downgrade", before)
        absent = await _scalar(engine, PERSISTENCE)

        await _migrate(engine, "upgrade", REVISION)
        persistence = await _scalar(engine, PERSISTENCE)
        await _execute(engine, INSERT, key="booking_create:u", count=3)

        await _migrate(engine, "downgrade", before)
        dropped = await _scalar(engine, PERSISTENCE)

        await _migrate(engine, "upgrade", REVISION)
        rows_again = await _scalar(engine, "SELECT count(*) FROM rate_limit_counters")
    finally:
        await _migrate(engine, "upgrade", "head")

    assert absent is None
    assert persistence == "u"  # UNLOGGED: no WAL for a hot, throwaway table
    assert dropped is None
    assert rows_again == 0


async def test_one_row_per_key_and_window(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    await _execute(engine, INSERT, key="k", count=1)
    with pytest.raises(IntegrityError):
        await _execute(engine, INSERT, key="k", count=2)
    with pytest.raises(IntegrityError):
        await _execute(engine, INSERT, key="k2", count=None)
