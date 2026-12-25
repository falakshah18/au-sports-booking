"""A sport edit is not starved by steady booking traffic (booking-engine.md, lock order).

A booking holds the sport row ``FOR SHARE``. PostgreSQL lets a new ``FOR SHARE`` join the current
holders even while a ``FOR UPDATE`` waits, so with bookings overlapping one another, closing or
editing a sport waited until ``statement_timeout`` and answered 500. A booking that arrives while
an edit waits must go after it.
"""

import asyncio
from collections.abc import Awaitable, Callable

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.sports import lock_sport_for_update, lock_sport_shared
from tests.conftest import CommittedDb
from tests.factories import make_sport

pytestmark = [pytest.mark.db, pytest.mark.slow]

POLL_SECONDS = 0.05
POLLS = 400


async def _wait_until(check: Callable[[], Awaitable[bool]]) -> None:
    for _ in range(POLLS):
        if await check():
            return
        await asyncio.sleep(POLL_SECONDS)
    pytest.fail("timed out waiting for a blocked transaction")


async def _pid(session: AsyncSession) -> int:
    return int((await session.execute(text("SELECT pg_backend_pid()"))).scalar_one())


def _waiting_or_done(
    db: CommittedDb, pid: int, task: "asyncio.Task[None]"
) -> Callable[[], Awaitable[bool]]:
    async def check() -> bool:
        if task.done():
            return True
        async with db.engine.connect() as conn:
            event = await conn.scalar(
                text("SELECT wait_event_type FROM pg_stat_activity WHERE pid = :pid"),
                {"pid": pid},
            )
        return bool(event == "Lock")

    return check


async def _two_sports(db: CommittedDb) -> tuple[int, int]:
    async with db.session() as setup:
        first, second = await make_sport(setup), await make_sport(setup)
        await setup.commit()
    return first.id, second.id


async def test_a_booking_that_arrives_while_an_edit_waits_goes_after_it(
    committed_db: CommittedDb,
) -> None:
    sport_id, _ = await _two_sports(committed_db)
    in_flight, edit, late = (committed_db.session() for _ in range(3))
    edit_pid, late_pid = await _pid(edit), await _pid(late)
    assert await lock_sport_shared(in_flight, sport_id) is not None
    order: list[str] = []

    async def run_edit() -> None:
        assert await lock_sport_for_update(edit, sport_id) is not None
        order.append("edit")
        await edit.commit()

    async def run_late_booking() -> None:
        assert await lock_sport_shared(late, sport_id) is not None
        order.append("late booking")
        await late.commit()

    edit_task = asyncio.create_task(run_edit())
    await _wait_until(_waiting_or_done(committed_db, edit_pid, edit_task))
    late_task = asyncio.create_task(run_late_booking())
    await _wait_until(_waiting_or_done(committed_db, late_pid, late_task))
    await in_flight.commit()
    await asyncio.wait_for(asyncio.gather(edit_task, late_task), timeout=10)

    assert order == ["edit", "late booking"]


async def test_bookings_of_one_sport_still_run_side_by_side(committed_db: CommittedDb) -> None:
    sport_id, _ = await _two_sports(committed_db)
    first, second = committed_db.session(), committed_db.session()

    assert await lock_sport_shared(first, sport_id) is not None
    assert await asyncio.wait_for(lock_sport_shared(second, sport_id), timeout=5) is not None


async def test_a_waiting_edit_does_not_hold_up_another_sport(committed_db: CommittedDb) -> None:
    sport_id, other_id = await _two_sports(committed_db)
    in_flight, edit, other = (committed_db.session() for _ in range(3))
    edit_pid = await _pid(edit)
    assert await lock_sport_shared(in_flight, sport_id) is not None

    async def run_edit() -> None:
        await lock_sport_for_update(edit, sport_id)
        await edit.commit()

    edit_task = asyncio.create_task(run_edit())
    await _wait_until(_waiting_or_done(committed_db, edit_pid, edit_task))

    assert await asyncio.wait_for(lock_sport_shared(other, other_id), timeout=5) is not None

    await in_flight.commit()
    await asyncio.wait_for(edit_task, timeout=10)


async def test_an_unknown_sport_is_still_none(committed_db: CommittedDb) -> None:
    async with committed_db.session() as session:
        assert await lock_sport_shared(session, 32_000) is None
        assert await lock_sport_for_update(session, 32_000) is None
