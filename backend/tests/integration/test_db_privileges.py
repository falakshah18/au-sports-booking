"""Least-privilege PostgreSQL roles (#11): the app role reads and writes rows, nothing more.

Needs a database prepared like production: roles from deploy/postgres/init/01-roles.sh, then
`alembic upgrade head` as the owner role. CI does this in a separate database (`au_sports`), so
fixtures that recreate schema public in the test database never wipe these grants.
  TEST_APP_DATABASE_URL    the app role (DB_APP_USER)
  TEST_OWNER_DATABASE_URL  the owner role (DB_OWNER_USER), same database
Skipped locally when either is unset; fails in CI (CI=true).
"""

import json
import os
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import pytest
from sqlalchemy import column, delete, func, insert, make_url, select, table, text, update
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

pytestmark = pytest.mark.db

INSUFFICIENT_PRIVILEGE = "42501"
PUBLIC_TABLES = "SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = 'public'"


def _required_url(name: str) -> str:
    url = os.environ.get(name, "").strip()
    if url:
        return url
    message = f"{name} is not set; needs the roles from deploy/postgres/init/01-roles.sh."
    if os.environ.get("CI", "").strip().lower() == "true":
        pytest.fail(message)
    pytest.skip(message)


@pytest.fixture
def app_url() -> str:
    return _required_url("TEST_APP_DATABASE_URL")


@pytest.fixture
def owner_url() -> str:
    return _required_url("TEST_OWNER_DATABASE_URL")


def _username(url: str) -> str:
    username = make_url(url).username
    assert username, "database URL has no user name"
    return username


@asynccontextmanager
async def _engine(url: str) -> AsyncIterator[AsyncEngine]:
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        yield engine
    finally:
        await engine.dispose()


@asynccontextmanager
async def _later_migration_table(owner: AsyncEngine) -> AsyncIterator[str]:
    """Create a table as the owner role, as a later migration would, and drop it afterwards."""
    name = f"privilege_probe_{uuid.uuid4().hex[:12]}"
    async with owner.begin() as conn:
        await conn.execute(text(f'CREATE TABLE "{name}" (id bigserial PRIMARY KEY, note text)'))
    try:
        yield name
    finally:
        async with owner.begin() as conn:
            await conn.execute(text(f'DROP TABLE IF EXISTS "{name}"'))


async def _failure_sqlstate(engine: AsyncEngine, sql: str) -> str | None:
    """Run `sql` in its own rolled-back transaction; return the SQLSTATE it failed with."""
    async with engine.connect() as conn:
        try:
            await conn.execute(text(sql))
        except DBAPIError as exc:
            sqlstate = getattr(exc.orig, "sqlstate", None)
            return sqlstate if isinstance(sqlstate, str) else "unknown"
        finally:
            await conn.rollback()
    return None


async def test_roles_are_plain_login_roles_with_app_timeouts(app_url: str, owner_url: str) -> None:
    app_user, owner_user = _username(app_url), _username(owner_url)
    assert app_user != owner_user

    async with _engine(app_url) as app, app.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT rolname, rolsuper, rolcreatedb, rolcreaterole, rolcanlogin, "
                    "rolreplication, rolbypassrls FROM pg_catalog.pg_roles "
                    "WHERE rolname IN (:app_user, :owner_user)"
                ),
                {"app_user": app_user, "owner_user": owner_user},
            )
        ).all()
        statement_timeout = (await conn.execute(text("SHOW statement_timeout"))).scalar_one()
        idle_timeout = (
            await conn.execute(text("SHOW idle_in_transaction_session_timeout"))
        ).scalar_one()

    assert {row.rolname for row in rows} == {app_user, owner_user}
    for row in rows:
        assert row.rolcanlogin, row.rolname
        assert not (
            row.rolsuper
            or row.rolcreatedb
            or row.rolcreaterole
            or row.rolreplication
            or row.rolbypassrls
        ), row.rolname
    assert statement_timeout == "15s"
    assert idle_timeout == "30s"


