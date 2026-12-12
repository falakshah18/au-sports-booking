"""Database violations reach clients as documented 409s or the generic 500, over HTTP (#118).

Each request performs the write with no service check and no venue lock, as a race or a missed
check would, so the database constraint is the only thing that answers.
"""

from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta

import httpx
import pytest
from fastapi import APIRouter, FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ErrorCode
from app.core.time import IST
from app.models import User, Venue
from tests.factories import (
    make_block,
    make_booking,
    make_program,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

SLOT = datetime(2026, 12, 14, 17, 0, tzinfo=IST)
LEAKS = ("violates", "DETAIL", "constraint", "duplicate key", "INSERT INTO", "Key (")

Write = Callable[[AsyncSession], Awaitable[object]]


def _install(app: FastAPI, session: AsyncSession, writes: dict[str, Write]) -> None:
    """Add ``GET /violations/<name>``: run one write on the request's (test) session."""
    router = APIRouter()
    for name, write in writes.items():

        async def run(write: Write = write) -> None:
            await write(session)

        router.add_api_route(f"/violations/{name}", run, methods=["GET"])
    app.include_router(router)


def _assert_clean(response: httpx.Response) -> None:
    for leak in LEAKS:
        assert leak not in response.text


async def test_violations_past_the_service_checks_answer_with_the_documented_codes(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    court = await make_venue(db_session, sport, capacity=4)
    first, second = [await make_student(db_session) for _ in range(2)]
    admin = await make_staff(db_session)
    await make_booking(db_session, first, court, SLOT)
    block_start = SLOT + timedelta(hours=3)
    block_end = block_start + timedelta(hours=1)
    await make_block(db_session, court, block_start, block_end, created_by=admin)
    await db_session.commit()
    first_id, second_id, court_id, admin_id = first.id, second.id, court.id, admin.id
    del first, second  # a rollback after each failed write expires them; reload by id below

    async def duplicate_sport(session: AsyncSession) -> object:
        return await make_sport(session, name="Badminton")

    async def same_student_second_spot(session: AsyncSession) -> object:
        student = await session.get_one(User, first_id)
        venue = await session.get_one(Venue, court_id)
        return await make_booking(session, student, venue, SLOT, spot_no=2)

    async def two_students_one_spot(session: AsyncSession) -> object:
        student = await session.get_one(User, second_id)
        venue = await session.get_one(Venue, court_id)
        return await make_booking(session, student, venue, SLOT, spot_no=1)

    async def overlapping_block(session: AsyncSession) -> object:
        venue = await session.get_one(Venue, court_id)
        creator = await session.get_one(User, admin_id)
        return await make_block(
            session,
            venue,
            SLOT + timedelta(hours=3, minutes=30),
            SLOT + timedelta(hours=5),
            created_by=creator,
        )

    _install(
        test_app,
        db_session,
        {
            "sport": duplicate_sport,
            "student": same_student_second_spot,
            "spot": two_students_one_spot,
            "block": overlapping_block,
        },
    )
    expected = {
        "sport": ErrorCode.DUPLICATE_RESOURCE,
        "student": ErrorCode.ALREADY_BOOKED_THIS_SLOT,
        "spot": ErrorCode.SLOT_FULL,
        "block": ErrorCode.SLOT_UNAVAILABLE,
    }

    for name, code in expected.items():
        response = await client.get(f"/violations/{name}")
        await db_session.rollback()

        assert response.status_code == 409, name
        assert response.json()["error_code"] == code.value, name
        _assert_clean(response)


async def test_a_check_violation_is_the_500_envelope_without_database_text(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    async def forced_check_violation(session: AsyncSession) -> object:
        # Capacity 0 passes the model but not ck_venues_capacity_min.
        return await make_venue(session, capacity=0)

    _install(test_app, db_session, {"check": forced_check_violation})

    response = await client.get("/violations/check")
    await db_session.rollback()

    assert response.status_code == 500
    body = response.json()
    assert body["error_code"] == ErrorCode.SERVER_ERROR.value
    assert body["request_id"] == response.headers["X-Request-ID"]
    _assert_clean(response)
    assert "ck_venues_capacity_min" not in response.text


async def test_duplicate_programme_name_is_duplicate_resource(
    test_app: FastAPI, client: httpx.AsyncClient, db_session: AsyncSession
) -> None:
    await make_program(db_session, name="BTech")
    await db_session.commit()

    async def duplicate_program(session: AsyncSession) -> object:
        return await make_program(session, name="BTech")

    _install(test_app, db_session, {"program": duplicate_program})

    response = await client.get("/violations/program")
    await db_session.rollback()

    assert response.status_code == 409
    assert response.json()["error_code"] == ErrorCode.DUPLICATE_RESOURCE.value
    _assert_clean(response)
