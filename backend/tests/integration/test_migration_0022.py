"""Migration 0022 (#146, decision G32): ``audit_logs.actor_role``, up, down and up again with rows.

The column is nullable and never backfilled: rows written before it stay NULL (the Activity log
shows the actor's current role for them). ``ck_audit_logs_actor_role_needs_actor`` keeps a role
off system rows. The downgrade drops the column (DDL, so the append-only row trigger does not
fire). Every test leaves the shared test database at head.
"""

import asyncio
import uuid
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

REVISION = "0022"
COLUMN = (
    "SELECT data_type || ':' || character_maximum_length || ':' || is_nullable "
    "FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'audit_logs' AND column_name = 'actor_role'"
)
CHECK = (
    "SELECT pg_get_constraintdef(oid) FROM pg_constraint "
    "WHERE conname = 'ck_audit_logs_actor_role_needs_actor'"
)
STAFF = (
    "INSERT INTO users (email, full_name, role, verification_status) "
    "VALUES (:email, 'Sonia Mehta', 'super_admin', 'APPROVED') RETURNING id"
)
OLD_ROW = (
    "INSERT INTO audit_logs (actor_id, action_type, target_type, target_id) "
    "VALUES (:actor, 'SPORT_CREATED', 'sport', '1') RETURNING id"
)


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


async def _migrate(engine: AsyncEngine, action: str, target: str) -> None:
    await asyncio.to_thread(getattr(command, action), _config(engine), target)


async def _scalar(engine: AsyncEngine, sql: str, **params: Any) -> Any:
    async with engine.begin() as conn:
        return (await conn.execute(text(sql), params)).scalar()


async def test_upgrade_downgrade_upgrade_with_audit_rows(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    before = ScriptDirectory.from_config(_config(engine)).get_revision(REVISION).down_revision
    assert isinstance(before, str)
    staff_id = await _scalar(engine, STAFF, email=f"s.{uuid.uuid4().hex[:8]}@ahduni.edu.in")
    try:
        await _migrate(engine, "downgrade", before)
        absent = await _scalar(engine, COLUMN)
        old_id = await _scalar(engine, OLD_ROW, actor=staff_id)

        await _migrate(engine, "upgrade", REVISION)
        column = await _scalar(engine, COLUMN)
        check = await _scalar(engine, CHECK)
        old_role = await _scalar(
            engine, "SELECT actor_role FROM audit_logs WHERE id = :id", id=old_id
        )
        await _scalar(
            engine,
            "INSERT INTO audit_logs (actor_id, actor_role, action_type, target_type, target_id) "
            "VALUES (:actor, 'super_admin', 'SPORT_UPDATED', 'sport', '1') RETURNING id",
            actor=staff_id,
        )

        await _migrate(engine, "downgrade", before)
        dropped = await _scalar(engine, COLUMN)
        rows_kept = await _scalar(engine, "SELECT count(*) FROM audit_logs")

        await _migrate(engine, "upgrade", REVISION)
        roles_again = await _scalar(
            engine, "SELECT count(*) FROM audit_logs WHERE actor_role IS NOT NULL"
        )
    finally:
        await _migrate(engine, "upgrade", "head")

    assert absent is None
    assert column == "character varying:32:YES"
    assert check is not None and "actor_id IS NOT NULL" in check
    assert old_role is None  # no backfill: the Activity log falls back to the current role
    assert dropped is None
    assert rows_kept == 2  # the downgrade drops the column, never a row
    assert roles_again == 0  # the dropped roles are not invented again


async def test_a_system_row_never_carries_a_role(committed_db: CommittedDb) -> None:
    with pytest.raises(IntegrityError):
        await _scalar(
            committed_db.engine,
            "INSERT INTO audit_logs (actor_role, action_type, target_type, target_id) "
            "VALUES ('super_admin', 'STAFF_BOOTSTRAPPED', 'user', 'x') RETURNING id",
        )
