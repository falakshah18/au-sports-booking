"""Soak with every write operation at once: no deadlock, no 500, invariants hold (#59, scenario 11).

Waves of seeded-random requests (book, self-cancel, staff no-show / undo / cancel, block create)
over 3 courts and 12 students, each request on its own connection. A deadlock (``40P01``) would
show as a 500; every other outcome must be one of the documented 2xx / 4xx answers. The invariants
(unique spot, one spot per student, nothing under a block, no overlapping blocks, capacity) are
then checked in SQL.
"""

import random

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.time import now_ist
from app.models.enums import Role
from app.models.user import User
from tests.concurrency.harness import Race, assert_invariants, at, tally
from tests.conftest import CommittedDb
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

WAVES = 4
WAVE_SIZE = 40
EXPECTED = {
    200,
    201,
    400,  # window closed / invalid override / no-show too early / bad block
    409,  # slot full, already booked, quota, slot unavailable
}


OVERRIDES: dict[str, dict[str, object]] = {
    "no_show": {"action": "NO_SHOW"},
    "undo": {"action": "UNDO_NO_SHOW"},
    "staff_cancel": {"action": "CANCEL", "reason": "Court lights are out"},
}


async def _post(race: Race, user: User, path: str, body: dict[str, object]) -> httpx.Response:
    async with race.client(user) as client:
        return await client.post(path, json=body)


async def _deadlocks(engine: AsyncEngine) -> int:
    """Deadlocks PostgreSQL has counted for this database so far (cumulative)."""
    query = text("SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()")
    async with engine.connect() as conn:
        return int((await conn.execute(query)).scalar_one())


@pytest.mark.parametrize("attempt", range(2))
async def test_mixed_operations_keep_the_invariants_without_a_5xx(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    rng = random.Random(590 + attempt)  # noqa: S311 - seeded: the same operations every run
    async with committed_db.session() as setup:
        await make_settings(setup, default_daily_quota=20)
        courts = [await make_venue(setup, capacity=2) for _ in range(3)]
        students = [await make_student(setup) for _ in range(12)]
        staff = [await make_staff(setup, role=Role.SUPER_ADMIN) for _ in range(3)]
        owned: list[tuple[User, object]] = []
        for court in courts:
            for hour in (9, 10, 11):
                student = rng.choice(students)
                booking = await make_booking(setup, student, court, at(hour))
                owned.append((student, booking.id))
        await setup.commit()

    before = await _deadlocks(migrated_engine)
    actions = ("book", "cancel", "no_show", "undo", "staff_cancel", "block")
    for _ in range(WAVES):
        requests = []
        for _ in range(WAVE_SIZE):
            action = rng.choice(actions)
            student, booking_id = rng.choice(owned)
            if action == "book":
                court = rng.choice(courts)
                requests.append(race.book(rng.choice(students), court.id, at(rng.randint(9, 13))))
            elif action == "cancel":
                requests.append(_post(race, student, f"/api/v1/bookings/{booking_id}/cancel", {}))
            elif action in OVERRIDES:
                path = f"/api/v1/admin/bookings/{booking_id}/override"
                requests.append(_post(race, rng.choice(staff), path, OVERRIDES[action]))
            else:
                hour = rng.randint(9, 13)
                block: dict[str, object] = {
                    "venue_ids": [rng.choice(courts).id],
                    "start_time": f"{hour}:00",
                    "end_time": f"{hour + 1}:00",
                    "reason": "Practice",
                    "dates": ["2026-12-14"],
                }
                requests.append(_post(race, rng.choice(staff), "/api/v1/admin/blocks", block))
        responses = await race.together(*requests)
        counts = tally(responses)
        assert {status for status, _ in counts} <= EXPECTED, counts
        await assert_invariants(migrated_engine, now=now_ist())

    assert await _deadlocks(migrated_engine) == before, "PostgreSQL reported a deadlock"
