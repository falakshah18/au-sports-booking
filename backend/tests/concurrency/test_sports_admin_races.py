"""``/admin/sports`` against bookings in flight and against another Super admin (ADR-014).

A held lock in a separate transaction stands in for a booking in flight; PostgreSQL reports the
waiter in ``pg_stat_activity``, so nothing relies on timing. The free races accept either legal
order but never a ``CONFIRMED`` booking on a retired court, a second email or a second audit row.
"""

import asyncio

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.core.time import now_ist
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import AuditAction, BookingStatus, Role
from app.repositories import sports as sports_repo
from tests.concurrency.harness import (
    LOCK_WAIT_TIMEOUT_SECONDS,
    Race,
    assert_invariants,
    at,
    attempts,
    outcome,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

ATTEMPTS = attempts()
SPORTS = "/api/v1/admin/sports"
SHARE_SPORT = text("SELECT id FROM sports WHERE id = :id FOR SHARE")
LOCK_VENUE = text("SELECT id FROM venues WHERE id = :id FOR UPDATE")


async def _setup(
    committed_db: CommittedDb, courts: int = 2
) -> tuple[User, User, Sport, list[Venue]]:
    async with committed_db.session() as setup:
        await make_settings(setup)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        other_admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        sport = await make_sport(setup, name="Badminton")
        venues = [
            await make_venue(setup, sport, name=f"Court {n}", capacity=1)
            for n in range(1, courts + 1)
        ]
        await setup.commit()
    return admin, other_admin, sport, venues


async def _send(
    race: Race, user: User, method: str, path: str, body: dict[str, object]
) -> httpx.Response:
    async with race.client(user) as client:
        return await client.request(method, path, json=body)


# --- against a booking in flight -----------------------------------------------------------------


async def test_a_change_waits_for_a_booking_in_flight_then_cancels_it(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """The booking commits first, so the change must see it, cancel it and email the student."""
    admin, _other, sport, (_c1, c2) = await _setup(committed_db)
    async with committed_db.session() as setup:
        student = await make_student(setup)
        await setup.commit()

    async with committed_db.session() as booking_tx:
        await booking_tx.execute(SHARE_SPORT, {"id": sport.id})
        await booking_tx.execute(LOCK_VENUE, {"id": c2.id})
        booking = await make_booking(booking_tx, student, c2, at(10))
        task = asyncio.create_task(
            _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 1})
        )
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await booking_tx.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (200, None)
    assert resp.json()["cancelled_bookings_count"] == 1
    async with committed_db.session() as check:
        row = await check.get(Booking, booking.id)
        assert row is not None
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN
        assert len((await check.scalars(select(EmailOutbox))).all()) == 1
    await assert_invariants(migrated_engine, now=now_ist())


async def test_adding_a_court_waits_for_a_booking_in_flight_too(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    admin, _other, sport, (c1, _c2) = await _setup(committed_db)

    async with committed_db.session() as booking_tx:
        await booking_tx.execute(SHARE_SPORT, {"id": sport.id})
        await booking_tx.execute(LOCK_VENUE, {"id": c1.id})
        task = asyncio.create_task(
            _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 3})
        )
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await booking_tx.rollback()

    assert outcome(await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)) == (200, None)


async def test_a_booking_that_starts_after_a_change_began_waits_and_is_then_refused(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """A change holds the sport ``FOR UPDATE``; a booking waits, then finds the court retired."""
    _admin, _other, sport, (_c1, c2) = await _setup(committed_db)
    async with committed_db.session() as setup:
        student = await make_student(setup)
        await setup.commit()

    async with committed_db.session() as changing:
        await changing.execute(
            text("SELECT id FROM sports WHERE id = :id FOR UPDATE"), {"id": sport.id}
        )
        await changing.execute(
            text("UPDATE venues SET is_active = false WHERE id = :id"), {"id": c2.id}
        )
        task = asyncio.create_task(race.book(student, c2.id, at(10)))
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await changing.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (409, ErrorCode.SLOT_UNAVAILABLE)
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_a_booking_racing_a_decrease_is_refused_or_made_and_cancelled_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    admin, _other, sport, (_c1, c2) = await _setup(committed_db)
    async with committed_db.session() as setup:
        student = await make_student(setup)
        await setup.commit()

    booked, changed = await race.together(
        race.book(student, c2.id, at(10)),
        _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 1}),
    )

    assert changed.status_code == 200, changed.text
    async with committed_db.session() as check:
        rows = (await check.scalars(select(Booking))).all()
        emails = (await check.scalars(select(EmailOutbox))).all()
    if booked.status_code == 201:
        assert [b.status for b in rows] == [BookingStatus.CANCELLED_BY_ADMIN]
        assert len(emails) == 1
        assert changed.json()["cancelled_bookings_count"] == 1
    else:
        assert outcome(booked) == (409, ErrorCode.SLOT_UNAVAILABLE)
        assert rows == [] and emails == []
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_a_booking_racing_a_sport_closure_is_refused_or_made_and_cancelled_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    admin, _other, sport, (c1, _c2) = await _setup(committed_db)
    async with committed_db.session() as setup:
        student = await make_student(setup)
        await setup.commit()

    booked, closed = await race.together(
        race.book(student, c1.id, at(10)),
        _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"is_active": False}),
    )

    assert closed.status_code == 200, closed.text
    async with committed_db.session() as check:
        rows = (await check.scalars(select(Booking))).all()
        emails = (await check.scalars(select(EmailOutbox))).all()
    if booked.status_code == 201:
        assert [b.status for b in rows] == [BookingStatus.CANCELLED_BY_ADMIN]
        assert [e.payload["cause"] for e in emails] == ["SPORT_CLOSED"]
    else:
        assert outcome(booked) == (409, ErrorCode.SLOT_UNAVAILABLE)
        assert rows == [] and emails == []
    await assert_invariants(migrated_engine, now=now_ist())