async def test_owner_role_owns_database_schema_and_migrated_tables(owner_url: str) -> None:
    owner_user = _username(owner_url)

    async with _engine(owner_url) as owner, owner.connect() as conn:
        database_owner = (
            await conn.execute(
                text(
                    "SELECT pg_get_userbyid(datdba) FROM pg_catalog.pg_database "
                    "WHERE datname = current_database()"
                )
            )
        ).scalar_one()
        schema_owner = (
            await conn.execute(
                text(
                    "SELECT pg_get_userbyid(nspowner) FROM pg_catalog.pg_namespace "
                    "WHERE nspname = 'public'"
                )
            )
        ).scalar_one()
        result = await conn.execute(
            text(
                "SELECT tablename, tableowner FROM pg_catalog.pg_tables WHERE schemaname = 'public'"
            )
        )
        table_owners = {row.tablename: row.tableowner for row in result}

    assert database_owner == owner_user
    assert schema_owner == owner_user
    # `alembic upgrade head` always creates alembic_version: proof that migrations ran.
    assert "alembic_version" in table_owners
    assert set(table_owners.values()) == {owner_user}


async def test_app_role_cannot_create_tables_or_schemas(app_url: str) -> None:
    async with _engine(app_url) as app:
        for sql in (
            "CREATE TABLE privilege_probe_denied (id int)",
            "CREATE TEMPORARY TABLE privilege_probe_denied (id int)",
            "CREATE SCHEMA privilege_probe_denied",
        ):
            assert await _failure_sqlstate(app, sql) == INSUFFICIENT_PRIVILEGE, sql


async def test_app_role_cannot_alter_truncate_or_drop_any_table(
    app_url: str, owner_url: str
) -> None:
    async with (
        _engine(owner_url) as owner,
        _later_migration_table(owner) as later_table,
        _engine(app_url) as app,
    ):
        async with app.connect() as conn:
            tables = list((await conn.execute(text(PUBLIC_TABLES))).scalars())
        assert {"alembic_version", later_table} <= set(tables)

        for name in tables:
            for sql in (
                f'ALTER TABLE "{name}" ADD COLUMN privilege_probe int',
                f'TRUNCATE TABLE "{name}"',
                f'DROP TABLE "{name}"',
            ):
                assert await _failure_sqlstate(app, sql) == INSUFFICIENT_PRIVILEGE, sql


async def test_default_privileges_cover_tables_from_later_migrations(
    app_url: str, owner_url: str
) -> None:
    async with (
        _engine(owner_url) as owner,
        _later_migration_table(owner) as name,
        _engine(app_url) as app,
    ):
        probe = table(name, column("id"), column("note"))
        async with app.begin() as conn:
            # bigserial: the insert also needs USAGE on the owner's sequence.
            new_id = (
                await conn.execute(insert(probe).values(note="inserted").returning(probe.c.id))
            ).scalar_one()
            await conn.execute(update(probe).where(probe.c.id == new_id).values(note="updated"))
            note = (
                await conn.execute(select(probe.c.note).where(probe.c.id == new_id))
            ).scalar_one()
            await conn.execute(delete(probe).where(probe.c.id == new_id))
            remaining = (await conn.execute(select(func.count()).select_from(probe))).scalar_one()

    assert note == "updated"
    assert remaining == 0


# --- Attacks on the append-only audit log and the schema, as the app role ---------------------

AUDIT_INSERT = (
    "INSERT INTO audit_logs (action_type, target_type, target_id) "
    "VALUES ('SETTINGS_UPDATED', 'system_settings', '1') RETURNING id"
)


async def _audit_attack_sqlstate(app: AsyncEngine, attack: str) -> str | None:
    """Insert a system audit row as the app role, then run ``attack``; always rolled back."""
    async with app.connect() as conn:
        try:
            row_id = (await conn.execute(text(AUDIT_INSERT))).scalar_one()
            await conn.execute(text(attack), {"id": row_id})
        except DBAPIError as exc:
            sqlstate = getattr(exc.orig, "sqlstate", None)
            return sqlstate if isinstance(sqlstate, str) else "unknown"
        finally:
            await conn.rollback()
    return None


