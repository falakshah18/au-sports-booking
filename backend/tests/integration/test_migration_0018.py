"""Migration 0018 (decision H16, 14 Dec 2026) on a populated database: up -> down -> up.

0018 adds ``users.allow_reupload`` (``BOOLEAN NOT NULL DEFAULT true``): whether a ``REVOKED``
student may send new photos. Every existing row gets ``true``, so a student rejected before the
decision can still re-upload as before. Every test leaves the shared test database at head.
"""

import asyncio
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

REVISION = "0018"


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


async def _migrate(engine: AsyncEngine, action: str, target: str) -> None:
    await asyncio.to_thread(getattr(command, action), _config(engine), target)


async def _revision(engine: AsyncEngine) -> str | None:
    async with engine.connect() as conn:
        return await conn.run_sync(
            lambda sync: MigrationContext.configure(sync).get_current_revision()
        )


async def _execute(engine: AsyncEngine, sql: str, params: dict[str, Any] | None = None) -> None:
    async with engine.begin() as conn:
        await conn.execute(text(sql), params or {})


async def _rows(engine: AsyncEngine, sql: str) -> list[dict[str, Any]]:
    async with engine.connect() as conn:
        return [dict(row) for row in (await conn.execute(text(sql))).mappings()]


def _columns(sync: Connection) -> dict[str, Any]:
    return {column["name"]: column for column in inspect(sync).get_columns("users")}


async def _users_columns(engine: AsyncEngine) -> dict[str, Any]:
    async with engine.connect() as conn:
        return await conn.run_sync(_columns)


def _before() -> str:
    """The revision 0018 follows (re-chained when other migrations merge first)."""
    script = ScriptDirectory.from_config(make_alembic_config("postgresql+asyncpg://unused/x_test"))
    revision = script.get_revision(REVISION)
    assert revision is not None and isinstance(revision.down_revision, str)
    return revision.down_revision


async def test_upgrade_downgrade_upgrade_keeps_every_row(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    before = _before()
    try:
        await _migrate(engine, "downgrade", before)
        old_columns = await _users_columns(engine)
        await _execute(
            engine,
            "INSERT INTO users (email, role, verification_status, rejection_code, "
            "rejection_message) VALUES "
            "('rejected@ahduni.edu.in', 'student', 'REVOKED', 'OTHER', 'Please retake it.'), "
            "('waiting@ahduni.edu.in', 'student', 'PENDING', NULL, NULL), "
            "('staff@ahduni.edu.in', 'view_only', 'APPROVED', NULL, NULL)",
        )

        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _rows(
            engine, "SELECT email, verification_status, allow_reupload FROM users ORDER BY email"
        )
        columns = await _users_columns(engine)
        await _execute(
            engine,
            "UPDATE users SET allow_reupload = false WHERE email = 'rejected@ahduni.edu.in'",
        )
        await _execute(
            engine,
            "INSERT INTO users (email, role, verification_status) "
            "VALUES ('new@ahduni.edu.in', 'student', 'PENDING')",
        )
        new_row = await _rows(
            engine, "SELECT allow_reupload FROM users WHERE email = 'new@ahduni.edu.in'"
        )

        await _migrate(engine, "downgrade", before)
        downgraded = await _rows(
            engine, "SELECT email, verification_status, rejection_message FROM users ORDER BY email"
        )
        downgraded_columns = await _users_columns(engine)

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, "SELECT email, allow_reupload FROM users ORDER BY email")
    finally:
        await _migrate(engine, "upgrade", "head")

    assert "allow_reupload" not in old_columns
    # Existing rows, including a rejection from before the decision, may still re-upload.
    assert [row["allow_reupload"] for row in upgraded] == [True, True, True]
    column = columns["allow_reupload"]
    assert column["nullable"] is False
    assert str(column["type"]) == "BOOLEAN"
    assert "true" in str(column["default"]).lower()
    assert new_row == [{"allow_reupload": True}]

    # The downgrade drops only the column (the choice is lost) and keeps every row.
    assert [row["email"] for row in downgraded] == [
        "new@ahduni.edu.in",
        "rejected@ahduni.edu.in",
        "staff@ahduni.edu.in",
        "waiting@ahduni.edu.in",
    ]
    assert downgraded[1]["rejection_message"] == "Please retake it."
    assert "allow_reupload" not in downgraded_columns
    assert set(downgraded_columns) == set(old_columns)

    # Upgrading again gives everyone the default back; the dropped false is not invented back.
    assert [row["allow_reupload"] for row in again] == [True, True, True, True]


async def test_the_database_is_at_the_single_head(committed_db: CommittedDb) -> None:
    script = ScriptDirectory.from_config(make_alembic_config("postgresql+asyncpg://unused/x_test"))
    assert len(script.get_heads()) == 1
    assert await _revision(committed_db.engine) == script.get_current_head()


async def test_after_0018_the_column_refuses_null(committed_db: CommittedDb) -> None:
    engine = committed_db.engine

    with pytest.raises(IntegrityError) as excinfo:
        await _execute(
            engine,
            "INSERT INTO users (email, role, verification_status, allow_reupload) "
            "VALUES ('null@ahduni.edu.in', 'student', 'PENDING', NULL)",
        )

    assert getattr(excinfo.value.orig, "sqlstate", None) == "23502"