# --- two Super admins at once --------------------------------------------------------------------


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_two_super_admins_submitting_the_same_decrease_cancel_and_email_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    admin, other, sport, (_c1, c2, c3) = await _setup(committed_db, courts=3)
    async with committed_db.session() as setup:
        for court in (c2, c3):
            await make_booking(setup, await make_student(setup), court, at(10))
        await setup.commit()

    first, second = await race.together(
        _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 1}),
        _send(race, other, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 1}),
    )

    assert (first.status_code, second.status_code) == (200, 200)
    assert sorted(
        (first.json()["cancelled_bookings_count"], second.json()["cancelled_bookings_count"])
    ) == [0, 2]
    async with committed_db.session() as check:
        assert len((await check.scalars(select(EmailOutbox))).all()) == 2
        audits = (await check.scalars(select(AuditLog))).all()
        assert [a.action_type for a in audits] == [AuditAction.SPORT_UPDATED]
        open_courts = await check.scalar(
            select(func.count()).where(Venue.sport_id == sport.id, Venue.is_active.is_(True))
        )
        assert open_courts == 1
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_two_super_admins_raising_the_number_never_make_a_court_twice(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    admin, other, sport, _courts = await _setup(committed_db, courts=2)

    responses = await race.together(
        _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 5}),
        _send(race, other, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 5}),
    )

    assert [r.status_code for r in responses] == [200, 200]
    async with committed_db.session() as check:
        names = sorted(
            (await check.scalars(select(Venue.name).where(Venue.sport_id == sport.id))).all()
        )
        assert names == ["Court 1", "Court 2", "Court 3", "Court 4", "Court 5"]
        assert len((await check.scalars(select(AuditLog))).all()) == 1


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_two_super_admins_adding_the_same_name_make_one_sport(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    admin, other, *_rest = await _setup(committed_db)

    first, second = await race.together(
        _send(race, admin, "POST", SPORTS, {"name": "Squash", "court_count": 2}),
        _send(race, other, "POST", SPORTS, {"name": "SQUASH", "court_count": 2}),
    )

    assert sorted([outcome(first), outcome(second)], key=str) == [
        (201, None),
        (409, "DUPLICATE_RESOURCE"),
    ]
    async with committed_db.session() as check:
        names = (await check.scalars(select(Sport.name).where(Sport.name.ilike("squash")))).all()
        assert len(names) == 1
        assert (
            await check.scalar(select(func.count()).select_from(Venue)) == 4
        )  # 2 + 2 of Badminton


async def test_a_rename_waits_for_a_creation_in_flight_and_is_a_duplicate(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """Without the name lock both would commit: ``uq_sports_name`` compares exact names only."""
    admin, _other, sport, _courts = await _setup(committed_db)

    async with committed_db.session() as other:
        await sports_repo.lock_sport_names(other)
        await make_sport(other, name="Squash")
        task = asyncio.create_task(
            _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"name": "SQUASH"})
        )
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await other.commit()

    resp = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(resp) == (409, "DUPLICATE_RESOURCE")


async def test_a_change_and_a_block_on_the_same_court_never_deadlock_and_cancel_each_booking_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """A change locks sports then courts, a block courts: both follow the global lock order."""
    admin, other, sport, (_c1, c2) = await _setup(committed_db)
    async with committed_db.session() as setup:
        for hour in (9, 10, 11):
            await make_booking(setup, await make_student(setup), c2, at(hour))
        await setup.commit()

    changed, blocked = await race.together(
        _send(race, admin, "PATCH", f"{SPORTS}/{sport.id}", {"court_count": 1}),
        _send(
            race,
            other,
            "POST",
            "/api/v1/admin/blocks",
            {
                "venue_ids": [c2.id],
                "start_time": "09:00",
                "end_time": "12:00",
                "reason": "Practice",
                "dates": ["2026-12-14"],
            },
        ),
    )

    assert changed.status_code == 200, changed.text
    assert blocked.status_code in {201, 409}, blocked.text
    async with committed_db.session() as check:
        statuses = [b.status for b in (await check.scalars(select(Booking))).all()]
        assert statuses == [BookingStatus.CANCELLED_BY_ADMIN] * 3
        assert len((await check.scalars(select(EmailOutbox))).all()) == 3  # one student each
    await assert_invariants(migrated_engine, now=now_ist())