@pytest.mark.parametrize(
    "attack",
    [
        "UPDATE audit_logs SET details = '{\"tampered\": true}' WHERE id = :id",
        "UPDATE audit_logs SET actor_id = NULL WHERE id = :id",
        "DELETE FROM audit_logs WHERE id = :id",
        "DELETE FROM audit_logs",
        "TRUNCATE audit_logs",
        "ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_append_only",
        "ALTER TABLE audit_logs DISABLE TRIGGER ALL",
        "DROP TRIGGER trg_audit_logs_append_only ON audit_logs",
        "SET session_replication_role = replica",
        "CREATE OR REPLACE FUNCTION audit_logs_append_only() RETURNS trigger "
        "LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$",
        "DROP FUNCTION audit_logs_append_only() CASCADE",
    ],
)
async def test_app_role_can_insert_but_never_change_or_erase_audit_rows(
    app_url: str, attack: str
) -> None:
    async with _engine(app_url) as app:
        assert await _audit_attack_sqlstate(app, attack) == INSUFFICIENT_PRIVILEGE, attack


async def test_app_role_can_insert_an_audit_row(app_url: str) -> None:
    async with _engine(app_url) as app:
        assert await _audit_attack_sqlstate(app, "SELECT 1") is None


async def test_app_role_has_no_trigger_references_or_truncate_privilege(app_url: str) -> None:
    async with _engine(app_url) as app, app.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT tablename, "
                    "has_table_privilege(current_user, format('public.%I', tablename), "
                    "'TRIGGER, REFERENCES, TRUNCATE') AS extra "
                    "FROM pg_catalog.pg_tables WHERE schemaname = 'public'"
                )
            )
        ).all()

    assert rows
    assert [row.tablename for row in rows if row.extra] == []


@pytest.mark.parametrize(
    "sql",
    [
        "CREATE FUNCTION privilege_probe() RETURNS int LANGUAGE sql AS 'SELECT 1'",
        "CREATE VIEW privilege_probe AS SELECT 1 AS x",
        "CREATE SEQUENCE privilege_probe",
        "CREATE EXTENSION IF NOT EXISTS pg_trgm",
        "DROP EXTENSION btree_gist",
        "CREATE INDEX privilege_probe ON bookings (created_at)",
        "ALTER TABLE bookings DROP CONSTRAINT uq_bookings_venue_start_spot",
        "DROP INDEX uq_bookings_venue_start_spot",
        "ALTER TABLE admin_blocks DROP CONSTRAINT ex_admin_blocks_no_overlap",
        "ALTER TABLE users DROP CONSTRAINT ck_users_staff_always_approved",
        "ALTER TABLE users DISABLE ROW LEVEL SECURITY",
        "COMMENT ON TABLE users IS 'probe'",
        "SET ROLE postgres",
        "CREATE ROLE privilege_probe",
    ],
)
async def test_app_role_cannot_change_schema_roles_or_constraints(app_url: str, sql: str) -> None:
    async with _engine(app_url) as app:
        assert await _failure_sqlstate(app, sql) == INSUFFICIENT_PRIVILEGE, sql


async def test_app_role_can_use_sequences_but_not_reset_them(app_url: str) -> None:
    async with _engine(app_url) as app:
        # nextval needs USAGE (an INSERT into programs, sports or venues); setval needs UPDATE.
        assert await _failure_sqlstate(app, "SELECT nextval('programs_id_seq')") is None
        assert (
            await _failure_sqlstate(app, "SELECT setval('programs_id_seq', 1)")
            == INSUFFICIENT_PRIVILEGE
        )


