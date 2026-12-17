"""Block preemption against bookings, cancels and other blocks, with real transactions (#58, #59).

The block transaction holds the court row (``lock_venues``), so a booking that arrives meanwhile
waits for it and then sees the committed block; two blocks on one court run one after the other
and cancel each booking exactly once, and each booking cites the block that cancelled it (G39).
Locks are taken venues (id ascending) -> bookings (id ascending), the tail of the global order
users -> sports -> venues -> bookings, so no pair of writers can deadlock.
"""

import asyncio
from collections.abc import Sequence
from datetime import datetime, timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errors import ErrorCode
from app.models import AdminBlock, Booking, EmailOutbox, User
from app.models.enums import BookingStatus
from app.services.blocks_preemption import (
    PreemptionResult,
    lock_venues,
    preempt,
    students_notified_by_block,
)
from tests.concurrency.harness import (
    Race,
    at,
    outcome,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

HALF_HOUR = timedelta(minutes=30)


async def _save_block(
    session: AsyncSession,
    admin: User,
    venue_ids: Sequence[int],
    start: datetime,
    end: datetime,
    reason: str = "Practice",
) -> tuple[list[AdminBlock], PreemptionResult]:
    """Block create (#64) in ``session``: lock the courts, write one row per court, preempt."""
    await lock_venues(session, venue_ids)
    blocks = [
        AdminBlock(
            venue_id=venue_id,
            block_date=start.date(),
            start_time=start,
            end_time=end,
            reason=reason,
            created_by=admin.id,
        )
        for venue_id in venue_ids
    ]
    session.add_all(blocks)
    await session.flush()
    result = await preempt(
        session, intervals=[(start, end)], venue_ids=venue_ids, reason=reason, now=at(8)
    )
    return blocks, result


@pytest.mark.concurrency_fast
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
        (block,), result = await _save_block(blocker, admin, [court.id], at(10), at(11))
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
        assert (
            await check.scalar(
                select(Booking.cancelled_by_block_id).where(Booking.id == existing.id)
            )
            == block.id
        )


async def test_two_touching_blocks_on_one_court_cancel_each_booking_once(
    committed_db: CommittedDb,
) -> None:
    """10:00-10:30 and 10:30-11:00 both cover the 10:00-11:00 bookings: whichever block saves
    first cancels all three and is the one they cite; the other finds nothing."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=4)
        admin = await make_staff(setup)
        students = [await make_student(setup) for _ in range(3)]
        for student in students:
            await make_booking(setup, student, court, at(10))
        await setup.commit()

    async def block(start: datetime) -> tuple[AdminBlock, int]:
        async with committed_db.session() as session:
            (row,), result = await _save_block(session, admin, [court.id], start, start + HALF_HOUR)
            await session.commit()
            return row, result.affected_bookings_count

    (first, first_count), (second, second_count) = await asyncio.gather(
        block(at(10)), block(at(10) + HALF_HOUR)
    )

    assert sorted((first_count, second_count)) == [0, 3]
    winner = first if first_count == 3 else second
    async with committed_db.session() as check:
        assert await check.scalar(select(func.count()).select_from(EmailOutbox)) == 3
        cited = (await check.scalars(select(Booking.cancelled_by_block_id))).all()
        assert cited == [winner.id] * 3
        assert await students_notified_by_block(check, [first.id, second.id]) == {
            winner.id: 3,
            (second if winner is first else first).id: 0,
        }


async def test_blocks_naming_courts_in_opposite_orders_do_not_deadlock(
    committed_db: CommittedDb,
) -> None:
    """``lock_venues`` sorts the ids, so [b, a] and [a, b] queue on the same first row."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court_a = await make_venue(setup)
        court_b = await make_venue(setup)
        admin = await make_staff(setup)
        for court in (court_a, court_b):
            await make_booking(setup, await make_student(setup), court, at(10))
        await setup.commit()

    async def block(venue_ids: list[int], start: datetime) -> int:
        async with committed_db.session() as session:
            _, result = await _save_block(session, admin, venue_ids, start, start + HALF_HOUR)
            # Hold the locks a moment so the other transaction is waiting, not finished.
            await asyncio.sleep(0.2)
            await session.commit()
            return result.affected_bookings_count

    counts = await asyncio.wait_for(
        asyncio.gather(
            block([court_b.id, court_a.id], at(10)),
            block([court_a.id, court_b.id], at(10) + HALF_HOUR),
        ),
        timeout=30,
    )

    assert sorted(counts) == [0, 2]


async def test_a_cancel_committed_while_the_block_waits_is_respected(
    committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """A student cancel holds the booking row; preemption waits for it, re-reads the row under
    its lock, and neither cancels it again nor emails that student."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=2)
        admin = await make_staff(setup)
        leaving, staying = await make_student(setup), await make_student(setup)
        cancelling = await make_booking(setup, leaving, court, at(10))
        kept = await make_booking(setup, staying, court, at(10))
        await setup.commit()

    async with committed_db.session() as student:
        await student.execute(
            select(Booking.id).where(Booking.id == cancelling.id).with_for_update()
        )
        await student.execute(
            update(Booking)
            .where(Booking.id == cancelling.id)
            .values(status=BookingStatus.CANCELLED_BY_USER)
        )

        async def block() -> PreemptionResult:
            async with committed_db.session() as session:
                _, result = await _save_block(session, admin, [court.id], at(10), at(11))
                await session.commit()
                return result

        task = asyncio.create_task(block())
        await wait_until_lock_waiters(migrated_engine, 1)
        await student.commit()
        result = await task

    assert result.cancelled_booking_ids == [kept.id]
    async with committed_db.session() as check:
        emails = (await check.scalars(select(EmailOutbox.to_email))).all()
        assert emails == [staying.email]
        row = await check.get_one(Booking, cancelling.id)
        assert row.status is BookingStatus.CANCELLED_BY_USER
        assert row.cancelled_by_block_id is None
