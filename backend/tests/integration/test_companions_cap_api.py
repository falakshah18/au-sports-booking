"""The ``companions`` cap through the API (F-09, cross-browser QA 25 Dec 2026).

``POST /bookings`` and the desk ``POST /admin/bookings/manual`` take 0 to 50 people coming with
the student (``player_count`` 1 to 51) and refuse more with ``422 VALIDATION_ERROR``, booking
nothing. Clock: Monday 2026-12-14 07:00 IST, the documented default settings.
"""

import uuid
from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import Booking, Venue
from app.models.enums import Role
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_sport, make_staff, make_student, make_venue

pytestmark = pytest.mark.db


def at(h: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time("2026-12-14T07:00:00+05:30")
    await make_settings(db_session)


@pytest.fixture
async def venue(db_session: AsyncSession) -> Venue:
    return await make_venue(db_session, await make_sport(db_session), capacity=1)


def body(venue: Venue, start: datetime, companions: object) -> dict[str, object]:
    return {
        "venue_id": venue.id,
        "start_time": start.isoformat(),
        "end_time": (start + timedelta(hours=1)).isoformat(),
        "companions": companions,
    }


async def bookings(session: AsyncSession) -> int:
    return int((await session.execute(select(func.count()).select_from(Booking))).scalar_one())


def assert_validation_error(resp: httpx.Response) -> None:
    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


async def test_a_student_books_with_fifty_people(
    db_session: AsyncSession, client_as: ClientAs, venue: Venue
) -> None:
    student = await make_student(db_session)
    resp = await client_as(student).post("/api/v1/bookings", json=body(venue, at(9), 50))
    assert resp.status_code == 201, resp.text
    assert resp.json()["player_count"] == 51
    row = await db_session.get(Booking, uuid.UUID(resp.json()["id"]))
    assert row is not None and row.player_count == 51


@pytest.mark.parametrize("companions", [51, 1_000, 2**31 - 2])
async def test_a_student_over_the_cap_is_refused_and_nothing_is_booked(
    db_session: AsyncSession, client_as: ClientAs, venue: Venue, companions: int
) -> None:
    student = await make_student(db_session)
    resp = await client_as(student).post("/api/v1/bookings", json=body(venue, at(9), companions))
    assert_validation_error(resp)
    assert await bookings(db_session) == 0


async def test_the_desk_books_with_fifty_and_refuses_fifty_one(
    db_session: AsyncSession, client_as: ClientAs, venue: Venue
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session)
    desk = client_as(admin)

    refused = await desk.post(
        "/api/v1/admin/bookings/manual",
        json={**body(venue, at(9, day=20), 51), "user_id": str(student.id)},
    )
    assert_validation_error(refused)
    assert await bookings(db_session) == 0

    booked = await desk.post(
        "/api/v1/admin/bookings/manual",
        json={**body(venue, at(9, day=20), 50), "user_id": str(student.id)},
    )
    assert booked.status_code == 201, booked.text
    assert booked.json()["player_count"] == 51
