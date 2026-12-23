"""Soak with every write operation at once: no deadlock, no 500, invariants hold (#59, scenario 11).

Waves of seeded-random requests (book, self-cancel, staff cancel, block create) over 3 courts
and 12 students, each request on its own connection. The clock is frozen at 12:20, so the
10:00-12:00 games have started while the 13:00-17:00 slots can still be booked, cancelled and
blocked; the targets are re-read after every wave, so later waves act on the bookings earlier
waves made. A deadlock (``40P01``) would show as a 500; every other outcome
must be one of the documented answers of its operation, and every operation must win at least once.
Afterwards the invariants (unique spot, one spot per student, nothing under a block, no
overlapping blocks, capacity) are checked in SQL, and the audit and outbox rows must match the
successful responses one for one (nothing written twice, nothing lost).

A student's cancel is idempotent (23 Dec 2026): when a wave picks a booking its owner already
cancelled (earlier in the wave or in an earlier wave), the repeat is the same ``200`` with
nothing written. So the bookings cancelled by their owner must be exactly the distinct bookings
that got a ``200`` to their owner's cancel, each answer must name that booking as cancelled by
its owner, and a repeat must leave no second trace.
"""

import random
from collections import Counter
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.core.time import now_ist
from app.models.enums import Role
from app.models.user import User
from tests.concurrency.harness import Race, assert_invariants, at, env_int, outcome
from tests.conftest import CommittedDb, FreezeTime
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

# `soak`: CI runs it on main, nightly and on demand, not on pull requests (#59, 16 Dec 2026).
pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency, pytest.mark.soak]

SOAK_NOW = "2026-12-14T12:20:00+05:30"
WAVES = env_int("CONCURRENCY_SOAK_WAVES", 2)  # nightly 4
WAVE_SIZE = env_int("CONCURRENCY_MIXED_WAVE_SIZE", 20)  # nightly 40
PAST_HOURS = (10, 11, 12)  # started: games already under way
FUTURE_HOURS = (13, 14, 15, 16, 17)  # bookable, cancellable, blockable
OK = {(200, None), (201, None)}
ALLOWED: dict[str, set[tuple[int, str | None]]] = {
    "book": {
        (201, None),
        (409, ErrorCode.SLOT_FULL),
        (409, ErrorCode.ALREADY_BOOKED_THIS_SLOT),
        (409, ErrorCode.SLOT_UNAVAILABLE),
    },
    "cancel": {
        (200, None),
        (400, ErrorCode.CANCELLATION_WINDOW_CLOSED),
        (409, ErrorCode.BOOKING_ALREADY_CANCELLED),
    },
    "staff_cancel": {(200, None), (400, ErrorCode.INVALID_OVERRIDE)},
    "block": {(201, None), (409, ErrorCode.SLOT_UNAVAILABLE)},
}
OVERRIDES: dict[str, dict[str, object]] = {
    "staff_cancel": {"action": "CANCEL", "reason": "Court lights are out"},
}


async def _post(race: Race, user: User, path: str, body: dict[str, object]) -> httpx.Response:
    async with race.client(user) as client:
        return await client.post(path, json=body)


async def _scalar(engine: AsyncEngine, sql: str) -> int:
    async with engine.connect() as conn:
        return int((await conn.execute(text(sql))).scalar_one())


async def _bookings(engine: AsyncEngine) -> list[tuple[Any, Any, int]]:
    """``(booking id, user id, start hour IST)`` of every booking, in id order."""
    async with engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT id, user_id, extract(hour FROM start_time AT TIME ZONE 'Asia/Kolkata') "
                "FROM bookings ORDER BY id"
            )
        )
        return [(row[0], row[1], int(row[2])) for row in rows]


async def _ids(engine: AsyncEngine, sql: str) -> set[str]:
    """The ids the query returns, as strings (the JSON form of a UUID)."""
    async with engine.connect() as conn:
        return {str(row[0]) for row in await conn.execute(text(sql))}


async def _deadlocks(engine: AsyncEngine) -> int:
    """Deadlocks PostgreSQL has counted for this database so far (cumulative)."""
    return await _scalar(
        engine, "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()"
    )


