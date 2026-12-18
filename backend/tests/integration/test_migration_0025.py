"""Migration 0025 (sports office feedback, 14 Dec 2026) on a populated database.

0025 renames ``reception_admin`` to ``admin`` and retires ``view_only`` (those members lose staff
access as ``DELETE /admin/staff/{id}`` removes it), drops ``id_approver_roles``, turns ``NO_SHOW``
bookings into ``CANCELLED_BY_ADMIN`` and drops the no-show columns and setting, turns
``PROGRAM_YEAR_MISMATCH`` rejections into ``OTHER``, sets every court to ``capacity = 1`` and
clears every student's stored terms acceptance (the terms are asked again after the next approval).
It starts from a populated 0024 database, which already has main's versioned terms, graduation year
and audit actor roles. Every test leaves the shared test database at head, whatever happens.
"""

import asyncio
import json
from datetime import datetime
from typing import Any
from uuid import UUID

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import inspect, text
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.time import IST
from app.services.staff import STAFF_REMOVED_BOOKING_REASON
from tests.conftest import CommittedDb, make_alembic_config

pytestmark = [pytest.mark.db, pytest.mark.slow]

BEFORE = "0024"
REVISION = "0025"

SA = "00000000-0000-4000-8000-0000000000a1"
RA = "00000000-0000-4000-8000-0000000000a2"
VO = "00000000-0000-4000-8000-0000000000a3"
VO_INVITE = "00000000-0000-4000-8000-0000000000a4"
STUDENT = "00000000-0000-4000-8000-0000000000b1"
MISMATCH = "00000000-0000-4000-8000-0000000000b2"
MISMATCH_TEXT = "00000000-0000-4000-8000-0000000000b3"
NAME_MISMATCH = "00000000-0000-4000-8000-0000000000b4"
OLD_AUDIT = "00000000-0000-4000-8000-0000000000d1"

NO_SHOW = "00000000-0000-4000-8000-0000000000c1"
NO_SHOW_WITH_REASON = "00000000-0000-4000-8000-0000000000c2"
CONFIRMED_PAST = "00000000-0000-4000-8000-0000000000c3"
VO_FUTURE = "00000000-0000-4000-8000-0000000000c4"
VO_PAST = "00000000-0000-4000-8000-0000000000c5"
VO_CANCELLED = "00000000-0000-4000-8000-0000000000c6"
STUDENT_FUTURE = "00000000-0000-4000-8000-0000000000c7"
VO_IN_PROGRESS = "00000000-0000-4000-8000-0000000000c8"


def _ist(year: int, month: int, day: int, minute: int = 0) -> datetime:
    return datetime(year, month, day, 10, minute, tzinfo=IST)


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


def _describe(sync: Connection, table: str) -> dict[str, Any]:
    inspector = inspect(sync)
    return {
        "columns": {column["name"]: column for column in inspector.get_columns(table)},
        "checks": {
            str(check["name"]): check["sqltext"] for check in inspector.get_check_constraints(table)
        },
        "indexes": {
            str(index["name"]): index.get("dialect_options", {})
            for index in inspector.get_indexes(table)
        },
        "fks": {str(fk["name"]) for fk in inspector.get_foreign_keys(table)},
    }


async def _table(engine: AsyncEngine, table: str) -> dict[str, Any]:
    async with engine.connect() as conn:
        return await conn.run_sync(_describe, table)


