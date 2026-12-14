"""The ``/admin/blocks`` endpoints (#64) racing bookings and each other, with real transactions.

Every request runs in its own session (``Race``). Bookings lock users -> sports -> venues; block
saves lock venues (id ascending) -> the block rows -> bookings (id ascending), a tail of the same
global order, so no pair deadlocks. A held court lock (``gate``) makes the requests queue, and
``wait_until_lock_waiters`` waits until PostgreSQL reports them waiting; there are no sleeps.
"""

import asyncio
import uuid
from datetime import date

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.models import AdminBlock, Booking, EmailOutbox, User
from app.models.enums import BookingStatus
from app.services.blocks_preemption import lock_venues
from tests.concurrency.harness import NOW, Race, assert_invariants, at, outcome
from tests.concurrency.harness import wait_until_lock_waiters as wait_for_waiters
from tests.conftest import CommittedDb
from tests.factories import make_block, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

PATH = "/api/v1/admin/blocks"
TODAY = date(2026, 12, 14)
TOMORROW = date(2026, 12, 15)
TIMEOUT = 30


async def _patch(race: Race, admin: User, block_id: uuid.UUID, **body: object) -> httpx.Response:
    async with race.client(admin) as client:
        return await client.patch(
            f"{PATH}/{block_id}", params={"scope": "series"}, json={**body, "confirm": True}
        )


async def test_a_booking_racing_a_series_edit_never_lands_under_the_block(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """Whichever gets the court first, the booking ends up refused or cancelled, never kept."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=4)
        admin = await make_staff(setup)
        student = await make_student(setup)
        group = uuid.uuid4()
        first = await make_block(
            setup, court, at(8), at(9), recurrence_group_id=group, created_by=admin
        )
        await make_block(
            setup, court, at(8, 15), at(9, 15), recurrence_group_id=group, created_by=admin
        )
        await setup.commit()

    async with committed_db.session() as gate:
        await lock_venues(gate, [court.id])
        booking = race.start_booking((student, court.id, at(10)))
        await wait_for_waiters(migrated_engine, 1)
        edit = asyncio.create_task(
            _patch(race, admin, first.id, start_time="10:00", end_time="11:00")
        )
        await wait_for_waiters(migrated_engine, 2)
        await gate.commit()
    booked, edited = await asyncio.wait_for(asyncio.gather(booking, edit), TIMEOUT)

    assert edited.status_code == 200, edited.text
    if booked.status_code == 201:
        assert edited.json()["affected_bookings_count"] == 1
    else:
        assert outcome(booked) == (409, ErrorCode.SLOT_UNAVAILABLE)
        assert edited.json()["affected_bookings_count"] == 0
    await assert_invariants(migrated_engine, now=at(7))
    async with committed_db.session() as check:
        confirmed = select(func.count()).where(Booking.status == BookingStatus.CONFIRMED)
        assert await check.scalar(confirmed) == 0


async def test_two_overlapping_creates_on_one_court_give_one_201_and_one_409(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup)
        admin = await make_staff(setup)
        await setup.commit()

    async def create(start: str, end: str) -> httpx.Response:
        async with race.client(admin) as client:
            return await client.post(
                PATH,
                json={
                    "venue_ids": [court.id],
                    "start_time": start,
                    "end_time": end,
                    "reason": "Practice",
                    "dates": [TOMORROW.isoformat()],
                },
            )

    async with committed_db.session() as gate:
        await lock_venues(gate, [court.id])
        one = asyncio.create_task(create("16:00", "17:00"))
        two = asyncio.create_task(create("16:30", "17:30"))
        await wait_for_waiters(migrated_engine, 2)
        await gate.commit()
    responses = await asyncio.wait_for(asyncio.gather(one, two), TIMEOUT)

    assert sorted(outcome(r) for r in responses) == [
        (201, None),
        (409, ErrorCode.SLOT_UNAVAILABLE),
    ]
    async with committed_db.session() as check:
        assert await check.scalar(select(func.count()).select_from(AdminBlock)) == 1


async def test_a_series_delete_racing_a_series_edit_never_500s(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup)
        admin = await make_staff(setup)
        group = uuid.uuid4()
        first = await make_block(
            setup, court, at(16, 15), at(17, 15), recurrence_group_id=group, created_by=admin
        )
        await make_block(
            setup, court, at(16, 16), at(17, 16), recurrence_group_id=group, created_by=admin
        )
        await setup.commit()

    async def delete() -> httpx.Response:
        async with race.client(admin) as client:
            return await client.delete(f"{PATH}/{first.id}", params={"scope": "series"})

    async with committed_db.session() as gate:
        await lock_venues(gate, [court.id])
        removing = asyncio.create_task(delete())
        await wait_for_waiters(migrated_engine, 1)
        editing = asyncio.create_task(_patch(race, admin, first.id, reason="Moved practice"))
        await wait_for_waiters(migrated_engine, 2)
        await gate.commit()
    removed, edited = await asyncio.wait_for(asyncio.gather(removing, editing), TIMEOUT)

    assert removed.status_code == 200, removed.text
    assert removed.json() == {"deleted_count": 2}
    assert outcome(edited) in {(200, None), (404, ErrorCode.NOT_FOUND)}
    async with committed_db.session() as check:
        assert await check.scalar(select(func.count()).select_from(AdminBlock)) == 0


async def test_two_series_edits_at_once_both_apply_in_turn(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """Both wait on the court; the later one re-reads the rows under its lock and wins, so every
    row ends with the same one of the two times, never a mix."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=2)
        admin = await make_staff(setup)
        group = uuid.uuid4()
        first = await make_block(
            setup, court, at(8, 15), at(9, 15), recurrence_group_id=group, created_by=admin
        )
        await make_block(
            setup, court, at(8, 16), at(9, 16), recurrence_group_id=group, created_by=admin
        )
        await setup.commit()

    async with committed_db.session() as gate:
        await lock_venues(gate, [court.id])
        early = asyncio.create_task(
            _patch(race, admin, first.id, start_time="10:00", end_time="11:00")
        )
        await wait_for_waiters(migrated_engine, 1)
        late = asyncio.create_task(
            _patch(race, admin, first.id, start_time="12:00", end_time="13:00")
        )
        await wait_for_waiters(migrated_engine, 2)
        await gate.commit()
    results = await asyncio.wait_for(asyncio.gather(early, late), TIMEOUT)

    assert [r.status_code for r in results] == [200, 200], [r.text for r in results]
    async with committed_db.session() as check:
        rows = (await check.scalars(select(AdminBlock).order_by(AdminBlock.block_date))).all()
        times = [(r.start_time, r.end_time) for r in rows]
        assert times in (
            [(at(10, 15), at(11, 15)), (at(10, 16), at(11, 16))],
            [(at(12, 15), at(13, 15)), (at(12, 16), at(13, 16))],
        )
        assert await check.scalar(select(func.count()).select_from(EmailOutbox)) == 0
    await assert_invariants(migrated_engine, now=at(7))


def test_the_frozen_clock_is_the_harness_one() -> None:
    assert NOW.startswith(TODAY.isoformat())
