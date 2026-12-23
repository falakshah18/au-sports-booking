"""``POST /api/v1/admin/bookings/{id}/override`` (#56, #57): cancel is the only action.

There is no no-show since migration 0025 (sports office, 14 Dec 2026). Clock: Monday 2026-12-14
16:10 IST; slot 16:00-17:00. The cancel details (reason cleaning, email, audit) are in
test_admin_booking_cancel.py, the races in test_admin_booking_override_races.py and the role matrix
row is in tests/authz.
"""

from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, User, Venue
from app.models.enums import BookingStatus, Role
from tests.conftest import ClientAs, FreezeTime
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = "2026-12-14T16:10:00+05:30"
REASON = "Court lights are out"


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN, full_name="Ravi Kumar")


def url(booking: Booking) -> str:
    return f"/api/v1/admin/bookings/{booking.id}/override"


async def act(
    client: httpx.AsyncClient, booking: Booking, action: str, reason: str | None = None
) -> httpx.Response:
    return await client.post(url(booking), json={"action": action, "reason": reason})


def error(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


async def audit_count(session: AsyncSession) -> int:
    return int((await session.execute(select(func.count()).select_from(AuditLog))).scalar_one())


async def setup_court(session: AsyncSession) -> tuple[Venue, Booking]:
    venue = await make_venue(session, await make_sport(session))
    booking = await make_booking(session, await make_student(session), venue, at(16))
    return venue, booking


async def test_cancel_frees_the_court_and_audits_once(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue, booking = await setup_court(db_session)

    resp = await act(client_as(admin), booking, "CANCEL", REASON)

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["booking"]["status"] == "CANCELLED_BY_ADMIN"
    assert body["booking"]["cancellation_reason"] == REASON
    assert set(body["booking"]) == {"id", "status", "spot_no", "cancellation_reason"}
    assert body["slot"]["venue_id"] == venue.id
    assert body["slot"]["booked_count"] == 0
    assert body["slot"]["spots_left"] == venue.capacity
    assert set(body["slot"]) == {
        "venue_id",
        "start",
        "end",
        "capacity",
        "booked_count",
        "spots_left",
    }
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
    log = (await db_session.execute(select(AuditLog))).scalar_one()
    assert log.action_type == "BOOKING_CANCELLED_BY_STAFF"
    assert log.actor_id == admin.id
    assert log.target_type == "booking" and log.target_id == str(booking.id)
    assert log.details["before"] == {"status": "CONFIRMED"}
    assert log.details["student_id"] == str(booking.user_id)
    mails = (await db_session.execute(select(func.count()).select_from(EmailOutbox))).scalar_one()
    assert mails == 1


@pytest.mark.parametrize("action", ["NO_SHOW", "UNDO_NO_SHOW", "NOTE", "no_show", ""])
async def test_removed_and_unknown_actions_are_validation_errors(
    db_session: AsyncSession, client_as: ClientAs, admin: User, action: str
) -> None:
    _, booking = await setup_court(db_session)

    resp = await act(client_as(admin), booking, action, REASON)

    error(resp, 422, "VALIDATION_ERROR")
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await audit_count(db_session) == 0


async def test_a_reason_is_required(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    _, booking = await setup_court(db_session)
    client = client_as(admin)

    error(await act(client, booking, "CANCEL"), 400, "INVALID_OVERRIDE")
    error(await act(client, booking, "CANCEL", "x"), 400, "INVALID_OVERRIDE")

    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await audit_count(db_session) == 0


async def test_unknown_booking_is_404(client_as: ClientAs, admin: User) -> None:
    resp = await client_as(admin).post(
        "/api/v1/admin/bookings/00000000-0000-4000-8000-000000000000/override",
        json={"action": "CANCEL", "reason": REASON},
    )

    error(resp, 404, "NOT_FOUND")


@pytest.mark.parametrize("role", [Role.ADMIN, Role.SUPER_ADMIN])
async def test_both_staff_roles_may_cancel(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    _, booking = await setup_court(db_session)
    staff = await make_staff(db_session, role=role)

    resp = await act(client_as(staff), booking, "CANCEL", REASON)

    assert resp.status_code == 200, resp.text


async def test_student_is_forbidden(db_session: AsyncSession, client_as: ClientAs) -> None:
    _, booking = await setup_court(db_session)
    student = await db_session.get_one(User, booking.user_id)

    error(await act(client_as(student), booking, "CANCEL", REASON), 403, "FORBIDDEN")

    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await audit_count(db_session) == 0


async def test_a_cancelled_booking_is_not_cancelled_twice(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    _, booking = await setup_court(db_session)
    client = client_as(admin)

    assert (await act(client, booking, "CANCEL", REASON)).status_code == 200
    error(await act(client, booking, "CANCEL", REASON), 400, "INVALID_OVERRIDE")

    assert await audit_count(db_session) == 1


async def test_a_staff_cancelled_court_can_be_booked_again(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue, booking = await setup_court(db_session)
    assert (await act(client_as(admin), booking, "CANCEL", REASON)).status_code == 200

    resp = await client_as(await make_student(db_session)).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(16).isoformat(),
            "end_time": at(17).isoformat(),
            "companions": 0,
        },
    )

    assert resp.status_code == 201, resp.text
