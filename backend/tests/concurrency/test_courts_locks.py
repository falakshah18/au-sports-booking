"""``PATCH /admin/venues`` and ``/admin/sports`` against the locks bookings hold (#66).

A held lock in a separate transaction stands in for a booking in flight; PostgreSQL reports the
waiter in ``pg_stat_activity``, so nothing relies on timing.
"""

import asyncio

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.models import Sport, User, Venue
from app.models.enums import Role
from tests.concurrency.harness import (
    LOCK_WAIT_TIMEOUT_SECONDS,
    Race,
    outcome,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import make_settings, make_sport, make_staff, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

SHARE_SPORT = text("SELECT id FROM sports WHERE id = :id FOR SHARE")
LOCK_VENUE = text("SELECT id FROM venues WHERE id = :id FOR UPDATE")


async def _setup(committed_db: CommittedDb) -> tuple[User, Sport, Venue, Venue]:
    async with committed_db.session() as setup:
        await make_settings(setup)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        sport = await make_sport(setup)
        court_a = await make_venue(setup, sport, capacity=4)
        court_b = await make_venue(setup, sport, capacity=4)
        await setup.commit()
    return admin, sport, court_a, court_b


async def test_a_capacity_change_waits_for_a_booking_holding_the_court(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    admin, sport, court_a, _court_b = await _setup(committed_db)

    async def patch() -> tuple[int, str | None]:
        async with race.client(admin) as client:
            resp = await client.patch(f"/api/v1/admin/venues/{court_a.id}", json={"capacity": 2})
        return outcome(resp)

    async with committed_db.session() as booking:
        await booking.execute(SHARE_SPORT, {"id": sport.id})
        await booking.execute(LOCK_VENUE, {"id": court_a.id})
        task = asyncio.create_task(patch())
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await booking.rollback()

    assert await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS) == (200, None)


async def test_a_court_patch_does_not_wait_for_a_booking_on_another_court(
    race: Race, committed_db: CommittedDb
) -> None:
    admin, sport, court_a, court_b = await _setup(committed_db)

    async with committed_db.session() as booking:
        await booking.execute(SHARE_SPORT, {"id": sport.id})
        await booking.execute(LOCK_VENUE, {"id": court_a.id})
        async with race.client(admin) as client:
            resp = await asyncio.wait_for(
                client.patch(f"/api/v1/admin/venues/{court_b.id}", json={"capacity": 2}), 5
            )
        assert outcome(resp) == (200, None)
        await booking.rollback()


async def test_a_sport_patch_waits_for_a_booking_in_flight(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    admin, sport, court_a, _court_b = await _setup(committed_db)

    async def patch() -> tuple[int, str | None]:
        async with race.client(admin) as client:
            resp = await client.patch(f"/api/v1/admin/sports/{sport.id}", json={"name": "Renamed"})
        return outcome(resp)

    async with committed_db.session() as booking:
        await booking.execute(SHARE_SPORT, {"id": sport.id})
        await booking.execute(LOCK_VENUE, {"id": court_a.id})
        task = asyncio.create_task(patch())
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await booking.rollback()

    assert await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS) == (200, None)
