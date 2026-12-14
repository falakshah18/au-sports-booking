"""The migration that adds ``anonymise_student_identity()`` (#151, G29/G36), with data.

upgrade -> downgrade -> upgrade on a populated database. The revision is found by its file name,
not its number (numbers are re-chained when PRs merge). Every test leaves the shared test
database at head, whatever happens.
"""

import asyncio
import json
from typing import Any

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

FILE_SUFFIX = "_anonymise_student_identity.py"
INSUFFICIENT_PRIVILEGE = "42501"


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


def _revisions(cfg: Config) -> tuple[str, str]:
    """(this migration's id, the id before it)."""
    script = ScriptDirectory.from_config(cfg)
    [revision] = [
        r for r in script.walk_revisions() if r.path.replace("\\", "/").endswith(FILE_SUFFIX)
    ]
    assert isinstance(revision.down_revision, str)
    return revision.revision, revision.down_revision


async def _fetch(engine: AsyncEngine, sql: str, params: dict[str, Any] | None = None) -> list[Any]:
    """Run ``sql`` in its own committed transaction and return its rows."""
    async with engine.begin() as conn:
        return list((await conn.execute(text(sql), params or {})).all())


async def _sqlstate(engine: AsyncEngine, sql: str, params: dict[str, Any]) -> str | None:
    async with engine.connect() as conn:
        try:
            await conn.execute(text(sql), params)
        except DBAPIError as exc:
            return str(getattr(exc.orig, "sqlstate", "unknown"))
        finally:
            await conn.rollback()
    return None


async def _function_exists(engine: AsyncEngine) -> bool:
    rows = await _fetch(
        engine, "SELECT 1 FROM pg_proc WHERE proname = 'anonymise_student_identity'"
    )
    return bool(rows)


async def test_upgrade_downgrade_upgrade_keeps_the_rows_and_the_append_only_rule(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    cfg = _config(engine)
    revision, before = _revisions(cfg)
    try:
        await asyncio.to_thread(command.downgrade, cfg, before)
        assert not await _function_exists(engine)
        [(user_id,)] = await _fetch(
            engine,
            "INSERT INTO users (email, full_name, role, verification_status) VALUES "
            "('mig.student@ahduni.edu.in', 'Mig Student', 'student', 'EXPIRED') RETURNING id",
        )
        [(row_id,)] = await _fetch(
            engine,
            "INSERT INTO audit_logs (action_type, target_type, target_id, details) VALUES "
            "('STAFF_ADDED', 'user', :t, CAST(:d AS jsonb)) RETURNING id",
            {"t": str(user_id), "d": json.dumps({"after": {"email": "mig.student@ahduni.edu.in"}})},
        )
        update = "UPDATE audit_logs SET details = '{}' WHERE id = :id"

        await asyncio.to_thread(command.upgrade, cfg, revision)
        assert await _function_exists(engine)
        assert await _sqlstate(engine, update, {"id": row_id}) == INSUFFICIENT_PRIVILEGE

        await asyncio.to_thread(command.downgrade, cfg, before)
        assert not await _function_exists(engine)
        # 0008's trigger function is back: no switch opens it.
        switched = "SET LOCAL au_sports.audit_scrub = 'on'"
        async with engine.connect() as conn:
            await conn.execute(text(switched))
            try:
                await conn.execute(text(update), {"id": row_id})
            except DBAPIError as exc:
                state = getattr(exc.orig, "sqlstate", None)
            else:
                state = None
            await conn.rollback()
        assert state == INSUFFICIENT_PRIVILEGE

        await asyncio.to_thread(command.upgrade, cfg, revision)
        [(changed,)] = await _fetch(
            engine, "SELECT anonymise_student_identity(:id)", {"id": user_id}
        )
        assert changed == 1
        [(details,)] = await _fetch(
            engine, "SELECT details FROM audit_logs WHERE id = :id", {"id": row_id}
        )
        assert details == {"after": {}}
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")