async def test_app_role_cannot_hand_its_row_access_to_anyone(app_url: str) -> None:
    # Without GRANT OPTION, PostgreSQL only warns ("no privileges were granted") and grants nothing.
    async with _engine(app_url) as app, app.connect() as conn:
        await conn.execute(text("GRANT SELECT, DELETE ON users, audit_logs TO PUBLIC"))
        granted = await conn.scalar(
            text(
                "SELECT count(*) FROM information_schema.role_table_grants "
                "WHERE grantee = 'PUBLIC' AND table_schema = 'public'"
            )
        )
        await conn.rollback()

    assert granted == 0


async def test_app_role_cannot_rewrite_the_migration_version(app_url: str) -> None:
    """Migration 0011 revokes writes on alembic_version, and a re-run of 01-roles.sh (CI runs it
    again after migrating) keeps them revoked: a compromised API cannot make the next
    `alembic upgrade` skip or repeat migrations."""
    async with _engine(app_url) as app:
        for sql in (
            "UPDATE alembic_version SET version_num = '0001'",
            "DELETE FROM alembic_version",
            "INSERT INTO alembic_version (version_num) VALUES ('9999')",
            "TRUNCATE alembic_version",
        ):
            assert await _failure_sqlstate(app, sql) == INSUFFICIENT_PRIVILEGE, sql


async def test_app_role_can_still_read_the_migration_version(app_url: str) -> None:
    async with _engine(app_url) as app, app.connect() as conn:
        version = (await conn.execute(text("SELECT version_num FROM alembic_version"))).scalar()
    assert version


async def test_owner_role_can_still_move_the_migration_version(owner_url: str) -> None:
    async with _engine(owner_url) as owner, owner.connect() as conn:
        await conn.execute(text("UPDATE alembic_version SET version_num = version_num"))
        await conn.rollback()


async def test_app_role_holds_only_insert_and_select_on_audit_logs(app_url: str) -> None:
    """Migration 0020 (LOG-2): the grants, not only the append-only trigger, keep it append-only."""
    async with _engine(app_url) as app, app.connect() as conn:
        held = {
            privilege: await conn.scalar(
                text("SELECT has_table_privilege(current_user, 'public.audit_logs', :p)"),
                {"p": privilege},
            )
            for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE")
        }
        # A privilege error (permission denied), not the trigger's own refusal message.
        try:
            await conn.execute(text("DELETE FROM audit_logs"))
        except DBAPIError as exc:
            assert "permission denied" in str(exc.orig)
        else:  # pragma: no cover
            pytest.fail("DELETE on audit_logs succeeded")
        finally:
            await conn.rollback()

    assert held == {
        "SELECT": True,
        "INSERT": True,
        "UPDATE": False,
        "DELETE": False,
        "TRUNCATE": False,
    }


async def test_app_role_cannot_change_audit_logs_even_when_no_row_matches(app_url: str) -> None:
    """Decision G36: the missing grant refuses the statement itself, before any row (and so
    before the append-only trigger) is reached, so even a no-op change is refused."""
    async with _engine(app_url) as app:
        for sql in (
            "UPDATE audit_logs SET details = details WHERE false",
            "DELETE FROM audit_logs WHERE false",
            "TRUNCATE audit_logs",
            "SELECT id FROM audit_logs LIMIT 1 FOR UPDATE",
        ):
            assert await _failure_sqlstate(app, sql) == INSUFFICIENT_PRIVILEGE, sql


async def test_the_owner_keeps_update_on_audit_logs_for_a_security_definer_scrub(
    owner_url: str, app_url: str
) -> None:
    """G36 with #151/#218: the personal-data scrub runs as a SECURITY DEFINER function owned by
    the owner role, so the REVOKE must leave the owner's own privileges alone (the append-only
    trigger still guards every change)."""
    owner_user, app_user = _username(owner_url), _username(app_url)
    async with _engine(owner_url) as owner, owner.connect() as conn:
        held = {
            (role, privilege): await conn.scalar(
                text("SELECT has_table_privilege(:role, 'public.audit_logs', :p)"),
                {"role": role, "p": privilege},
            )
            for role in (owner_user, app_user)
            for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE")
        }
        await conn.rollback()

    assert all(held[(owner_user, p)] for p in ("SELECT", "INSERT", "UPDATE", "DELETE"))
    assert [p for p in ("SELECT", "INSERT", "UPDATE", "DELETE") if held[(app_user, p)]] == [
        "SELECT",
        "INSERT",
    ]


