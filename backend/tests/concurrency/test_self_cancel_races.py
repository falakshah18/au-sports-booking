"""``POST /bookings/{id}/cancel`` races on real PostgreSQL (#52; booking-engine.md §4).

A self-cancel locks the booking row ``FOR UPDATE`` and re-reads it under the lock, so exactly
one transition of a ``CONFIRMED`` booking wins. A losing self-cancel of the same student finds
their own cancel and gets the same ``200`` with nothing written again (idempotent, 23 Dec 2026);
one that loses to staff or a block is told it is already cancelled
(``409 BOOKING_ALREADY_CANCELLED``), never that it is too late. The staff
override (#56/#57) is not on main yet:
``test_a_change_committed_while_waiting_wins`` stands in for it by holding the row lock in its
own transaction, as the override and every bulk cancellation do, and committing a staff status
while the self-cancel waits. Closing a court (#66) is a real bulk cancellation that can race a
self-cancel: one of them wins, and the student is emailed at most once.
"""

import asyncio

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.core.time import now_ist
from app.models import Booking
from app.models.enums import BookingStatus
from app.models.user import User
from tests.concurrency.harness import (
    Race,
    assert_invariants,
    at,
    attempts,
    tally,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

ATTEMPTS = attempts()
ALREADY_CANCELLED = (409, ErrorCode.BOOKING_ALREADY_CANCELLED)


async def _cancel(race: Race, user: User, booking_id: object) -> httpx.Response:
    async with race.client(user) as client:
        return await client.post(f"/api/v1/bookings/{booking_id}/cancel", json={})


async def _status(engine: AsyncEngine, booking_id: object) -> str:
    async with engine.connect() as conn:
        row = await conn.execute(
            text("SELECT status FROM bookings WHERE id = :id"), {"id": booking_id}
        )
        return str(row.scalar_one())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.concurrency_fast
async def test_two_tabs_cancelling_one_spot_cancel_it_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        booking = await make_booking(setup, student, court, at(17))
        await setup.commit()

    responses = await race.together(*(_cancel(race, student, booking.id) for _ in range(3)))

    # Every tab is told it worked; the booking changed once, so all three bodies are the same.
    assert tally(responses) == {(200, None): 3}
    assert len({r.content for r in responses}) == 1
    assert await _status(migrated_engine, booking.id) == "CANCELLED_BY_USER"


async def _count(engine: AsyncEngine, sql: str) -> int:
    async with engine.connect() as conn:
        return int((await conn.execute(text(sql))).scalar_one())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.concurrency_fast
async def test_a_staff_members_tabs_cancelling_their_spot_audit_it_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """A staff self-cancel writes ``BOOKING_STAFF_SELF_CANCELLED`` (ADR-017): one row for the
    cancel that won, none for the tabs that found it done, and no email at all."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        staff = await make_staff(setup)
        booking = await make_booking(setup, staff, court, at(17))
        await setup.commit()

    responses = await race.together(*(_cancel(race, staff, booking.id) for _ in range(3)))

    assert tally(responses) == {(200, None): 3}
    assert await _status(migrated_engine, booking.id) == "CANCELLED_BY_USER"
    assert await _count(migrated_engine, "SELECT count(*) FROM audit_logs") == 1
    assert await _count(migrated_engine, "SELECT count(*) FROM email_outbox") == 0


STAFF_CHANGES = {
    "CANCELLED_BY_ADMIN": (
        "UPDATE bookings SET status = 'CANCELLED_BY_ADMIN', "
        "cancellation_reason = 'Court repairs' WHERE id = :id"
    ),
}


@pytest.mark.parametrize("staff_status", sorted(STAFF_CHANGES))
async def test_a_change_committed_while_waiting_wins(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, staff_status: str
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=2)
        student = await make_student(setup)
        booking = await make_booking(setup, student, court, at(17))
        await setup.commit()

    async with committed_db.session() as staff:
        locked = await staff.scalar(
            select(Booking).where(Booking.id == booking.id).with_for_update()
        )
        assert locked is not None and locked.status is BookingStatus.CONFIRMED
        pending = asyncio.create_task(_cancel(race, student, booking.id))
        await wait_until_lock_waiters(migrated_engine, 1)  # the self-cancel waits on the row
        await staff.execute(text(STAFF_CHANGES[staff_status]), {"id": booking.id})
        await staff.commit()

    response = await asyncio.wait_for(pending, timeout=10)
    assert (response.status_code, response.json()["error_code"]) == ALREADY_CANCELLED
    assert await _status(migrated_engine, booking.id) == staff_status


async def test_a_cancel_racing_a_booking_of_the_last_spot_keeps_the_invariants(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """The freed spot may or may not go to the racer; capacity and spot numbers always hold."""
    for _ in ATTEMPTS:
        async with committed_db.session() as setup:
            await make_settings(setup)
            court = await make_venue(setup, capacity=1)
            holder = await make_student(setup)
            booking = await make_booking(setup, holder, court, at(17))
            racer = await make_student(setup)
            await setup.commit()

        cancelled, booked = await race.together(
            _cancel(race, holder, booking.id), race.book(racer, court.id, at(17))
        )

        assert cancelled.status_code == 200, cancelled.text
        assert (booked.status_code, booked.json().get("error_code")) in {
            (201, None),
            (409, ErrorCode.SLOT_FULL),
        }
        await assert_invariants(migrated_engine, now=now_ist())


async def _block(race: Race, admin: User, venue_id: int) -> httpx.Response:
    """A block over the 17:00 game: it cancels the bookings it covers (the court closure of old)."""
    async with race.client(admin) as client:
        return await client.post(
            "/api/v1/admin/blocks",
            json={
                "venue_ids": [venue_id],
                "start_time": "17:00",
                "end_time": "18:00",
                "reason": "Court repairs",
                "dates": ["2026-12-14"],
            },
        )


async def _emails(engine: AsyncEngine) -> int:
    async with engine.connect() as conn:
        return int((await conn.execute(text("SELECT count(*) FROM email_outbox"))).scalar_one())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_a_cancel_racing_a_block_changes_the_booking_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        booking = await make_booking(setup, student, court, at(17))
        admin = await make_staff(setup)
        await setup.commit()

    cancelled, blocked = await race.together(
        _cancel(race, student, booking.id), _block(race, admin, court.id)
    )

    assert blocked.status_code == 201, blocked.text
    status, emails = await _status(migrated_engine, booking.id), await _emails(migrated_engine)
    if cancelled.status_code == 200:
        assert (status, emails) == ("CANCELLED_BY_USER", 0)  # nothing left for the block
    else:
        assert (cancelled.status_code, cancelled.json()["error_code"]) == ALREADY_CANCELLED
        assert (status, emails) == ("CANCELLED_BY_ADMIN", 1)
    await assert_invariants(migrated_engine, now=now_ist())
