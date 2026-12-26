"""Migration 0030: indexes for real volume, and an identity purge that uses them.

The purge (``anonymise_student_identity()``) read and lower-cased every audit row for every
student, which a night's batch cannot afford on a year of data. It must change exactly the same
rows as before and no longer read the whole table. The 24 hour ceiling on a booking is what lets
the overlap queries look back one day only.
"""

import asyncio
import json
import uuid
from datetime import datetime, timedelta
from typing import Any

import pytest
from alembic import command
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.time import IST
from app.db.errors import constraint_name
from app.repositories.bookings import count_confirmed_overlapping, list_my_bookings
from tests.conftest import CommittedDb, make_alembic_config
from tests.factories import make_booking, make_student, make_venue

pytestmark = pytest.mark.db

REVISION, BEFORE = "0030", "0029"
NOON = datetime(2026, 3, 10, 12, 0, tzinfo=IST)
NEW_INDEXES = {
    "idx_audit_logs_target",
    "idx_audit_logs_details_with_at",
    "idx_bookings_user_start",
    "idx_bookings_date",
    "idx_email_outbox_created",
}


async def _insert_audit(
    session: AsyncSession, target_type: str, target_id: str, details: dict[str, Any]
) -> uuid.UUID:
    result = await session.execute(
        text(
            "INSERT INTO audit_logs (action_type, target_type, target_id, details) VALUES "
            "('VERIFICATION_UPDATED', :type, :id, CAST(:details AS jsonb)) RETURNING id"
        ),
        {"type": target_type, "id": target_id, "details": json.dumps(details)},
    )
    return uuid.UUID(str(result.scalar_one()))


async def _audit_rows_read(session: AsyncSession) -> int:
    """Rows of ``audit_logs`` fetched in this transaction, by sequential or index scan."""
    result = await session.execute(
        text(
            "SELECT coalesce(sum(seq_tup_read + coalesce(idx_tup_fetch, 0)), 0) "
            "FROM pg_stat_xact_user_tables WHERE relname = 'audit_logs'"
        )
    )
    return int(result.scalar_one())


async def test_the_purge_no_longer_reads_every_audit_row(db_session: AsyncSession) -> None:
    student = await make_student(db_session, full_name="Meera Iyer", email="m.iyer@ahduni.edu.in")
    court = await make_venue(db_session)
    booking = await make_booking(db_session, student, court, NOON)
    await _insert_audit(db_session, "user", str(student.id), {"reason": "Meera Iyer"})
    await _insert_audit(db_session, "booking", str(booking.id), {"reason": "Meera Iyer"})
    await _insert_audit(db_session, "block", "7", {"reason": "M.IYER@AHDUNI.EDU.IN asked"})
    await db_session.execute(
        text(
            "INSERT INTO audit_logs (action_type, target_type, target_id, details) "
            "SELECT 'VERIFICATION_UPDATED', 'sport', n::text, CAST(:details AS jsonb) "
            "FROM generate_series(1, 500) AS n"
        ),
        {"details": json.dumps({"after": {"name": "Tennis"}})},
    )
    await db_session.execute(text("ANALYZE audit_logs"))
    # A test table is small enough for the planner to prefer reading it whole.
    await db_session.execute(text("SET LOCAL enable_seqscan = off"))
    before = await _audit_rows_read(db_session)

    changed = await db_session.execute(
        text("SELECT anonymise_student_identity(:id)"), {"id": student.id}
    )

    assert changed.scalar_one() == 3
    assert await _audit_rows_read(db_session) - before < 50


async def _scrubbed(engine: AsyncEngine, student_id: uuid.UUID) -> tuple[int, list[str]]:
    """Run the purge in a transaction that is rolled back; (rows changed, every details)."""
    async with engine.connect() as conn:
        changed = await conn.scalar(
            text("SELECT anonymise_student_identity(:id)"), {"id": student_id}
        )
        rows = await conn.execute(text("SELECT details::text FROM audit_logs ORDER BY id"))
        details = [row[0] for row in rows]
        await conn.rollback()
    return int(changed or 0), details


