"""``POST /admin/bookings/manual`` (#284) racing other writers, with real transactions (#59).

Scenario 16, first half: a Super admin's manual booking racing that same Super admin's block save
and a sport deactivation. The three take ``users`` (the student, ``FOR NO KEY UPDATE``) ->
``sports`` (``FOR SHARE`` / ``FOR UPDATE``) -> ``venues`` (``FOR UPDATE``) -> bookings in one
global order, and each writes an audit row whose ``actor_id`` foreign key only takes
``FOR KEY SHARE`` on the staff member's own row, which conflicts with none of them. So whatever
the order: no ``40P01``, nobody waits for anybody else's commit forever, and the outcome is one
of the orders' consistent results.

Also here: the same last spot asked for twice, one student's double submit, a manual booking
against the student's access being revoked, and against a staff role change in flight.
Every request runs in its own session (``Race``); ``wait_until_lock_waiters`` waits until
PostgreSQL reports a request waiting, so no test relies on sleeps.
"""

import asyncio
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.core.time import now_ist
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import AuditAction, BookingStatus, Role
from app.repositories import users as users_repo
from tests.concurrency.harness import (
    LOCK_WAIT_TIMEOUT_SECONDS,
    Race,
    assert_invariants,
    at,
    attempts,
    outcome,
    tally,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

ATTEMPTS = attempts()
MANUAL = "/api/v1/admin/bookings/manual"
BLOCKS = "/api/v1/admin/blocks"
FUTURE_DAY = 20  # beyond advance_booking_days: only staff can book it
CREATED = (201, None)
SLOT_FULL = (409, ErrorCode.SLOT_FULL)
SLOT_UNAVAILABLE = (409, ErrorCode.SLOT_UNAVAILABLE)
ALREADY_BOOKED = (409, ErrorCode.ALREADY_BOOKED_THIS_SLOT)


async def _manual(
    race: Race, staff: User, student: User, court: Venue, start: datetime, **extra: object
) -> httpx.Response:
    async with race.client(staff) as client:
        return await client.post(
            MANUAL,
            json={
                "user_id": str(student.id),
                "venue_id": court.id,
                "start_time": start.isoformat(),
                "end_time": (start + timedelta(hours=1)).isoformat(),
                **extra,
            },
        )


async def _block(race: Race, staff: User, court: Venue, start_hour: int) -> httpx.Response:
    async with race.client(staff) as client:
        return await client.post(
            BLOCKS,
            json={
                "venue_ids": [court.id],
                "start_time": f"{start_hour:02d}:00",
                "end_time": f"{start_hour + 1:02d}:00",
                "reason": "Tournament",
                "dates": [f"2026-12-{FUTURE_DAY}"],
            },
        )


async def _deactivate(race: Race, staff: User, sport: Sport) -> httpx.Response:
    async with race.client(staff) as client:
        return await client.patch(f"/api/v1/admin/sports/{sport.id}", json={"is_active": False})


async def _scalar(engine: AsyncEngine, sql: str) -> int:
    async with engine.connect() as conn:
        return int((await conn.execute(text(sql))).scalar_one())


async def _deadlocks(engine: AsyncEngine) -> int:
    """Deadlocks PostgreSQL has counted for this database so far (cumulative)."""
    return await _scalar(
        engine, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"
    )


async def _setup_closing_race(
    committed_db: CommittedDb,
) -> tuple[User, User, Sport, Venue]:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        student = await make_student(setup)
        sport = await make_sport(setup)
        court = await make_venue(setup, sport, capacity=1)
        await setup.commit()
    return ravi, student, sport, court


async def _assert_one_consistent_outcome(
    migrated_engine: AsyncEngine,
    responses: list[httpx.Response],
    *,
    student: User,
    sport: Sport,
    deadlocks_before: int,
) -> None:
    """Whichever order the three ran in, the end state is one of the orders' results.

    The block and the deactivation always commit. The manual booking either ran first (``201``:
    then exactly one of them cancelled it, once, with one email) or found the slot blocked or the
    sport closed (``409 SLOT_UNAVAILABLE``: no booking, no audit row, no email).
    """
    manual, block, closing = responses
    assert outcome(block) == (201, None), block.text
    assert outcome(closing) == (200, None), closing.text
    assert outcome(manual) in {CREATED, SLOT_UNAVAILABLE}, manual.text
    assert await _deadlocks(migrated_engine) == deadlocks_before, "PostgreSQL reported a deadlock"

    async with migrated_engine.connect() as conn:
        rows = (
            await conn.execute(
                text("SELECT id, user_id, status, cancellation_reason FROM bookings")
            )
        ).all()
        audits = (
            await conn.execute(
                text("SELECT target_id FROM audit_logs WHERE action_type = :a"),
                {"a": AuditAction.BOOKING_MANUAL_CREATED.value},
            )
        ).all()
        emails = await _scalar(migrated_engine, "SELECT count(*) FROM email_outbox")
        sport_active = await _scalar(
            migrated_engine,
            f"SELECT count(*) FROM sports WHERE id = {sport.id} AND is_active",  # noqa: S608
        )
    assert sport_active == 0
    if outcome(manual) == CREATED:
        [(booking_id, user_id, status, reason)] = rows
        assert user_id == student.id
        assert status == BookingStatus.CANCELLED_BY_ADMIN  # never left standing
        assert reason
        assert [a[0] for a in audits] == [str(booking_id)] == [manual.json()["id"]]
        assert emails == 1  # cancelled once, told once
    else:
        assert rows == []
        assert audits == []
        assert emails == 0
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.concurrency_fast
@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_a_manual_booking_racing_the_same_admins_block_save_and_a_sport_deactivation(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """Scenario 16 (#59): no ``40P01``, nobody blocked, exactly one consistent outcome."""
    ravi, student, sport, court = await _setup_closing_race(committed_db)
    before = await _deadlocks(migrated_engine)

    responses = await asyncio.wait_for(
        race.together(
            _manual(race, ravi, student, court, at(10, day=FUTURE_DAY)),
            _block(race, ravi, court, 10),
            _deactivate(race, ravi, sport),
        ),
        LOCK_WAIT_TIMEOUT_SECONDS * 3,
    )

    await _assert_one_consistent_outcome(
        migrated_engine, responses, student=student, sport=sport, deadlocks_before=before
    )


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_all_three_queued_on_one_court_then_released_do_not_deadlock(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """Scenario 16 with the contention forced: a held court lock makes all three wait at once.

    Whoever is woken first, the others queue behind it on a lock that is only ever taken after
    the one before it in the global order, so every one of them finishes.
    """
    ravi, student, sport, court = await _setup_closing_race(committed_db)
    before = await _deadlocks(migrated_engine)

    async with committed_db.session() as gate:
        await gate.execute(
            text("SELECT id FROM venues WHERE id = :id FOR UPDATE"), {"id": court.id}
        )
        tasks = [
            asyncio.create_task(_manual(race, ravi, student, court, at(10, day=FUTURE_DAY))),
            asyncio.create_task(_block(race, ravi, court, 10)),
            asyncio.create_task(_deactivate(race, ravi, sport)),
        ]
        await wait_until_lock_waiters(migrated_engine, 3)
        assert not any(task.done() for task in tasks)  # nobody got through the held court
        await gate.rollback()

    responses = list(await asyncio.wait_for(asyncio.gather(*tasks), LOCK_WAIT_TIMEOUT_SECONDS * 3))

    await _assert_one_consistent_outcome(
        migrated_engine, responses, student=student, sport=sport, deadlocks_before=before
    )


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_manual_bookings_on_two_courts_of_a_closing_sport_cancel_each_booking_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """Two courts, two students, a block on one of them and the sport closing, all at once."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        sport = await make_sport(setup)
        court_a = await make_venue(setup, sport, capacity=1)
        court_b = await make_venue(setup, sport, capacity=1)
        one, two = await make_student(setup), await make_student(setup)
        await setup.commit()
    before = await _deadlocks(migrated_engine)

    responses = await asyncio.wait_for(
        race.together(
            _manual(race, ravi, one, court_a, at(10, day=FUTURE_DAY)),
            _manual(race, ravi, two, court_b, at(10, day=FUTURE_DAY)),
            _block(race, ravi, court_a, 10),
            _deactivate(race, ravi, sport),
        ),
        LOCK_WAIT_TIMEOUT_SECONDS * 3,
    )

    assert await _deadlocks(migrated_engine) == before
    assert outcome(responses[2]) == (201, None)
    assert outcome(responses[3]) == (200, None)
    for response in responses[:2]:
        assert outcome(response) in {CREATED, SLOT_UNAVAILABLE}, response.text
    created = sum(outcome(r) == CREATED for r in responses[:2])
    async with migrated_engine.connect() as conn:
        statuses = [
            row[0] for row in await conn.execute(text("SELECT status FROM bookings ORDER BY id"))
        ]
    assert statuses == [BookingStatus.CANCELLED_BY_ADMIN] * created
    assert await _scalar(migrated_engine, "SELECT count(*) FROM email_outbox") == created
    await assert_invariants(migrated_engine, now=now_ist())


# --- The same spot, the same student --------------------------------------------------------


@pytest.mark.concurrency_fast
@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_two_staff_booking_the_last_spot_for_two_students_get_one_spot(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    attempt: int,
    backstop_hits: list[str],
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        sonia = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        court = await make_venue(setup, capacity=1)
        one, two = await make_student(setup), await make_student(setup)
        await setup.commit()

    responses = await race.together(
        _manual(race, ravi, one, court, at(10, day=FUTURE_DAY)),
        _manual(race, sonia, two, court, at(10, day=FUTURE_DAY)),
    )

    assert tally(responses) == {CREATED: 1, SLOT_FULL: 1}
    assert await _scalar(migrated_engine, "SELECT count(*) FROM bookings") == 1
    assert await _scalar(migrated_engine, "SELECT count(*) FROM audit_logs") == 1
    await assert_invariants(migrated_engine, now=now_ist())
    assert backstop_hits == []  # the locks serialised them; the index never had to


@pytest.mark.concurrency_fast
@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_the_same_request_sent_five_times_at_once_books_once(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    attempt: int,
    backstop_hits: list[str],
) -> None:
    """A double submit (or a retried request) is one booking and one audit row."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        court = await make_venue(setup, capacity=4)
        student = await make_student(setup)
        await setup.commit()

    responses = await race.together(
        *(_manual(race, ravi, student, court, at(10, day=FUTURE_DAY)) for _ in range(5))
    )

    assert tally(responses) == {CREATED: 1, ALREADY_BOOKED: 4}
    assert await _scalar(migrated_engine, "SELECT count(*) FROM bookings") == 1
    assert await _scalar(migrated_engine, "SELECT count(*) FROM audit_logs") == 1
    await assert_invariants(migrated_engine, now=now_ist())
    assert backstop_hits == []  # the locks serialised them; the index never had to


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_one_student_booked_on_two_courts_at_once_keeps_to_the_daily_quota(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    attempt: int,
    backstop_hits: list[str],
) -> None:
    """The ``users`` lock makes the quota count and the insert one step per student."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        sport = await make_sport(setup)
        court_a = await make_venue(setup, sport, capacity=1)
        court_b = await make_venue(setup, sport, capacity=1)
        student = await make_student(setup)
        await setup.commit()

    responses = await race.together(
        _manual(race, ravi, student, court_a, at(10, day=FUTURE_DAY)),
        _manual(race, ravi, student, court_b, at(11, day=FUTURE_DAY)),
    )

    assert tally(responses) == {CREATED: 1, (409, ErrorCode.QUOTA_EXCEEDED): 1}
    await assert_invariants(migrated_engine, now=now_ist())
    assert backstop_hits == []  # the locks serialised them; the index never had to


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_bypass_quota_lets_both_of_one_students_parallel_bookings_in(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        sport = await make_sport(setup)
        court_a = await make_venue(setup, sport, capacity=1)
        court_b = await make_venue(setup, sport, capacity=1)
        student = await make_student(setup)
        await setup.commit()

    responses = await race.together(
        _manual(race, ravi, student, court_a, at(10, day=FUTURE_DAY), bypass_quota=True),
        _manual(race, ravi, student, court_b, at(11, day=FUTURE_DAY), bypass_quota=True),
    )

    assert tally(responses) == {CREATED: 2}
    assert await _scalar(migrated_engine, "SELECT count(*) FROM audit_logs") == 2


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_a_manual_booking_and_a_students_own_booking_for_the_last_spot(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    attempt: int,
    backstop_hits: list[str],
) -> None:
    """Today's slot, so a student can ask for it too: one of them gets the court."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        court = await make_venue(setup, capacity=1)
        booked_by_staff, walk_in = await make_student(setup), await make_student(setup)
        await setup.commit()

    responses = await race.together(
        _manual(race, ravi, booked_by_staff, court, at(10)),
        race.book(walk_in, court.id, at(10)),
    )

    assert tally(responses) == {CREATED: 1, SLOT_FULL: 1}
    await assert_invariants(migrated_engine, now=now_ist())
    assert backstop_hits == []  # the locks serialised them; the index never had to


# --- Against the student's access and a staff role change ------------------------------------


async def test_a_manual_booking_waits_for_a_revocation_in_flight_and_is_then_refused(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """The ``users`` row is locked first, so a revoke that holds it is seen, never raced."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        await setup.commit()

    async with committed_db.session() as revoking:
        await users_repo.get_for_update(revoking, student.id)
        await revoking.execute(
            text("UPDATE users SET verification_status = 'REVOKED' WHERE id = :id"),
            {"id": student.id},
        )
        task = asyncio.create_task(_manual(race, ravi, student, court, at(10, day=FUTURE_DAY)))
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await revoking.commit()

    response = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(response) == (403, ErrorCode.ACCOUNT_UNVERIFIED)
    assert await _scalar(migrated_engine, "SELECT count(*) FROM bookings") == 0
    assert await _scalar(migrated_engine, "SELECT count(*) FROM audit_logs") == 0


async def test_a_manual_booking_waits_for_a_shortened_access_date_and_is_then_refused(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        await setup.commit()

    async with committed_db.session() as shortening:
        await users_repo.get_for_update(shortening, student.id)
        await shortening.execute(
            text("UPDATE users SET verified_until = '2026-12-16' WHERE id = :id"),
            {"id": student.id},
        )
        task = asyncio.create_task(_manual(race, ravi, student, court, at(10, day=FUTURE_DAY)))
        await wait_until_lock_waiters(migrated_engine, 1)
        await shortening.commit()

    response = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert outcome(response) == (403, ErrorCode.ACCOUNT_UNVERIFIED)
    assert await _scalar(migrated_engine, "SELECT count(*) FROM bookings") == 0


async def test_a_manual_booking_never_waits_for_a_staff_role_change_in_flight(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine
) -> None:
    """Scenario 16, second half, with the manual booking as the other writer.

    A role change holds every Super admin row ``FOR NO KEY UPDATE``. A manual booking by a
    Super admin writes an audit row whose ``actor_id`` only takes ``FOR KEY SHARE`` on that row,
    which does not conflict, so it commits while the role change is still open.
    """
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.SUPER_ADMIN)
        await make_staff(setup, role=Role.SUPER_ADMIN)
        court = await make_venue(setup, capacity=1)
        student = await make_student(setup)
        await setup.commit()

    async with committed_db.session() as role_change:
        assert len(await users_repo.lock_super_admins_for_no_key_update(role_change)) == 2
        response = await asyncio.wait_for(
            _manual(race, ravi, student, court, at(10, day=FUTURE_DAY)),
            LOCK_WAIT_TIMEOUT_SECONDS / 2,
        )
        await role_change.rollback()

    assert outcome(response) == CREATED, response.text
    async with committed_db.session() as check:
        assert await check.scalar(select(func.count()).select_from(Booking)) == 1
        assert await check.scalar(select(func.count()).select_from(AuditLog)) == 1
        assert await check.scalar(select(func.count()).select_from(EmailOutbox)) == 0
