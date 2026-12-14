"""``PATCH /admin/venues`` and ``/admin/sports`` against the locks bookings hold (#66).

A held lock in a separate transaction stands in for a booking in flight; PostgreSQL reports the
waiter in ``pg_stat_activity``, so nothing relies on timing.
"""

import asyncio

import httpx
import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.time import now_ist
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import AuditAction, BookingStatus, Role
from app.repositories import sports as sports_repo
from tests.concurrency.harness import (
    LOCK_WAIT_TIMEOUT_SECONDS,
    Race,
    assert_invariants,
    at,
    outcome,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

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


# --- attacks: writers racing writers and bookings ------------------------------------------------

LOCK_SPORT = text("SELECT id FROM sports WHERE id = :id FOR UPDATE")


async def _patch(race: Race, admin: User, path: str, body: dict[str, object]) -> httpx.Response:
    async with race.client(admin) as client:
        return await client.patch(path, json=body)


async def _post(race: Race, admin: User, path: str, body: dict[str, object]) -> httpx.Response:
    async with race.client(admin) as client:
        return await client.post(path, json=body)


async def test_a_sport_name_in_another_case_waits_for_a_creation_in_flight_and_is_a_duplicate(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """Without the name lock both would commit: ``uq_sports_name`` compares exact names only."""
    admin, _sport, _a, _b = await _setup(committed_db)

    async with committed_db.session() as other:
        await sports_repo.lock_sport_names(other)
        await make_sport(other, name="Squash")
        task = asyncio.create_task(_post(race, admin, "/api/v1/admin/sports", {"name": "SQUASH"}))
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await other.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (409, "DUPLICATE_RESOURCE")


async def test_a_court_rename_waits_for_another_rename_in_the_sport_and_is_a_duplicate(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """Court renames hold the sport only ``FOR SHARE``; the per-sport name lock serialises them."""
    admin, sport, court_a, court_b = await _setup(committed_db)

    async with committed_db.session() as other:
        await other.execute(SHARE_SPORT, {"id": sport.id})
        await sports_repo.lock_venue_names(other, sport.id)
        await other.execute(
            text("UPDATE venues SET name = 'Court 9' WHERE id = :id"), {"id": court_a.id}
        )
        task = asyncio.create_task(
            _patch(race, admin, f"/api/v1/admin/venues/{court_b.id}", {"name": "court 9"})
        )
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await other.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (409, "DUPLICATE_RESOURCE")


async def test_closing_a_court_waits_for_a_booking_in_flight_then_cancels_it(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """The booking commits first, so the closure must see it, cancel it and email the student."""
    admin, sport, court_a, _court_b = await _setup(committed_db)
    async with committed_db.session() as setup:
        student = await make_student(setup)
        await setup.commit()

    async with committed_db.session() as booking_tx:
        await booking_tx.execute(SHARE_SPORT, {"id": sport.id})
        await booking_tx.execute(LOCK_VENUE, {"id": court_a.id})
        booking = await make_booking(booking_tx, student, court_a, at(10))
        task = asyncio.create_task(
            _patch(race, admin, f"/api/v1/admin/venues/{court_a.id}", {"is_active": False})
        )
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await booking_tx.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (200, None)
    async with committed_db.session() as check:
        row = await check.get(Booking, booking.id)
        assert row is not None
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN
        [audit] = (await check.scalars(select(AuditLog))).all()
        assert audit.details["cancelled_booking_ids"] == [str(booking.id)]
        assert len((await check.scalars(select(EmailOutbox))).all()) == 1
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("action", ["add", "reopen"])
async def test_a_court_is_never_added_or_reopened_under_a_sport_closing_in_flight(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, action: str
) -> None:
    admin, sport, _court_a, court_b = await _setup(committed_db)
    async with committed_db.session() as setup:
        await setup.execute(
            text("UPDATE venues SET is_active = false WHERE id = :id"), {"id": court_b.id}
        )
        await setup.commit()

    async with committed_db.session() as closing:
        await closing.execute(LOCK_SPORT, {"id": sport.id})
        await closing.execute(
            text("UPDATE sports SET is_active = false WHERE id = :id"), {"id": sport.id}
        )
        request = (
            _post(race, admin, "/api/v1/admin/venues", {"sport_id": sport.id, "name": "Court 9"})
            if action == "add"
            else _patch(race, admin, f"/api/v1/admin/venues/{court_b.id}", {"is_active": True})
        )
        task = asyncio.create_task(request)
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await closing.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (409, "SPORT_INACTIVE")
    async with committed_db.session() as check:
        venues = (await check.scalars(select(Venue))).all()
        assert len(venues) == 2
        assert all(not v.is_active for v in venues if v.id == court_b.id)


async def test_closing_a_court_and_its_sport_at_once_cancels_each_booking_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """No deadlock, whichever wins; together they cancel every booking exactly once."""
    admin, sport, court_a, court_b = await _setup(committed_db)
    async with committed_db.session() as setup:
        ids: set[str] = set()
        for court in (court_a, court_b):
            for hour in (9, 10):
                student = await make_student(setup)
                ids.add(str((await make_booking(setup, student, court, at(hour))).id))
        await setup.commit()

    results = await run_concurrently(
        _patch(race, admin, f"/api/v1/admin/venues/{court_a.id}", {"is_active": False}),
        _patch(race, admin, f"/api/v1/admin/sports/{sport.id}", {"is_active": False}),
    )

    assert [outcome(r) for r in results if isinstance(r, httpx.Response)] == [
        (200, None),
        (200, None),
    ]
    async with committed_db.session() as check:
        audits = (await check.scalars(select(AuditLog))).all()
        cancelled = [i for a in audits for i in a.details["cancelled_booking_ids"]]
        assert sorted(cancelled) == sorted(ids)  # all of them, none twice
        assert {a.action_type for a in audits} == {
            AuditAction.VENUE_UPDATED,
            AuditAction.SPORT_UPDATED,
        }
        emails = (await check.scalars(select(EmailOutbox))).all()
        assert len(emails) == len(ids)  # one student per booking here
    await assert_invariants(migrated_engine, now=now_ist())