@pytest.mark.slow
async def test_it_changes_exactly_the_rows_the_old_function_changed(
    committed_db: CommittedDb,
) -> None:
    engine = committed_db.engine
    cfg = make_alembic_config(engine.url.render_as_string(hide_password=False))
    async with committed_db.session() as session:
        student = await make_student(
            session, full_name="R. (Ravi) Rao+", email="r.rao+x@ahduni.edu.in"
        )
        other = await make_student(session, full_name="R. (Ravi) Rao+")
        court = await make_venue(session)
        mine = await make_booking(session, student, court, NOON)
        theirs = await make_booking(session, other, court, NOON)
        name, email = "R. (Ravi) Rao+", "r.rao+x@ahduni.edu.in"
        shapes: list[tuple[str, str, dict[str, Any]]] = [
            ("user", str(student.id), {"after": {"email": email, "name": name, "year": 1}}),
            ("user", str(student.id), {"reason": "nothing about anyone"}),
            ("user", str(other.id), {"reason": name, "after": {"name": name}}),
            ("user", str(other.id), {"reason": f"friend of {email.upper()}: {name}"}),
            ("booking", str(mine.id), {"reason": f"{name} did not come", "no": "at sign"}),
            ("booking", str(theirs.id), {"reason": name}),
            ("booking", str(theirs.id), {"reason": f"swap with {email}"}),
            ("block", "3", {"reason": "x@y only"}),
            ("block", "4", {email: "as a key", "list": [[email]]}),
            ("sport", "5", {"after": {"name": "Tennis"}}),
        ]
        for target_type, target_id, details in shapes:
            await _insert_audit(session, target_type, target_id, details)
        await session.commit()
        student_id = student.id

    try:
        await asyncio.to_thread(command.downgrade, cfg, BEFORE)
        old = await _scrubbed(engine, student_id)
        await asyncio.to_thread(command.upgrade, cfg, REVISION)
        new = await _scrubbed(engine, student_id)
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")

    assert new == old
    assert new[0] >= 4


@pytest.mark.slow
async def test_downgrade_removes_the_indexes_and_the_ceiling(committed_db: CommittedDb) -> None:
    engine = committed_db.engine
    cfg = make_alembic_config(engine.url.render_as_string(hide_password=False))

    async def present() -> tuple[set[str], int]:
        async with engine.connect() as conn:
            names = await conn.execute(
                text("SELECT indexname FROM pg_indexes WHERE indexname = ANY(:names)"),
                {"names": sorted(NEW_INDEXES)},
            )
            checks = await conn.scalar(
                text(
                    "SELECT count(*) FROM pg_constraint WHERE conname = 'ck_bookings_at_most_a_day'"
                )
            )
        return {row[0] for row in names}, int(checks or 0)

    try:
        assert await present() == (NEW_INDEXES, 1)
        await asyncio.to_thread(command.downgrade, cfg, BEFORE)
        assert await present() == (set(), 0)
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")
    assert await present() == (NEW_INDEXES, 1)


async def _wait_for_a_blocked_migration(engine: AsyncEngine) -> None:
    async with engine.connect() as conn:
        for _ in range(400):
            if await conn.scalar(text("SELECT count(*) FROM pg_locks WHERE NOT granted")):
                return
            await asyncio.sleep(0.05)
    raise AssertionError("the migration never had to wait")


@pytest.mark.slow
@pytest.mark.parametrize(
    ("first", "then"),
    [
        # A booking (``book_spot``): reads the court's bookings, then inserts one.
        ("SELECT count(*) FROM bookings", "DELETE FROM bookings WHERE false"),
        # A role change or a sport edit: writes its audit row, then reads the bookings.
        (
            "INSERT INTO audit_logs (action_type, target_type, target_id, details) "
            "VALUES ('VERIFICATION_UPDATED', 'user', 'someone', CAST('{}' AS jsonb))",
            "SELECT count(*) FROM bookings",
        ),
        # The nightly purge: deletes queued email, then reads the bookings.
        ("DELETE FROM email_outbox WHERE false", "SELECT count(*) FROM bookings"),
    ],
    ids=["booking", "audit row first", "email row first"],
)
async def test_work_in_progress_is_not_deadlocked_by_the_migration(
    committed_db: CommittedDb, first: str, then: str
) -> None:
    """The deploy migrates while the old revision serves. As one transaction the migration held
    ``bookings`` while it waited for the next table, which deadlocked with anything that had
    written there first and went on to read bookings (and with a booking itself)."""
    engine = committed_db.engine
    cfg = make_alembic_config(engine.url.render_as_string(hide_password=False))

    try:
        await asyncio.to_thread(command.downgrade, cfg, BEFORE)
        async with committed_db.session() as work:
            await work.execute(text(first))
            upgrade = asyncio.create_task(asyncio.to_thread(command.upgrade, cfg, REVISION))
            try:
                await _wait_for_a_blocked_migration(engine)
                await work.execute(text(then))
                await work.commit()
            finally:
                await work.rollback()
                await upgrade
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")


