"""Block preemption against bookings and other blocks, with real transactions (#58, #59).

The block transaction holds the court row (``lock_venues``), so a booking that arrives meanwhile
waits for it and then sees the committed block; two blocks on one court run one after the other
and cancel each booking exactly once.
"""

import asyncio

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.models import AdminBlock, Booking, EmailOutbox
from app.models.enums import BookingStatus
from app.services.blocks_preemption import lock_venues, preempt
from tests.concurrency.harness import (
    Race,
    at,
    outcome,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]


async def test_booking_waits_for_the_block_then_is_refused(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=4)
        old = await make_student(setup)
        newcomer = await make_student(setup)
        admin = await make_staff(setup)
        existing = await make_booking(setup, old, court, at(10))
        await setup.commit()

    async with committed_db.session() as blocker:
        await lock_venues(blocker, [court.id])
        late = race.start_booking((newcomer, court.id, at(10)))
        await wait_until_lock_waiters(migrated_engine, 1)
        blocker.add(
            AdminBlock(
                venue_id=court.id,
                block_date=at(10).date(),
                start_time=at(10),
                end_time=at(11),
                reason="Practice",
                created_by=admin.id,
            )
        )
        await blocker.flush()
        result = await preempt(
            blocker,
            intervals=[(at(10), at(11))],
            venue_ids=[court.id],
            reason="Practice",
            now=at(8),
        )
        await blocker.commit()

    assert result.cancelled_booking_ids == [existing.id]
    status, code = outcome(await late)
    assert (status, code) == (409, ErrorCode.SLOT_UNAVAILABLE)
    async with committed_db.session() as check:
        assert (
            await check.scalar(
                select(func.count()).where(Booking.status == BookingStatus.CONFIRMED)
            )
        ) == 0
        assert await check.scalar(select(func.count()).select_from(EmailOutbox)) == 1


async def test_two_blocks_on_one_court_cancel_each_booking_once(
    committed_db: CommittedDb,
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=4)
        students = [await make_student(setup) for _ in range(3)]
        for student in students:
            await make_booking(setup, student, court, at(10))
        await setup.commit()

    async def block() -> int:
        async with committed_db.session() as session:
            await lock_venues(session, [court.id])
            result = await preempt(
                session,
                intervals=[(at(10), at(11))],
                venue_ids=[court.id],
                reason="Practice",
                now=at(8),
            )
            await session.commit()
            return result.affected_bookings_count

    counts = await asyncio.gather(block(), block())

    assert sorted(counts) == [0, 3]
    async with committed_db.session() as check:
        assert await check.scalar(select(func.count()).select_from(EmailOutbox)) == 3