async def _populate_at_0024(engine: AsyncEngine) -> None:
    """Rows as a pre-0025 install could hold them: four roles, no-shows, shared courts."""
    await _execute(
        engine,
        "INSERT INTO system_settings (id, no_show_after_mins, id_approver_roles) "
        "VALUES (1, 12, '{super_admin}')",
    )
    await _execute(engine, "INSERT INTO programs (name) VALUES ('BTech')")
    await _execute(
        engine,
        "INSERT INTO users (id, email, full_name, role, verification_status, last_sign_in_at) "
        "VALUES (:sa, 'mig.sa@ahduni.edu.in', 'SA', 'super_admin', 'APPROVED', now()), "
        "(:ra, 'mig.ra@ahduni.edu.in', 'RA', 'reception_admin', 'APPROVED', now()), "
        "(:vo, 'mig.vo@ahduni.edu.in', 'VO', 'view_only', 'APPROVED', now()), "
        "(:invite, 'mig.invite@ahduni.edu.in', NULL, 'view_only', 'APPROVED', NULL)",
        {"sa": SA, "ra": RA, "vo": VO, "invite": VO_INVITE},
    )
    await _execute(
        engine,
        "INSERT INTO users (id, email, full_name, role, verification_status, verified_until, "
        "program_id, admission_year, rejection_code, rejection_message, rejected_at, rejected_by, "
        "graduation_year, terms_accepted_at, terms_version) "
        "SELECT CAST(:student AS uuid), 'mig.student@ahduni.edu.in', 'Student', 'student', "
        "'APPROVED', current_date + 30, p.id, 2024, NULL, NULL, NULL, NULL, 2028, now(), "
        "'2026-12-14' FROM programs p "
        "UNION ALL SELECT CAST(:mismatch AS uuid), 'mig.mismatch@ahduni.edu.in', 'M1', "
        "'student', 'REVOKED', NULL, p.id, 2023, 'PROGRAM_YEAR_MISMATCH', NULL, now(), "
        "CAST(:ra AS uuid), NULL, NULL, NULL FROM programs p "
        "UNION ALL SELECT CAST(:mismatch_text AS uuid), 'mig.mismatch2@ahduni.edu.in', 'M2', "
        "'student', 'REVOKED', NULL, NULL, NULL, 'PROGRAM_YEAR_MISMATCH', 'Your year is wrong.', "
        "now(), CAST(:ra AS uuid), NULL, NULL, NULL FROM programs p "
        "UNION ALL SELECT CAST(:name AS uuid), 'mig.name@ahduni.edu.in', 'N', 'student', "
        "'REVOKED', NULL, NULL, NULL, 'NAME_MISMATCH', NULL, now(), CAST(:ra AS uuid), "
        "NULL, NULL, NULL FROM programs p",
        {
            "student": STUDENT,
            "mismatch": MISMATCH,
            "mismatch_text": MISMATCH_TEXT,
            "name": NAME_MISMATCH,
            "ra": RA,
        },
    )
    # An older Activity log row of the Reception admin: audit rows are never rewritten.
    await _execute(
        engine,
        "INSERT INTO audit_logs (id, actor_id, actor_role, action_type, target_type, target_id) "
        "VALUES (:id, :ra, 'reception_admin', 'SETTINGS_UPDATED', 'settings', '1')",
        {"id": OLD_AUDIT, "ra": RA},
    )
    await _execute(
        engine,
        "INSERT INTO sports (id, name) VALUES (901, 'Badminton'), (902, 'Tennis')",
    )
    await _execute(
        engine,
        "INSERT INTO venues (id, sport_id, name, capacity) VALUES "
        "(901, 901, 'Court 1', 4), (902, 901, 'Court 2', 2), (903, 902, 'Tennis', 1)",
    )
    booking = (
        "INSERT INTO bookings (id, user_id, venue_id, sport_id, booking_date, start_time, "
        "end_time, spot_no, status, cancellation_reason, no_show_at, no_show_by) VALUES "
        "(:id, :user, 901, 901, CAST(:start AS timestamptz)::date, CAST(:start AS timestamptz), "
        "CAST(:start AS timestamptz) + interval '1 hour', :spot, :status, :reason, :no_show_at, "
        ":no_show_by)"
    )
    past, future = _ist(2026, 1, 10), _ist(2099, 1, 10)
    rows: list[dict[str, Any]] = [
        # A no-show without a reason, and one that somehow had one, both marked by the RA.
        {"id": NO_SHOW, "user": STUDENT, "start": past, "spot": 1, "status": "NO_SHOW"},
        {
            "id": NO_SHOW_WITH_REASON,
            "user": STUDENT,
            "start": _ist(2026, 1, 11),
            "spot": 1,
            "status": "NO_SHOW",
            "reason": "Left early",
        },
        {"id": CONFIRMED_PAST, "user": STUDENT, "start": past, "spot": 2, "status": "CONFIRMED"},
        {"id": STUDENT_FUTURE, "user": STUDENT, "start": future, "spot": 1, "status": "CONFIRMED"},
        # The View only member's bookings from their student days.
        {"id": VO_FUTURE, "user": VO, "start": future, "spot": 2, "status": "CONFIRMED"},
        {"id": VO_PAST, "user": VO, "start": past, "spot": 3, "status": "CONFIRMED"},
        {
            "id": VO_CANCELLED,
            "user": VO,
            "start": _ist(2099, 1, 11),
            "spot": 1,
            "status": "CANCELLED_BY_USER",
        },
    ]
    for row in rows:
        marked = row["status"] == "NO_SHOW"
        await _execute(
            engine,
            booking,
            {
                "reason": None,
                **row,
                "no_show_at": _ist(2026, 1, 10, 15) if marked else None,
                "no_show_by": RA if marked else None,
            },
        )
    # In progress right now: it has not ended, so it is cancelled like a future one.
    await _execute(
        engine,
        "INSERT INTO bookings (id, user_id, venue_id, sport_id, booking_date, start_time, "
        "end_time, spot_no) VALUES (:id, :user, 903, 902, current_date, now() - interval '10 "
        "minutes', now() + interval '50 minutes', 1)",
        {"id": VO_IN_PROGRESS, "user": VO},
    )


