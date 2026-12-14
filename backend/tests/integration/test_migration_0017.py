"""Migration 0017 (#150, G27) on a populated database: upgrade -> downgrade -> upgrade.

0017 adds the nullable ``users.terms_accepted_at`` (``TIMESTAMPTZ``) and ``users.terms_version``
(``VARCHAR(20)``) and ``ck_users_terms_accepted_together``: both set or both NULL. Existing rows get
NULL (nobody accepted a versioned text before). Every test leaves the shared test database at
head, whatever happens.
"""

import asyncio
from datetime import datetime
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

from app.db.errors import constraint_name
from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

BEFORE = "0016"
REVISION = "0017"
CHECK = "ck_users_terms_accepted_together"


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


def _describe(sync: Connection) -> dict[str, Any]:
    inspector = inspect(sync)
    return {
        "columns": {column["name"]: column for column in inspector.get_columns("users")},
        "checks": {
            str(check["name"]): check["sqltext"]
            for check in inspector.get_check_constraints("users")
        },
    }


async def _users_table(engine: AsyncEngine) -> dict[str, Any]:
    async with engine.connect() as conn:
        return await conn.run_sync(_describe)


async def _populate_before(engine: AsyncEngine) -> None:
    """An approved student, a waiting one and a staff row from before the terms were recorded."""
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status, verified_until) VALUES "
        "('approved@ahduni.edu.in', 'student', 'APPROVED', DATE '2027-06-01'), "
        "('waiting@ahduni.edu.in', 'student', 'PENDING', NULL), "
        "('staff@ahduni.edu.in', 'view_only', 'APPROVED', NULL)",
    )


async def test_upgrade_downgrade_upgrade_keeps_existing_rows(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    select_terms = "SELECT email, terms_accepted_at, terms_version FROM users ORDER BY email"
    try:
        await _migrate(engine, "downgrade", BEFORE)
        old_table = await _users_table(engine)
        await _populate_before(engine)

        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _rows(engine, select_terms)
        table = await _users_table(engine)
        await _execute(
            engine,
            "UPDATE users SET terms_accepted_at = now(), terms_version = '2026-12-14' "
            "WHERE email = 'waiting@ahduni.edu.in'",
        )

        await _migrate(engine, "downgrade", BEFORE)
        downgraded = await _rows(engine, "SELECT email FROM users ORDER BY email")
        downgraded_table = await _users_table(engine)

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(engine, select_terms)
    finally:
        await _migrate(engine, "upgrade", "head")

    assert "terms_accepted_at" not in old_table["columns"]
    assert "terms_version" not in old_table["columns"]

    # After 0017: nobody has accepted yet; both columns are nullable with no default.
    assert upgraded == [
        {"email": email, "terms_accepted_at": None, "terms_version": None}
        for email in ("approved@ahduni.edu.in", "staff@ahduni.edu.in", "waiting@ahduni.edu.in")
    ]
    accepted_at = table["columns"]["terms_accepted_at"]
    version = table["columns"]["terms_version"]
    assert accepted_at["nullable"] is True
    assert accepted_at["default"] is None
    assert str(accepted_at["type"]) == "TIMESTAMP"
    assert accepted_at["type"].timezone is True
    assert version["nullable"] is True
    assert version["default"] is None
    assert str(version["type"]) == "VARCHAR(20)"
    assert CHECK in table["checks"]

    # The downgrade drops both columns and the CHECK (the acceptances are lost), keeps every row.
    assert [row["email"] for row in downgraded] == [row["email"] for row in upgraded]
    assert "terms_accepted_at" not in downgraded_table["columns"]
    assert "terms_version" not in downgraded_table["columns"]
    assert downgraded_table["checks"] == old_table["checks"]

    # Upgrading again works; the acceptance removed by the downgrade is not invented back.
    assert [(row["terms_accepted_at"], row["terms_version"]) for row in again] == [(None, None)] * 3


async def test_the_database_is_at_the_single_head(committed_db: CommittedDb) -> None:
    script = ScriptDirectory.from_config(_config(committed_db.engine))
    assert len(script.get_heads()) == 1
    assert await _revision(committed_db.engine) == script.get_current_head()


ACCEPTED_AT = datetime.fromisoformat("2026-12-14T11:00:00+05:30")


@pytest.mark.parametrize(
    ("accepted_at", "version", "allowed"),
    [
        (ACCEPTED_AT, "2026-12-14", True),
        (None, None, True),
        (ACCEPTED_AT, None, False),
        (None, "2026-12-14", False),
    ],
)
async def test_the_check_needs_both_or_neither(
    committed_db: CommittedDb, accepted_at: datetime | None, version: str | None, allowed: bool
) -> None:
    engine = committed_db.engine
    insert = (
        "INSERT INTO users (email, role, verification_status, terms_accepted_at, terms_version) "
        "VALUES ('check@ahduni.edu.in', 'student', 'PENDING', :accepted_at, :version)"
    )
    params = {"accepted_at": accepted_at, "version": version}
    if allowed:
        await _execute(engine, insert, params)
        return
    with pytest.raises(IntegrityError) as caught:
        await _execute(engine, insert, params)
    assert constraint_name(caught.value) == CHECK


async def test_a_version_over_twenty_characters_is_refused(committed_db: CommittedDb) -> None:
    with pytest.raises(Exception, match="value too long"):
        await _execute(
            committed_db.engine,
            "INSERT INTO users (email, role, verification_status, terms_accepted_at, terms_version)"
            " VALUES ('long@ahduni.edu.in', 'student', 'PENDING', now(), :version)",
            {"version": "x" * 21},
        )