@pytest.mark.slow
async def test_it_gives_up_rather_than_queue_bookings_behind_an_open_transaction(
    committed_db: CommittedDb,
) -> None:
    """Someone's forgotten session has read ``bookings``. The CHECK needs the table to itself, and
    every new read queues behind that wait, so the migration must stop waiting and fail."""
    engine = committed_db.engine
    cfg = make_alembic_config(engine.url.render_as_string(hide_password=False))

    try:
        await asyncio.to_thread(command.downgrade, cfg, BEFORE)
        async with committed_db.session() as forgotten:
            await forgotten.execute(text("SELECT count(*) FROM bookings"))
            upgrade = asyncio.create_task(asyncio.to_thread(command.upgrade, cfg, REVISION))
            try:
                done, _ = await asyncio.wait({upgrade}, timeout=30)
            finally:
                await forgotten.rollback()
            [error] = await asyncio.gather(upgrade, return_exceptions=True)
        assert done, "the migration was still waiting"
        assert "lock timeout" in str(error)
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")


@pytest.mark.slow
async def test_an_index_build_waits_for_a_writer_longer_than_the_lock_timeout(
    committed_db: CommittedDb,
) -> None:
    """A concurrent build blocks nobody while it waits, so the 5 second limit ends before it."""
    engine = committed_db.engine
    cfg = make_alembic_config(engine.url.render_as_string(hide_password=False))

    try:
        await asyncio.to_thread(command.downgrade, cfg, BEFORE)
        async with committed_db.session() as writer:
            await _insert_audit(writer, "user", "someone", {})
            upgrade = asyncio.create_task(asyncio.to_thread(command.upgrade, cfg, REVISION))
            try:
                await _wait_for_a_blocked_migration(engine)
                await asyncio.sleep(6)
                await writer.commit()
            finally:
                await writer.rollback()
                await upgrade
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")


@pytest.mark.slow
async def test_an_interrupted_migration_can_be_run_again(committed_db: CommittedDb) -> None:
    """Each step commits on its own, so a failed run leaves some done; an interrupted concurrent
    build also leaves an unusable index under the name."""
    engine = committed_db.engine
    cfg = make_alembic_config(engine.url.render_as_string(hide_password=False))

    try:
        await asyncio.to_thread(command.downgrade, cfg, BEFORE)
        async with engine.begin() as conn:
            await conn.execute(
                text("ALTER TABLE bookings ADD CONSTRAINT ck_bookings_at_most_a_day CHECK (true)")
            )
            await conn.execute(text("CREATE INDEX idx_audit_logs_target ON audit_logs (id)"))

        await asyncio.to_thread(command.upgrade, cfg, REVISION)

        async with engine.connect() as conn:
            index = await conn.scalar(
                text("SELECT indexdef FROM pg_indexes WHERE indexname = 'idx_audit_logs_target'")
            )
            check = await conn.scalar(
                text(
                    "SELECT pg_get_constraintdef(oid) || ' ' || convalidated FROM pg_constraint "
                    "WHERE conname = 'ck_bookings_at_most_a_day'"
                )
            )
            unusable = await conn.scalar(text("SELECT count(*) FROM pg_index WHERE NOT indisvalid"))
        assert "(target_type, target_id)" in str(index)
        assert "24:00:00" in str(check)
        assert str(check).endswith("true")
        assert unusable == 0
    finally:
        await asyncio.to_thread(command.upgrade, cfg, "head")


async def test_a_booking_cannot_last_more_than_a_day(db_session: AsyncSession) -> None:
    student = await make_student(db_session)
    court = await make_venue(db_session)
    await make_booking(db_session, student, court, NOON, end=NOON + timedelta(hours=24))

    with pytest.raises(IntegrityError) as refused:
        await make_booking(
            db_session,
            student,
            court,
            NOON + timedelta(days=3),
            end=NOON + timedelta(days=4, seconds=1),
        )

    assert constraint_name(refused.value) == "ck_bookings_at_most_a_day"


async def test_a_day_long_booking_still_counts_at_its_last_minute(
    db_session: AsyncSession,
) -> None:
    """The overlap queries look back 24 hours: the longest booking must still be found."""
    student = await make_student(db_session)
    court = await make_venue(db_session)
    await make_booking(db_session, student, court, NOON, end=NOON + timedelta(hours=24))
    last_minute = NOON + timedelta(hours=23, minutes=59)

    found = await count_confirmed_overlapping(
        db_session, court.id, last_minute, last_minute + timedelta(hours=1)
    )
    later = await make_student(db_session)
    await make_booking(db_session, later, court, last_minute)
    upcoming, _ = await list_my_bookings(db_session, later.id, NOON, past_limit=5)

    assert found == 1
    assert [row.booked_count for row in upcoming] == [2]