async def test_upgrade_converts_the_data_and_the_schema(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        await _populate_at_0024(engine)
        await _migrate(engine, "upgrade", REVISION)

        users = {
            str(row["id"]): row
            for row in await _rows(
                engine,
                "SELECT id, role, verification_status, verified_until, rejection_code, "
                "rejection_message, program_id, admission_year, graduation_year, "
                "terms_accepted_at, terms_version FROM users",
            )
        }
        bookings = {
            str(row["id"]): row
            for row in await _rows(
                engine, "SELECT id, status, cancellation_reason, spot_no FROM bookings"
            )
        }
        capacities = await _rows(engine, "SELECT id, capacity FROM venues ORDER BY id")
        settings = await _rows(engine, "SELECT * FROM system_settings")
        audits = await _rows(
            engine,
            "SELECT id, actor_id, actor_role, action_type, target_type, target_id, details "
            "FROM audit_logs",
        )
        users_table = await _table(engine, "users")
        bookings_table = await _table(engine, "bookings")
        settings_table = await _table(engine, "system_settings")
    finally:
        await _migrate(engine, "upgrade", "head")

    # Roles: reception_admin is admin; both View only rows are pending students now (the unused
    # invitation is kept, never deleted, by the migration); the Super admin is untouched.
    assert users[SA]["role"] == "super_admin"
    assert users[RA]["role"] == "admin"
    assert users[RA]["verification_status"] == "APPROVED"
    for retired in (VO, VO_INVITE):
        assert users[retired]["role"] == "student"
        assert users[retired]["verification_status"] == "PENDING"
        assert users[retired]["verified_until"] is None

    # Their bookings that had not ended are cancelled with the staff-removal reason.
    assert bookings[VO_FUTURE]["status"] == "CANCELLED_BY_ADMIN"
    assert bookings[VO_FUTURE]["cancellation_reason"] == STAFF_REMOVED_BOOKING_REASON
    assert bookings[VO_IN_PROGRESS]["status"] == "CANCELLED_BY_ADMIN"
    assert bookings[VO_PAST]["status"] == "CONFIRMED"
    assert bookings[VO_CANCELLED]["status"] == "CANCELLED_BY_USER"
    assert bookings[STUDENT_FUTURE]["status"] == "CONFIRMED"

    # One system STAFF_REMOVED row per retired member, listing the cancelled bookings.
    removed = {row["target_id"]: row for row in audits if row["action_type"] == "STAFF_REMOVED"}
    old_audit = next(row for row in audits if str(row["id"]) == OLD_AUDIT)
    assert set(removed) == {VO, VO_INVITE}
    assert all(
        row["actor_id"] is None and row["actor_role"] is None and row["target_type"] == "user"
        for row in removed.values()
    )
    details = removed[VO]["details"]
    details = json.loads(details) if isinstance(details, str) else details
    assert details["before"] == {"role": "view_only"}
    assert details["after"] == {"role": "student"}
    assert sorted(details["cancelled_booking_ids"]) == sorted([VO_FUTURE, VO_IN_PROGRESS])
    invite_details = removed[VO_INVITE]["details"]
    invite_details = (
        json.loads(invite_details) if isinstance(invite_details, str) else invite_details
    )
    assert "cancelled_booking_ids" not in invite_details
    assert len(audits) == 3  # the two system rows and the older one
    assert (old_audit["actor_id"], old_audit["actor_role"]) == (
        UUID(RA),
        "reception_admin",
    )

    # No-shows are cancellations by staff; an existing reason is kept.
    assert bookings[NO_SHOW]["status"] == "CANCELLED_BY_ADMIN"
    assert bookings[NO_SHOW]["cancellation_reason"] == "Marked as a no-show"
    assert bookings[NO_SHOW_WITH_REASON]["status"] == "CANCELLED_BY_ADMIN"
    assert bookings[NO_SHOW_WITH_REASON]["cancellation_reason"] == "Left early"
    assert bookings[CONFIRMED_PAST]["status"] == "CONFIRMED"
    assert bookings[CONFIRMED_PAST]["spot_no"] == 2  # kept after the capacity cut

    # Programme-or-year rejections are OTHER with a message; others and old data are untouched.
    assert users[MISMATCH]["rejection_code"] == "OTHER"
    assert users[MISMATCH]["rejection_message"] == "Programme or year did not match"
    assert users[MISMATCH_TEXT]["rejection_code"] == "OTHER"
    assert users[MISMATCH_TEXT]["rejection_message"] == "Your year is wrong."
    assert users[NAME_MISMATCH]["rejection_code"] == "NAME_MISMATCH"
    assert users[NAME_MISMATCH]["rejection_message"] is None
    assert users[STUDENT]["program_id"] is not None
    assert users[STUDENT]["admission_year"] == 2024
    assert users[STUDENT]["graduation_year"] == 2028

    # Whole courts.
    assert [row["capacity"] for row in capacities] == [1, 1, 1]

    # Terms: the settings lose the retired columns and every stored acceptance is cleared, so
    # each approved student accepts the current version once more after their next approval.
    (row,) = settings
    assert "no_show_after_mins" not in row and "id_approver_roles" not in row
    assert "terms_text" not in row
    assert all(
        user["terms_accepted_at"] is None and user["terms_version"] is None
        for user in users.values()
    )

    # Schema.
    assert {"terms_accepted_at", "terms_version", "graduation_year"} <= set(users_table["columns"])
    assert "ck_users_terms_accepted_together" in users_table["checks"]
    assert {"no_show_at", "no_show_by"}.isdisjoint(bookings_table["columns"])
    assert "fk_bookings_no_show_by_users" not in bookings_table["fks"]
    assert "ck_bookings_no_show_at" not in bookings_table["checks"]
    assert "NO_SHOW" not in bookings_table["checks"]["ck_bookings_status"]
    where = bookings_table["indexes"]["idx_bookings_user_date_sport"]["postgresql_where"]
    assert "NO_SHOW" not in str(where) and "CONFIRMED" in str(where)
    assert "view_only" not in users_table["checks"]["ck_users_role"]
    assert "'admin'" in users_table["checks"]["ck_users_role"]
    assert "PROGRAM_YEAR_MISMATCH" not in users_table["checks"]["ck_users_rejection_code"]
    assert "ck_system_settings_id_approver_roles_valid" not in settings_table["checks"]
    assert "no_show" not in settings_table["checks"]["ck_system_settings_non_negative"]
    assert "ck_system_settings_terms_text_length" not in settings_table["checks"]


async def test_downgrade_restores_the_old_schema_and_upgrades_again(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        await _populate_at_0024(engine)
        await _migrate(engine, "upgrade", REVISION)
        await _migrate(engine, "downgrade", BEFORE)
        old_roles = {
            str(row["id"]): row["role"] for row in await _rows(engine, "SELECT id, role FROM users")
        }
        old_settings = await _rows(
            engine, "SELECT no_show_after_mins, id_approver_roles FROM system_settings"
        )
        old_users_table = await _table(engine, "users")
        old_bookings_table = await _table(engine, "bookings")
        old_settings_table = await _table(engine, "system_settings")
        # The old schema accepts old values again.
        await _execute(
            engine,
            "UPDATE bookings SET status = 'NO_SHOW', no_show_at = now(), no_show_by = :ra "
            "WHERE id = :id",
            {"ra": RA, "id": STUDENT_FUTURE},
        )
        await _migrate(engine, "upgrade", REVISION)
        again = {
            str(row["id"]): row
            for row in await _rows(engine, "SELECT id, status, cancellation_reason FROM bookings")
        }
        roles_again = {
            str(row["id"]): row["role"] for row in await _rows(engine, "SELECT id, role FROM users")
        }
    finally:
        await _migrate(engine, "upgrade", "head")

    # The admin is a Reception admin again; retired View only members stay students.
    assert old_roles[RA] == "reception_admin"
    assert old_roles[SA] == "super_admin"
    assert old_roles[VO] == old_roles[VO_INVITE] == "student"
    assert old_settings == [
        {"no_show_after_mins": 10, "id_approver_roles": ["super_admin", "reception_admin"]}
    ]
    assert {"terms_accepted_at", "terms_version"} <= set(old_users_table["columns"])
    assert {"no_show_at", "no_show_by"} <= set(old_bookings_table["columns"])
    assert "fk_bookings_no_show_by_users" in old_bookings_table["fks"]
    assert "ck_bookings_no_show_at" in old_bookings_table["checks"]
    assert "ck_system_settings_id_approver_roles_valid" in old_settings_table["checks"]
    assert "PROGRAM_YEAR_MISMATCH" in old_users_table["checks"]["ck_users_rejection_code"]

    # Upgrading again converts what the old schema allowed.
    assert roles_again[RA] == "admin"
    assert again[STUDENT_FUTURE]["status"] == "CANCELLED_BY_ADMIN"
    assert again[STUDENT_FUTURE]["cancellation_reason"] == "Marked as a no-show"


async def test_upgrade_on_an_empty_database_gives_the_documented_defaults(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    try:
        await _migrate(engine, "downgrade", BEFORE)
        await _migrate(engine, "upgrade", REVISION)
        await _execute(engine, "INSERT INTO system_settings (id) VALUES (1)")
        (row,) = await _rows(engine, "SELECT * FROM system_settings")
    finally:
        await _migrate(engine, "upgrade", "head")

    assert {"no_show_after_mins", "id_approver_roles", "terms_text"}.isdisjoint(row)
    assert str(row["closing_time"]) == "21:00:00"  # 0024's default is kept


async def test_after_0025_the_checks_refuse_retired_values(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    await _execute(engine, "INSERT INTO system_settings (id) VALUES (1)")

    statements = [
        "INSERT INTO users (email, role, verification_status) "
        "VALUES ('x.vo@ahduni.edu.in', 'view_only', 'APPROVED')",
        "INSERT INTO users (email, role, verification_status) "
        "VALUES ('x.ra@ahduni.edu.in', 'reception_admin', 'APPROVED')",
        "INSERT INTO users (email, verification_status, rejection_code, rejection_message) "
        "VALUES ('x.st@ahduni.edu.in', 'REVOKED', 'PROGRAM_YEAR_MISMATCH', 'Wrong year')",
    ]
    for statement in statements:
        with pytest.raises(IntegrityError) as excinfo:
            await _execute(engine, statement)
        assert getattr(excinfo.value.orig, "sqlstate", None) == "23514", statement

    await _execute(
        engine,
        "INSERT INTO users (email, role, verification_status) "
        "VALUES ('x.admin@ahduni.edu.in', 'admin', 'APPROVED')",
    )
