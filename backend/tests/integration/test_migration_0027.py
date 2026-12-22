"""Migration 0027 (``privacy_versions``) on a populated database (21 Dec 2026).

It creates the empty ``privacy_versions`` table (no seed row: the app shows its built-in notice
until the first publication). The downgrade drops it, so published text is lost and the built-in
notice shows again; the users it pointed at stay. Revision ids are read from the migration module.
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

TABLE = "privacy_versions"
STAFF = "sonia@ahduni.edu.in"


def _migration() -> ModuleType:
    (path,) = (BACKEND_DIR / "alembic" / "versions").glob("*_privacy_versions.py")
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


def _tables(sync: Connection) -> set[str]:
    return set(inspect(sync).get_table_names())


async def _table_names(engine: AsyncEngine) -> set[str]:
    async with engine.connect() as conn:
        return await conn.run_sync(_tables)


async def _add_staff(engine: AsyncEngine) -> None:
    await _execute(
        engine,
        "INSERT INTO users (email, full_name, role, verification_status) "
        "VALUES (:email, 'Sonia Mehta', 'super_admin', 'APPROVED')",
        {"email": STAFF},
    )


async def _publish_row(engine: AsyncEngine, version: str, body: str) -> None:
    await _execute(
        engine,
        "INSERT INTO privacy_versions (version, body, published_by) "
        "SELECT :version, :body, id FROM users WHERE email = :email",
        {"version": version, "body": body, "email": STAFF},
    )


async def test_upgrade_downgrade_upgrade(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        before = await _table_names(engine)
        await _add_staff(engine)

        await _migrate(engine, "upgrade", REVISION)
        after_upgrade = await _table_names(engine)
        empty_on_upgrade = await _rows(engine, f"SELECT * FROM {TABLE}")  # noqa: S608
        await _publish_row(engine, "2026-12-22", "## Who we are\nThe Sports Office.")
        published = await _rows(
            engine, "SELECT version, body, published_at IS NOT NULL AS dated FROM privacy_versions"
        )

        await _migrate(engine, "downgrade", BEFORE)
        after_downgrade = await _table_names(engine)
        users_kept = await _rows(engine, "SELECT email FROM users")

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, f"SELECT * FROM {TABLE}")  # noqa: S608
    finally:
        await _migrate(engine, "upgrade", "head")

    assert TABLE not in before
    assert TABLE in after_upgrade
    # No seed row: the built-in notice shows until the first publication.
    assert empty_on_upgrade == []
    assert published == [
        {"version": "2026-12-22", "body": "## Who we are\nThe Sports Office.", "dated": True}
    ]
    # The downgrade drops the table and nothing else.
    assert TABLE not in after_downgrade
    assert after_downgrade == before
    assert users_kept == [{"email": STAFF}]
    # Upgrading again starts empty: the dropped text is not invented back.
    assert again == []


async def test_the_constraints_hold_after_the_upgrade(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    await _add_staff(engine)
    await _publish_row(engine, "2026-12-22", "Text.")

    with pytest.raises(IntegrityError) as blank:
        await _publish_row(engine, "2026-12-23", "   ")
    with pytest.raises(IntegrityError) as repeated:
        await _publish_row(engine, "2026-12-22", "Other text.")
    await _execute(engine, "DELETE FROM users WHERE email = :email", {"email": STAFF})
    kept = await _rows(engine, "SELECT version, published_by FROM privacy_versions")

    assert constraint_name(blank.value) == "ck_privacy_versions_body_not_empty"
    assert constraint_name(repeated.value) == "uq_privacy_versions_version"
    # SET NULL: removing the publisher keeps the published version.
    assert kept == [{"version": "2026-12-22", "published_by": None}]


async def test_the_migration_follows_0026_in_a_single_head_chain(
    committed_db: CommittedDb,
) -> None:
    script = ScriptDirectory.from_config(_config(committed_db.engine))
    revision = script.get_revision(REVISION)
    assert revision is not None
    assert (REVISION, BEFORE) == ("0027", "0026")
    # 0028 (privacy acceptance) follows it; there is still one head.
    assert len(script.get_heads()) == 1