# --- #151 / G36: a student's identity leaves audit_logs only through one function -------------

ANONYMISE = "SELECT anonymise_student_identity(:id)"
_AUDIT_WRITES = ("UPDATE", "DELETE")


@pytest.fixture
async def app_role_without_audit_writes(app_url: str, owner_url: str) -> AsyncIterator[None]:
    """The app role without UPDATE and DELETE on audit_logs, as G36 wants it (#249 / LOG-2 makes
    that permanent). Whatever it had before is given back afterwards, so this test is right both
    before and after that REVOKE lands."""
    app_user = _username(app_url)
    async with _engine(owner_url) as owner:
        async with owner.connect() as conn:
            had = [
                bool(
                    await conn.scalar(
                        text("SELECT has_table_privilege(:role, 'public.audit_logs', :priv)"),
                        {"role": app_user, "priv": privilege},
                    )
                )
                for privilege in _AUDIT_WRITES
            ]
        async with owner.begin() as conn:
            revoke = f'REVOKE UPDATE, DELETE ON public.audit_logs FROM "{app_user}"'
            await conn.execute(text(revoke))
        try:
            yield
        finally:
            restore = [p for p, granted in zip(_AUDIT_WRITES, had, strict=True) if granted]
            if restore:
                async with owner.begin() as conn:
                    await conn.execute(
                        text(f'GRANT {", ".join(restore)} ON public.audit_logs TO "{app_user}"')
                    )


async def _switch_then_update_sqlstate(app_url: str) -> str | None:
    """As the app role: insert an audit row, set au_sports.audit_scrub, try to UPDATE the row."""
    async with _engine(app_url) as app, app.connect() as conn:
        try:
            row_id = (await conn.execute(text(AUDIT_INSERT))).scalar_one()
            await conn.execute(text("SELECT set_config('au_sports.audit_scrub', 'on', true)"))
            await conn.execute(
                text("UPDATE audit_logs SET details = '{}' WHERE id = :id"), {"id": row_id}
            )
        except DBAPIError as exc:
            sqlstate = getattr(exc.orig, "sqlstate", None)
            return sqlstate if isinstance(sqlstate, str) else "unknown"
        finally:
            await conn.rollback()
    return None


async def test_app_role_cannot_flip_the_scrub_switch_and_update_audit_rows(app_url: str) -> None:
    """Only the table owner passes the trigger's exception: the app role setting
    au_sports.audit_scrub itself changes nothing (here with whatever grants it has today)."""
    assert await _switch_then_update_sqlstate(app_url) == INSUFFICIENT_PRIVILEGE


@pytest.mark.usefixtures("app_role_without_audit_writes")
async def test_app_role_without_update_cannot_flip_the_scrub_switch_either(app_url: str) -> None:
    assert await _switch_then_update_sqlstate(app_url) == INSUFFICIENT_PRIVILEGE


async def _insert_user(conn: Any, role: str, status: str) -> uuid.UUID:
    email = f"privilege.probe.{uuid.uuid4().hex[:12]}@ahduni.edu.in"
    user_id = (
        await conn.execute(
            text(
                "INSERT INTO users (email, full_name, role, verification_status) "
                "VALUES (:email, 'Probe Person', :role, :status) RETURNING id"
            ),
            {"email": email, "role": role, "status": status},
        )
    ).scalar_one()
    assert isinstance(user_id, uuid.UUID)
    return user_id