@pytest.mark.parametrize("attempt", range(env_int("CONCURRENCY_SOAK_ATTEMPTS", 1)))
async def test_mixed_operations_keep_the_invariants_without_a_5xx(
    race: Race,
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    frozen_time: FreezeTime,
    attempt: int,
) -> None:
    frozen_time(SOAK_NOW)
    rng = random.Random(590 + attempt)  # noqa: S311 - seeded: the same operations every run
    async with committed_db.session() as setup:
        await make_settings(setup, default_daily_quota=20)
        courts = [await make_venue(setup, capacity=2) for _ in range(3)]
        students = [await make_student(setup) for _ in range(12)]
        staff = [await make_staff(setup, role=Role.SUPER_ADMIN) for _ in range(3)]
        by_id = {student.id: student for student in students}
        for court in courts:
            for hour in PAST_HOURS:
                first, second = rng.sample(students, 2)
                await make_booking(setup, first, court, at(hour))
                await make_booking(setup, second, court, at(hour))
            for hour in FUTURE_HOURS[1:4]:
                await make_booking(setup, rng.choice(students), court, at(hour))
        await setup.commit()
    seeded = len(await _bookings(migrated_engine))

    before = await _deadlocks(migrated_engine)
    actions = ("book", "cancel", "staff_cancel", "block")
    seen: Counter[tuple[str, int, str | None]] = Counter()
    # Booking id -> how many of its owner's cancels got a 200 (more than 1: idempotent repeats).
    owner_cancelled: Counter[str] = Counter()
    blocked_students = 0
    for _ in range(WAVES):
        targets = await _bookings(migrated_engine)
        future = [t for t in targets if t[2] in FUTURE_HOURS]
        labels: list[str] = []
        cancel_ids: list[str | None] = []  # the booking a self-cancel targets, else None
        requests = []
        for _ in range(WAVE_SIZE):
            action = rng.choice(actions)
            labels.append(action)
            cancel_ids.append(None)
            if action == "book":
                court = rng.choice(courts)
                hour = rng.choice(FUTURE_HOURS)
                requests.append(race.book(rng.choice(students), court.id, at(hour)))
            elif action == "cancel":
                booking_id, user_id, _hour = rng.choice(future)
                cancel_ids[-1] = str(booking_id)
                path = f"/api/v1/bookings/{booking_id}/cancel"
                requests.append(_post(race, by_id[user_id], path, {}))
            elif action in OVERRIDES:
                booking_id, _user_id, _hour = rng.choice(future)
                path = f"/api/v1/admin/bookings/{booking_id}/override"
                requests.append(_post(race, rng.choice(staff), path, OVERRIDES[action]))
            else:
                hour = rng.choice(FUTURE_HOURS)
                block: dict[str, object] = {
                    "venue_ids": [rng.choice(courts).id],
                    "start_time": f"{hour:02d}:00",
                    "end_time": f"{hour + 1:02d}:00",
                    "reason": "Practice",
                    "dates": ["2026-12-14"],
                }
                requests.append(_post(race, rng.choice(staff), "/api/v1/admin/blocks", block))
        responses = await race.together(*requests)
        for action, cancel_id, response in zip(labels, cancel_ids, responses, strict=True):
            got = outcome(response)
            assert got in ALLOWED[action], (action, response.status_code, response.text)
            seen[(action, *got)] += 1
            if action == "cancel" and response.status_code == 200:
                body = response.json()
                # A first cancel and a repeat answer alike: that booking, cancelled by its owner.
                assert (body["id"], body["status"]) == (cancel_id, "CANCELLED_BY_USER"), body
                owner_cancelled[str(cancel_id)] += 1
            if action == "block" and response.status_code == 201:
                blocked_students += response.json()["affected_students_count"]
        await assert_invariants(migrated_engine, now=now_ist())

    assert await _deadlocks(migrated_engine) == before, "PostgreSQL reported a deadlock"
    wins = {action: sum(seen[(action, *ok)] for ok in OK) for action in actions}
    assert all(wins.values()), f"an operation never succeeded: {seen}"
    # Every success left exactly one trace, and no failure left any.
    audits = {"staff_cancel": "BOOKING_CANCELLED_BY_STAFF"}
    for action, audit in audits.items():
        sql = f"SELECT count(*) FROM audit_logs WHERE action_type = '{audit}'"  # noqa: S608
        assert await _scalar(migrated_engine, sql) == wins[action], (action, seen)
    # Self-cancels: one trace per booking, however many times its owner's cancel got a 200 (the
    # repeats wrote nothing), and none for a cancel that failed.
    by_user = "SELECT id FROM bookings WHERE status = 'CANCELLED_BY_USER'"
    assert await _ids(migrated_engine, by_user) == set(owner_cancelled), (owner_cancelled, seen)
    assert await _scalar(migrated_engine, "SELECT count(*) FROM bookings") == seeded + wins["book"]
    # One email per staff cancel and one per student a block cancelled; none for anything else.
    emails = await _scalar(migrated_engine, "SELECT count(*) FROM email_outbox")
    assert emails == wins["staff_cancel"] + blocked_students, (emails, seen)
