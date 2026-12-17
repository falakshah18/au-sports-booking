"""Migration 0021 (#101 LOG-2, decision G36): UPDATE, DELETE and TRUNCATE on ``audit_logs`` are
revoked from every role but the table's owner, whoever holds them (grantees read from the ACL,
PUBLIC included); SELECT and INSERT stay. The downgrade restores nothing, like 0011 (re-run
01-roles.sh). Every test leaves the shared test database at head.
"""

import asyncio

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

REVISION = "0021"
PUBLIC_PRIVILEGES = (
    "SELECT coalesce(array_agg(acl.privilege_type::text ORDER BY acl.privilege_type), '{}') "
    "FROM pg_catalog.pg_class AS cls CROSS JOIN LATERAL aclexplode(cls.relacl) AS acl "
    "WHERE cls.oid = 'public.audit_logs'::regclass AND acl.grantee = 0"
)
OWNER_UPDATE = (
    "SELECT has_table_privilege(pg_get_userbyid(relowner), 'public.audit_logs', 'UPDATE') "
    "FROM pg_catalog.pg_class WHERE oid = 'public.audit_logs'::regclass"
)


def _config(engine: AsyncEngine) -> Config:
    return make_alembic_config(engine.url.render_as_string(hide_password=False))


async def _migrate(engine: AsyncEngine, action: str, target: str) -> None:
    await asyncio.to_thread(getattr(command, action), _config(engine), target)


async def _scalar(engine: AsyncEngine, sql: str) -> object:
    async with engine.connect() as conn:
        return (await conn.execute(text(sql))).scalar()


async def test_upgrade_revokes_writes_from_every_grantee_and_keeps_reads_and_inserts(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    before = ScriptDirectory.from_config(_config(engine)).get_revision(REVISION).down_revision
    assert isinstance(before, str)
    try:
        await _migrate(engine, "downgrade", before)
        async with engine.begin() as conn:
            await conn.execute(
                text("GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON audit_logs TO PUBLIC")
            )
        granted = await _scalar(engine, PUBLIC_PRIVILEGES)

        await _migrate(engine, "upgrade", REVISION)
        after_upgrade = await _scalar(engine, PUBLIC_PRIVILEGES)
        owner_update = await _scalar(engine, OWNER_UPDATE)

        await _migrate(engine, "downgrade", before)
        after_downgrade = await _scalar(engine, PUBLIC_PRIVILEGES)
        await _migrate(engine, "upgrade", REVISION)
        again = await _scalar(engine, PUBLIC_PRIVILEGES)
    finally:
        async with engine.begin() as conn:
            await conn.execute(text("REVOKE ALL ON audit_logs FROM PUBLIC"))
        await _migrate(engine, "upgrade", "head")

    assert granted == ["DELETE", "INSERT", "SELECT", "TRUNCATE", "UPDATE"]
    assert after_upgrade == ["INSERT", "SELECT"]
    assert owner_update is True  # the owner (and its SECURITY DEFINER functions) keeps it
    assert after_downgrade == ["INSERT", "SELECT"]  # nothing restored, as documented
    assert again == ["INSERT", "SELECT"]  # re-running the upgrade is harmless
