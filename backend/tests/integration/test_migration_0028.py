"""Migration 0028 (``users.privacy_accepted_at`` / ``users.privacy_version``) on a populated
database (22 Dec 2026).

It adds the two columns, NULL for every existing row (so everyone agrees to the privacy notice
once at their next visit), and the check that they are written together. The downgrade drops them
and keeps every user and their terms acceptance. Revision ids are read from the migration module.
Every test leaves the database at head.
"""

import asyncio
import importlib.util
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

from app.db.errors import constraint_name
from tests.conftest import BACKEND_DIR, CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

STUDENT = "asha@ahduni.edu.in"
COLUMNS = {"privacy_accepted_at", "privacy_version"}


def _migration() -> ModuleType:
    (path,) = (BACKEND_DIR / "alembic" / "versions").glob("*_users_privacy_acceptance.py")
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


def _columns(sync: Connection) -> set[str]:
    return {column["name"] for column in inspect(sync).get_columns("users")}


async def _user_columns(engine: AsyncEngine) -> set[str]:
    async with engine.connect() as conn:
        return await conn.run_sync(_columns)


async def _add_student(engine: AsyncEngine) -> None:
    await _execute(
        engine,
        "INSERT INTO users (email, full_name, role, verification_status, terms_accepted_at, "
        "terms_version) VALUES (:email, 'Asha Rao', 'student', 'PENDING', now(), '2026-12-21')",
        {"email": STUDENT},
    )


async def test_upgrade_downgrade_upgrade(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        before = await _user_columns(engine)
        await _add_student(engine)

        await _migrate(engine, "upgrade", REVISION)
        after_upgrade = await _user_columns(engine)
        on_upgrade = await _rows(
            engine,
            "SELECT terms_version, privacy_accepted_at, privacy_version FROM users",
        )
        await _execute(
            engine,
            "UPDATE users SET privacy_accepted_at = now(), privacy_version = '2026-12-22'",
        )

        await _migrate(engine, "downgrade", BEFORE)
        after_downgrade = await _user_columns(engine)
        kept = await _rows(engine, "SELECT email, terms_version FROM users")

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, "SELECT privacy_accepted_at, privacy_version FROM users")
    finally:
        await _migrate(engine, "upgrade", "head")

    assert not COLUMNS & before
    assert after_upgrade - before == COLUMNS
    # Nobody is taken to have agreed: the terms acceptance stays, the privacy one starts NULL.
    assert on_upgrade == [
        {"terms_version": "2026-12-21", "privacy_accepted_at": None, "privacy_version": None}
    ]
    assert after_downgrade == before
    assert kept == [{"email": STUDENT, "terms_version": "2026-12-21"}]
    # Upgrading again does not invent the dropped agreement back.
    assert again == [{"privacy_accepted_at": None, "privacy_version": None}]


@pytest.mark.parametrize(
    "assignment",
    [
        "privacy_accepted_at = now()",
        "privacy_version = '2026-12-22'",
    ],
    ids=["time-without-version", "version-without-time"],
)
async def test_the_time_and_version_are_written_together(
    committed_db: CommittedDb, assignment: str
) -> None:
    engine = committed_db.engine
    await _add_student(engine)

    with pytest.raises(IntegrityError) as half:
        await _execute(engine, f"UPDATE users SET {assignment}")  # noqa: S608

    assert constraint_name(half.value) == "ck_users_privacy_accepted_together"


async def test_a_version_longer_than_the_column_is_refused(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    await _add_student(engine)

    with pytest.raises(Exception, match="too long"):
        await _execute(
            engine,
            "UPDATE users SET privacy_accepted_at = now(), privacy_version = :v",
            {"v": "x" * 21},
        )


async def test_the_migration_follows_0027_and_is_the_single_head(
    committed_db: CommittedDb,
) -> None:
    script = ScriptDirectory.from_config(_config(committed_db.engine))
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert (REVISION, BEFORE) == ("0028", "0027")
    assert script.get_heads() == [REVISION]
