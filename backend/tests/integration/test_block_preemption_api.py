"""What students see after a block preempts their bookings (#58 acceptance), through the API.

Clock: Monday 2026-12-14 07:00 IST; default settings (08:00-20:00, 60-minute slots, same-day
booking, quota 1 per sport). The block is saved the way #64 will: ``lock_venues``, write the row,
``preempt``, commit.
"""

from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ErrorCode
from app.core.time import IST
from app.models import User, Venue
from app.services.blocks_preemption import PreemptionResult, lock_venues, preempt
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_block, make_booking, make_settings, make_student, make_venue

pytestmark = pytest.mark.db

NOW = "2026-12-14T07:00:00+05:30"
REASON = "Inter-college practice"


def at(h: int, m: int = 0) -> datetime:
    return datetime(2026, 12, 14, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _block(
    db: AsyncSession, court: Venue, start: datetime, end: datetime
) -> PreemptionResult:
    await lock_venues(db, [court.id])
    await make_block(db, court, start, end, reason=REASON)
    result = await preempt(
        db, intervals=[(start, end)], venue_ids=[court.id], reason=REASON, now=at(7)
    )
    await db.commit()
    return result


async def _book(client: httpx.AsyncClient, court: Venue, start: datetime) -> httpx.Response:
    return await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": court.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )


async def test_slots_show_the_block_and_its_reason_and_the_cancelled_spot_is_not_mine(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, capacity=3)
    students = [await make_student(db_session) for _ in range(3)]
    for student in students:
        await make_booking(db_session, student, court, at(16))

    result = await _block(db_session, court, at(16, 30), at(17, 30))

    assert result.affected_bookings_count == 3
    resp = await client_as(students[0]).get("/api/v1/slots", params={"sport_id": court.sport_id})
    assert resp.status_code == 200, resp.text
    (venue,) = (v for v in resp.json()["venues"] if v["venue_id"] == court.id)
    covered = [s for s in venue["slots"] if s["state"] == "blocked"]
    assert covered, venue["slots"]
    assert {s["block_reason"] for s in covered} == {REASON}
    assert all(not s["is_mine"] and s["booked_count"] == 0 for s in venue["slots"])


async def test_each_student_the_block_cancelled_can_book_another_slot(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Quota 1 per sport: refused before the block, accepted after it (quota restored)."""
    court = await make_venue(db_session, capacity=3)
    students: list[User] = [await make_student(db_session) for _ in range(3)]
    for student in students:
        await make_booking(db_session, student, court, at(16))
    await db_session.commit()
    clients = [client_as(student) for student in students]

    before = await _book(clients[0], court, at(18))
    assert before.status_code == 409, before.text
    assert before.json()["error_code"] == ErrorCode.QUOTA_EXCEEDED

    await _block(db_session, court, at(16), at(17))

    for client in clients:
        resp = await _book(client, court, at(18))
        assert resp.status_code == 201, resp.text
