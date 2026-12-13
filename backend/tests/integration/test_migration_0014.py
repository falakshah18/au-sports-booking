"""Migration 0014 (13 Dec 2026 decision) on a populated database: upgrade -> downgrade -> upgrade.

0014 adds the nullable ``users.graduation_year`` (``SMALLINT``) and
``ck_users_graduation_after_admission``: when both years are set, the graduation year is not
before the admission year. Existing students get ``NULL`` (they were never asked). Every test
leaves the shared test database at head, whatever happens.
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

from app.db.errors import constraint_name
from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

BEFORE = "0013"
REVISION = "0014"
CHECK = "ck_users_graduation_after_admission"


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


async def _populate_at_0013(engine: AsyncEngine) -> None:
    """A student who onboarded before the decision, one who never onboarded, and a staff row."""
    await _execute(engine, "INSERT INTO programs (name, is_active) VALUES ('BTech', true)")
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status, program_id, admission_year) "
        "SELECT 'old.student@ahduni.edu.in', 'student', 'PENDING', id, 2024 FROM programs",
    )
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status) VALUES "
        "('new.student@ahduni.edu.in', 'student', 'PENDING'), "
        "('staff@ahduni.edu.in', 'view_only', 'APPROVED')",
    )


async def test_upgrade_downgrade_upgrade_keeps_existing_rows(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        old_table = await _users_table(engine)
        await _populate_at_0013(engine)

        await _migrate(engine, "upgrade", REVISION)
        upgraded = await _rows(
            engine, "SELECT email, admission_year, graduation_year FROM users ORDER BY email"
        )
        table = await _users_table(engine)
        await _execute(
            engine,
            "UPDATE users SET graduation_year = 2028 WHERE email = 'old.student@ahduni.edu.in'",
        )

        await _migrate(engine, "downgrade", BEFORE)
        downgraded = await _rows(engine, "SELECT email, admission_year FROM users ORDER BY email")
        downgraded_table = await _users_table(engine)

        await _migrate(engine, "upgrade", REVISION)
        again = await _rows(
            engine, "SELECT email, admission_year, graduation_year FROM users ORDER BY email"
        )
    finally:
        await _migrate(engine, "upgrade", "head")

    assert "graduation_year" not in old_table["columns"]

    # After 0014: nobody has a graduation year yet; the column is nullable SMALLINT with a CHECK.
    assert upgraded == [
        {"email": "new.student@ahduni.edu.in", "admission_year": None, "graduation_year": None},
        {"email": "old.student@ahduni.edu.in", "admission_year": 2024, "graduation_year": None},
        {"email": "staff@ahduni.edu.in", "admission_year": None, "graduation_year": None},
    ]
    column = table["columns"]["graduation_year"]
    assert column["nullable"] is True
    assert column["default"] is None
    assert str(column["type"]) == "SMALLINT"
    assert CHECK in table["checks"]

    # The downgrade drops the column and its CHECK (the value is lost) and keeps every row.
    assert [row["email"] for row in downgraded] == [row["email"] for row in upgraded]
    assert downgraded[1]["admission_year"] == 2024
    assert "graduation_year" not in downgraded_table["columns"]
    assert CHECK not in downgraded_table["checks"]
    assert downgraded_table["checks"] == old_table["checks"]

    # Upgrading again works; the value removed by the downgrade is not invented back.
    assert [row["graduation_year"] for row in again] == [None, None, None]


async def test_the_database_is_at_the_single_head_after_0014(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    script = ScriptDirectory.from_config(_config(engine))
    assert len(script.get_heads()) == 1
    assert await _revision(engine) == script.get_current_head()


@pytest.mark.parametrize(
    ("admission", "graduation", "allowed"),
    [
        (2024, 2028, True),
        (2024, 2024, True),
        (None, 2028, True),  # the CHECK applies only when both are set
        (2024, None, True),
        (None, None, True),
        (2024, 2023, False),
        (2024, -1, False),
    ],
)
async def test_after_0014_the_check_refuses_graduation_before_admission(
    committed_db: CommittedDb, admission: int | None, graduation: int | None, allowed: bool
) -> None:
    engine = committed_db.engine
    insert = (
        "INSERT INTO users (email, role, verification_status, admission_year, graduation_year) "
        "VALUES ('check@ahduni.edu.in', 'student', 'PENDING', :a, :g)"
    )
    params = {"a": admission, "g": graduation}
    if allowed:
        await _execute(engine, insert, params)
        rows = await _rows(engine, "SELECT admission_year, graduation_year FROM users")
        assert rows == [{"admission_year": admission, "graduation_year": graduation}]
        return
    with pytest.raises(IntegrityError) as excinfo:
        await _execute(engine, insert, params)
    assert getattr(excinfo.value.orig, "sqlstate", None) == "23514"
    assert constraint_name(excinfo.value) == CHECK


async def test_after_0014_moving_the_admission_year_past_graduation_is_refused(
    committed_db: CommittedDb,
) -> None:
    """The CHECK guards both columns: a later admission-year correction cannot slip past it."""
    engine = committed_db.engine
    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status, admission_year, graduation_year) "
        "VALUES ('move@ahduni.edu.in', 'student', 'PENDING', 2024, 2026)",
    )

    with pytest.raises(IntegrityError) as excinfo:
        await _execute(engine, "UPDATE users SET admission_year = 2027")

    assert constraint_name(excinfo.value) == CHECK
    assert await _rows(engine, "SELECT admission_year FROM users") == [{"admission_year": 2024}]
