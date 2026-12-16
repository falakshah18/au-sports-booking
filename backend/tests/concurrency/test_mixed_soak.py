"""Soak with every write operation at once: no deadlock, no 500, invariants hold (#59, scenario 11).

Waves of seeded-random requests (book, self-cancel, staff no-show / undo / cancel, block create)
over 3 courts and 12 students, each request on its own connection. The clock is frozen at 12:20,
so the 10:00-12:00 games can be marked no-show (and undone) while the 13:00-17:00 slots can still
be booked, cancelled and blocked; the targets are re-read after every wave, so later waves act on
the bookings earlier waves made. A deadlock (``40P01``) would show as a 500; every other outcome
must be one of the documented answers of its operation, and every operation must win at least once.
Afterwards the invariants (unique spot, one spot per student, nothing under a block, no
overlapping blocks, capacity) are checked in SQL, and the audit and outbox rows must match the
successful responses one for one (nothing written twice, nothing lost).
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
from app.models.enums import BookingStatus, Role
from app.models.user import User
from tests.concurrency.harness import Race, assert_invariants, at, env_int, outcome
from tests.conftest import CommittedDb, FreezeTime
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

# `soak`: CI runs it on main, nightly and on demand, not on pull requests (#59, 16 Dec 2026).
pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency, pytest.mark.soak]

SOAK_NOW = "2026-12-14T12:20:00+05:30"
WAVES = env_int("CONCURRENCY_SOAK_WAVES", 2)  # nightly 4
WAVE_SIZE = env_int("CONCURRENCY_MIXED_WAVE_SIZE", 20)  # nightly 40
PAST_HOURS = (10, 11, 12)  # started: no-show and undo targets
FUTURE_HOURS = (13, 14, 15, 16, 17)  # bookable, cancellable, blockable
OK = {(200, None), (201, None)}
ALLOWED: dict[str, set[tuple[int, str | None]]] = {
    "book": {
        (201, None),
        (409, ErrorCode.SLOT_FULL),
        (409, ErrorCode.ALREADY_BOOKED_THIS_SLOT),
        (409, ErrorCode.SLOT_UNAVAILABLE),
    },
    "cancel": {(200, None), (400, ErrorCode.CANCELLATION_WINDOW_CLOSED)},
    "no_show": {(200, None), (400, ErrorCode.INVALID_OVERRIDE)},
    "undo": {
        (200, None),
        (400, ErrorCode.INVALID_OVERRIDE),
        (409, ErrorCode.SLOT_FULL),
        (409, ErrorCode.ALREADY_BOOKED_THIS_SLOT),
    },
    "staff_cancel": {(200, None), (400, ErrorCode.INVALID_OVERRIDE)},
    "block": {(201, None), (409, ErrorCode.SLOT_UNAVAILABLE)},
}
OVERRIDES: dict[str, dict[str, object]] = {
    "no_show": {"action": "NO_SHOW"},
    "undo": {"action": "UNDO_NO_SHOW"},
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
                played, missed = rng.sample(students, 2)
                await make_booking(setup, played, court, at(hour))
                await make_booking(setup, missed, court, at(hour), status=BookingStatus.NO_SHOW)
            for hour in FUTURE_HOURS[1:4]:
                await make_booking(setup, rng.choice(students), court, at(hour))
        await setup.commit()
    seeded = len(await _bookings(migrated_engine))

    before = await _deadlocks(migrated_engine)
    actions = ("book", "cancel", "no_show", "undo", "staff_cancel", "block")
    seen: Counter[tuple[str, int, str | None]] = Counter()
    blocked_students = 0
    for _ in range(WAVES):
        targets = await _bookings(migrated_engine)
        past = [t for t in targets if t[2] in PAST_HOURS]
        future = [t for t in targets if t[2] in FUTURE_HOURS]
        labels: list[str] = []
        requests = []
        for _ in range(WAVE_SIZE):
            action = rng.choice(actions)
            labels.append(action)
            if action == "book":
                court = rng.choice(courts)
                hour = rng.choice(FUTURE_HOURS)
                requests.append(race.book(rng.choice(students), court.id, at(hour)))
            elif action == "cancel":
                booking_id, user_id, _hour = rng.choice(future)
                path = f"/api/v1/bookings/{booking_id}/cancel"
                requests.append(_post(race, by_id[user_id], path, {}))
            elif action in OVERRIDES:
                pool = future if action == "staff_cancel" else past
                booking_id, _user_id, _hour = rng.choice(pool)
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
        for action, response in zip(labels, responses, strict=True):
            got = outcome(response)
            assert got in ALLOWED[action], (action, response.status_code, response.text)
            seen[(action, *got)] += 1
            if action == "block" and response.status_code == 201:
                blocked_students += response.json()["affected_students_count"]
        await assert_invariants(migrated_engine, now=now_ist())

    assert await _deadlocks(migrated_engine) == before, "PostgreSQL reported a deadlock"
    wins = {action: sum(seen[(action, *ok)] for ok in OK) for action in actions}
    assert all(wins.values()), f"an operation never succeeded: {seen}"
    # Every success left exactly one trace, and no failure left any.
    audits = {
        "no_show": "BOOKING_NO_SHOW",
        "undo": "BOOKING_NO_SHOW_UNDONE",
        "staff_cancel": "BOOKING_CANCELLED_BY_STAFF",
    }
    for action, audit in audits.items():
        sql = f"SELECT count(*) FROM audit_logs WHERE action_type = '{audit}'"  # noqa: S608
        assert await _scalar(migrated_engine, sql) == wins[action], (action, seen)
    by_user = "SELECT count(*) FROM bookings WHERE status = 'CANCELLED_BY_USER'"
    assert await _scalar(migrated_engine, by_user) == wins["cancel"], seen
    assert await _scalar(migrated_engine, "SELECT count(*) FROM bookings") == seeded + wins["book"]
    # One email per staff cancel and one per student a block cancelled; none for anything else.
    emails = await _scalar(migrated_engine, "SELECT count(*) FROM email_outbox")
    assert emails == wins["staff_cancel"] + blocked_students, (emails, seen)
