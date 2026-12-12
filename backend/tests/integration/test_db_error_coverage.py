"""Every unique and exclusion constraint in the migrated schema has a decided API answer (#118).

A new exclusion constraint answers 23P01, which maps to a 409 only when registered, so an
unregistered one would silently become a 500. A new unique constraint or index would silently
become the ``DUPLICATE_RESOURCE`` fallback, wrong for anything that is not a name clash. So each
must be named in ``CONSTRAINT_ERRORS``, ``CALLER_HANDLED_CONSTRAINTS`` or (for unique ones whose
answer really is "that name is already used") ``DUPLICATE_RESOURCE_CONSTRAINTS``.
"""

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.errors import (
    CALLER_HANDLED_CONSTRAINTS,
    CONSTRAINT_ERRORS,
    DUPLICATE_RESOURCE_CONSTRAINTS,
)

pytestmark = pytest.mark.db

_EXCLUSION = "x"
_UNIQUE = "u"

_SCHEMA_CONSTRAINTS = text(
    """
    SELECT con.conname::text AS name, con.contype::text AS kind
    FROM pg_constraint con
    JOIN pg_class tbl ON tbl.oid = con.conrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    WHERE ns.nspname = 'public' AND con.contype IN ('u', 'x') AND tbl.relname <> 'alembic_version'
    UNION
    SELECT idx.relname::text, 'u'
    FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    JOIN pg_class tbl ON tbl.oid = i.indrelid
    JOIN pg_namespace ns ON ns.oid = tbl.relnamespace
    WHERE ns.nspname = 'public' AND i.indisunique AND NOT i.indisprimary
      AND tbl.relname <> 'alembic_version'
    """
)


async def schema_constraints(session: AsyncSession) -> dict[str, str]:
    """Name -> kind (``"x"`` exclusion, ``"u"`` unique constraint or index) of the public schema.

    Primary keys are left out: ``map_integrity_error`` never maps them. Partial unique indexes
    (``uq_bookings_*``) are included. An exclusion constraint wins when a name is both.
    """
    rows = (await session.execute(_SCHEMA_CONSTRAINTS)).all()
    kinds: dict[str, str] = {}
    for row in rows:
        kinds[row.name] = _EXCLUSION if _EXCLUSION in (row.kind, kinds.get(row.name)) else _UNIQUE
    return kinds


def unmapped_constraints(kinds: dict[str, str]) -> list[str]:
    """Names with no explicit answer: neither registered, caller-handled nor an allowed fallback."""
    unmapped = []
    for name, kind in sorted(kinds.items()):
        if name in CONSTRAINT_ERRORS or name in CALLER_HANDLED_CONSTRAINTS:
            continue
        if kind == _UNIQUE and name in DUPLICATE_RESOURCE_CONSTRAINTS:
            continue
        unmapped.append(name)
    return unmapped


async def test_every_schema_constraint_has_an_explicit_answer(db_session: AsyncSession) -> None:
    kinds = await schema_constraints(db_session)

    # Guard the query itself: it must see partial indexes and the exclusion constraint.
    assert kinds["ex_admin_blocks_no_overlap"] == _EXCLUSION
    assert "uq_bookings_venue_start_spot" in kinds
    assert unmapped_constraints(kinds) == []


async def test_registry_and_allowlists_have_no_stale_names(db_session: AsyncSession) -> None:
    kinds = await schema_constraints(db_session)
    declared = set(CONSTRAINT_ERRORS) | CALLER_HANDLED_CONSTRAINTS | DUPLICATE_RESOURCE_CONSTRAINTS

    assert declared <= set(kinds)
    assert not {name for name in DUPLICATE_RESOURCE_CONSTRAINTS if kinds[name] == _EXCLUSION}


async def test_an_unmapped_exclusion_constraint_fails_the_check(db_session: AsyncSession) -> None:
    """A migration adding an exclusion constraint without a registry entry is reported."""
    await db_session.execute(
        text(
            "CREATE TABLE coverage_probe (a integer, b integer, "
            "CONSTRAINT ex_coverage_probe_overlap EXCLUDE USING btree (a WITH =))"
        )
    )
    await db_session.execute(text("CREATE UNIQUE INDEX uq_coverage_probe_b ON coverage_probe (b)"))

    unmapped = unmapped_constraints(await schema_constraints(db_session))

    assert unmapped == ["ex_coverage_probe_overlap", "uq_coverage_probe_b"]
    await db_session.rollback()