@pytest.mark.usefixtures("app_role_without_audit_writes")
async def test_app_role_deletes_a_students_identity_through_the_function(app_url: str) -> None:
    """Works with the trigger in place and without any UPDATE privilege on audit_logs (G36)."""
    async with _engine(app_url) as app, app.connect() as conn:
        try:
            can_update = await conn.scalar(
                text("SELECT has_table_privilege(current_user, 'public.audit_logs', 'UPDATE')")
            )
            user_id = await _insert_user(conn, "student", "EXPIRED")
            email = (
                await conn.execute(text("SELECT email FROM users WHERE id = :id"), {"id": user_id})
            ).scalar_one()
            row_id = (
                await conn.execute(
                    text(
                        "INSERT INTO audit_logs (action_type, target_type, target_id, details) "
                        "VALUES ('STAFF_ADDED', 'user', :target, CAST(:details AS jsonb)) "
                        "RETURNING id"
                    ),
                    {
                        "target": str(user_id),
                        "details": json.dumps(
                            {"after": {"email": email, "role": "view_only"}, "reason": email}
                        ),
                    },
                )
            ).scalar_one()
            changed = (await conn.execute(text(ANONYMISE), {"id": user_id})).scalar_one()
            details = (
                await conn.execute(
                    text("SELECT details FROM audit_logs WHERE id = :id"), {"id": row_id}
                )
            ).scalar_one()
            user = (
                await conn.execute(
                    text("SELECT email, full_name FROM users WHERE id = :id"), {"id": user_id}
                )
            ).one()
        finally:
            await conn.rollback()
    assert can_update is False
    assert changed == 1
    assert details == {"after": {"role": "view_only"}, "reason": "[deleted]"}
    assert (user.email, user.full_name) == (f"deleted-{user_id.hex}@deleted.invalid", None)


@pytest.mark.parametrize(
    ("role", "status"), [("super_admin", "APPROVED"), ("view_only", "APPROVED")]
)
async def test_app_role_cannot_point_the_function_at_staff(
    app_url: str, role: str, status: str
) -> None:
    async with _engine(app_url) as app, app.connect() as conn:
        try:
            user_id = await _insert_user(conn, role, status)
            await conn.execute(text(ANONYMISE), {"id": user_id})
        except DBAPIError as exc:
            sqlstate = getattr(exc.orig, "sqlstate", None)
        else:
            sqlstate = None
        finally:
            await conn.rollback()
    assert sqlstate == INSUFFICIENT_PRIVILEGE


async def test_the_function_runs_as_the_owner_with_a_fixed_search_path_and_no_public_execute(
    app_url: str, owner_url: str
) -> None:
    async with _engine(app_url) as app, app.connect() as conn:
        row = (
            await conn.execute(
                text(
                    "SELECT p.prosecdef, pg_get_userbyid(p.proowner) AS owner, p.proconfig, "
                    "p.proacl IS NULL OR EXISTS (SELECT FROM aclexplode(p.proacl) AS a "
                    "WHERE a.grantee = 0) AS public_execute, "
                    "has_function_privilege(current_user, p.oid, 'EXECUTE') AS app_execute "
                    "FROM pg_catalog.pg_proc AS p "
                    "WHERE p.proname = 'anonymise_student_identity'"
                )
            )
        ).one()
    assert row.prosecdef is True
    assert row.owner == _username(owner_url)
    assert any(setting.startswith("search_path=") for setting in row.proconfig)
    assert row.public_execute is False
    assert row.app_execute is True


@pytest.mark.parametrize(
    "sql",
    [
        "CREATE OR REPLACE FUNCTION anonymise_student_identity(uuid) RETURNS integer "
        "LANGUAGE sql AS 'SELECT 0'",
        "ALTER FUNCTION anonymise_student_identity(uuid) RESET ALL",
        "ALTER FUNCTION anonymise_student_identity(uuid) SECURITY INVOKER",
        "ALTER FUNCTION anonymise_student_identity(uuid) OWNER TO CURRENT_USER",
        "DROP FUNCTION anonymise_student_identity(uuid)",
        "DROP FUNCTION audit_redact_jsonb(jsonb, text[], text[], integer)",
    ],
)
async def test_app_role_cannot_change_the_function(app_url: str, sql: str) -> None:
    async with _engine(app_url) as app:
        assert await _failure_sqlstate(app, sql) == INSUFFICIENT_PRIVILEGE, sql
