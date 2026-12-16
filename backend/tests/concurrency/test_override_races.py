"""Staff overrides racing students and each other, through the real API (#59, scenarios 7 and 9).

``POST /admin/bookings/{id}/override`` (#56, #57) and ``POST /bookings/{id}/cancel`` (#52) both
lock the booking row ``FOR UPDATE`` and re-read it under the lock, and an undo locks the court
(users -> sports -> venues -> bookings), so exactly one change of a booking wins and a spot is
never given twice. Every request runs in its own session (``Race``); the clock is frozen at
16:20 on the day of a 16:00 game, when a no-show may be marked and a freshly made booking can
still be cancelled inside its 3-minute grace.
"""

import asyncio

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.core.time import now_ist
from app.models.enums import BookingStatus, Role
from app.models.user import User
from app.repositories import users as users_repo
from tests.concurrency.harness import (
    LOCK_WAIT_TIMEOUT_SECONDS,
    Race,
    assert_invariants,
    at,
    attempts,
    confirmed_spots,
    outcome,
    tally,
)
from tests.conftest import CommittedDb, FreezeTime
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

ATTEMPTS = attempts()
GAME_RUNNING = "2026-12-14T16:20:00+05:30"
OK = (200, None)
INVALID_OVERRIDE = (400, ErrorCode.INVALID_OVERRIDE)
SLOT_FULL = (409, ErrorCode.SLOT_FULL)
CANCEL_CLOSED = (400, ErrorCode.CANCELLATION_WINDOW_CLOSED)
REASON = "Court lights are out"


async def _override(
    race: Race, staff: User, booking_id: object, action: str, reason: str | None = None
) -> httpx.Response:
    async with race.client(staff) as client:
        return await client.post(
            f"/api/v1/admin/bookings/{booking_id}/override",
            json={"action": action, "reason": reason},
        )


async def _self_cancel(race: Race, student: User, booking_id: object) -> httpx.Response:
    async with race.client(student) as client:
        return await client.post(f"/api/v1/bookings/{booking_id}/cancel", json={})


async def _count(engine: AsyncEngine, table: str, where: str = "true") -> int:
    async with engine.connect() as conn:
        result = await conn.execute(text(f"SELECT count(*) FROM {table} WHERE {where}"))  # noqa: S608
        return int(result.scalar_one())


async def _status(engine: AsyncEngine, booking_id: object) -> str:
    async with engine.connect() as conn:
        row = await conn.execute(
            text("SELECT status FROM bookings WHERE id = :id"), {"id": booking_id}
        )
        return str(row.scalar_one())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.concurrency_fast
async def test_undo_no_show_racing_a_booking_of_the_freed_spot_has_one_winner(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    frozen_time: FreezeTime,
    attempt: int,
) -> None:
    """Scenario 7: the no-show's spot is the court's last; the undo and a walk-in want it."""
    frozen_time(GAME_RUNNING)
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        no_show = await make_booking(
            setup, await make_student(setup), court, at(16), status=BookingStatus.NO_SHOW
        )
        walk_in = await make_student(setup)
        staff = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        await setup.commit()

    undo, booked = await race.together(
        _override(race, staff, no_show.id, "UNDO_NO_SHOW"), race.book(walk_in, court.id, at(16))
    )

    got = {
        (undo.status_code, undo.json().get("error_code")),
        (booked.status_code, booked.json().get("error_code")),
    }
    assert got in ({OK, SLOT_FULL}, {(201, None), SLOT_FULL}), got
    assert (undo.status_code == 200) != (booked.status_code == 201)
    assert len(await confirmed_spots(migrated_engine, court.id, at(16))) == 1
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.concurrency_fast
async def test_two_undos_for_one_free_spot_give_one_200_and_one_slot_full(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    frozen_time: FreezeTime,
    attempt: int,
) -> None:
    frozen_time(GAME_RUNNING)
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        first = await make_booking(
            setup, await make_student(setup), court, at(16), status=BookingStatus.NO_SHOW
        )
        second = await make_booking(
            setup, await make_student(setup), court, at(16), status=BookingStatus.NO_SHOW
        )
        ravi = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()

    responses = await race.together(
        _override(race, ravi, first.id, "UNDO_NO_SHOW"),
        _override(race, sonia, second.id, "UNDO_NO_SHOW"),
    )

    assert tally(responses) == {OK: 1, SLOT_FULL: 1}
    assert len(await confirmed_spots(migrated_engine, court.id, at(16))) == 1
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_two_staff_marking_the_same_no_show_give_one_200_and_one_400(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    frozen_time: FreezeTime,
    attempt: int,
) -> None:
    frozen_time(GAME_RUNNING)
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=2)
        booking = await make_booking(setup, await make_student(setup), court, at(16))
        ravi = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()

    responses = await race.together(
        _override(race, ravi, booking.id, "NO_SHOW"), _override(race, sonia, booking.id, "NO_SHOW")
    )

    assert tally(responses) == {OK: 1, INVALID_OVERRIDE: 1}
    assert await _status(migrated_engine, booking.id) == "NO_SHOW"
    assert await _count(migrated_engine, "audit_logs", "action_type = 'BOOKING_NO_SHOW'") == 1
    assert await _count(migrated_engine, "email_outbox") == 0
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.concurrency_fast
async def test_student_cancel_racing_staff_cancel_has_one_winner(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    frozen_time: FreezeTime,
    attempt: int,
) -> None:
    frozen_time(GAME_RUNNING)
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        booking = await make_booking(setup, student, court, at(16))
        staff = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()

    own, theirs = await race.together(
        _self_cancel(race, student, booking.id),
        _override(race, staff, booking.id, "CANCEL", REASON),
    )

    results = {
        (own.status_code, own.json().get("error_code")),
        (theirs.status_code, theirs.json().get("error_code")),
    }
    status = await _status(migrated_engine, booking.id)
    if own.status_code == 200:
        assert (theirs.status_code, theirs.json()["error_code"]) == INVALID_OVERRIDE, results
        assert status == "CANCELLED_BY_USER"
        assert (
            await _count(
                migrated_engine, "audit_logs", "action_type = 'BOOKING_CANCELLED_BY_STAFF'"
            )
            == 0
        )
    else:
        assert theirs.status_code == 200, theirs.text
        assert (own.status_code, own.json()["error_code"]) == CANCEL_CLOSED, results
        assert status == "CANCELLED_BY_ADMIN"
        assert (
            await _count(
                migrated_engine, "audit_logs", "action_type = 'BOOKING_CANCELLED_BY_STAFF'"
            )
            == 1
        )
    # The staff cancel queues one email; the student's own cancel none. Never more than one.
    assert await _count(migrated_engine, "email_outbox") == (0 if own.status_code == 200 else 1)
    # The quota and the spot came back: nothing is left CONFIRMED.
    assert await confirmed_spots(migrated_engine, court.id, at(16)) == []
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_student_cancel_racing_a_staff_no_show_has_one_winner(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    frozen_time: FreezeTime,
    attempt: int,
) -> None:
    frozen_time(GAME_RUNNING)
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        booking = await make_booking(setup, student, court, at(16))
        staff = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        await setup.commit()

    own, theirs = await race.together(
        _self_cancel(race, student, booking.id), _override(race, staff, booking.id, "NO_SHOW")
    )

    status = await _status(migrated_engine, booking.id)
    if own.status_code == 200:
        assert (theirs.status_code, theirs.json()["error_code"]) == INVALID_OVERRIDE
        assert status == "CANCELLED_BY_USER"
    else:
        assert theirs.status_code == 200, theirs.text
        assert (own.status_code, own.json()["error_code"]) == CANCEL_CLOSED
        assert status == "NO_SHOW"
    assert await _count(migrated_engine, "email_outbox") == 0
    await assert_invariants(migrated_engine, now=now_ist())


async def test_block_saves_and_no_show_marks_never_wait_for_a_role_change_in_flight(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, frozen_time: FreezeTime
) -> None:
    """Scenario 16: a staff role change holds every Super admin row FOR NO KEY UPDATE (#68).

    A block save and a no-show mark by Super admins only take FOR KEY SHARE on their own rows
    (the audit ``actor_id``, ``no_show_by``, ``created_by`` foreign keys), which does not conflict,
    so both commit while the role change is still open; nobody waits and nothing deadlocks.
    """
    frozen_time(GAME_RUNNING)
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=2)
        played = await make_booking(setup, await make_student(setup), court, at(16))
        later = await make_booking(setup, await make_student(setup), court, at(17))
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()
    block = {
        "venue_ids": [court.id],
        "start_time": "17:00",
        "end_time": "18:00",
        "reason": "Practice",
        "dates": ["2026-12-14"],
    }

    async with committed_db.session() as role_change:
        assert len(await users_repo.lock_super_admins_for_no_key_update(role_change)) == 2
        async with race.client(sonia) as client:
            blocked, marked = await asyncio.wait_for(
                asyncio.gather(
                    client.post("/api/v1/admin/blocks", json=block),
                    _override(race, ravi, played.id, "NO_SHOW"),
                ),
                LOCK_WAIT_TIMEOUT_SECONDS / 2,
            )
        await role_change.rollback()

    assert blocked.status_code == 201, blocked.text
    assert outcome(marked) == OK, marked.text
    assert await _status(migrated_engine, played.id) == "NO_SHOW"
    assert await _status(migrated_engine, later.id) == "CANCELLED_BY_ADMIN"
    await assert_invariants(migrated_engine, now=now_ist())
