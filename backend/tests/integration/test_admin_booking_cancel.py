"""``POST /api/v1/admin/bookings/{id}/override`` with ``CANCEL`` (#57) against PostgreSQL.

Clock: Monday 2026-12-14 16:20 IST, inside the 16:00-17:00 slot. The role x endpoint matrix is in
tests/authz; the race with the student's own cancel is the last test.
"""

import asyncio
import uuid
from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, User
from app.models.enums import AuditAction, BookingStatus, EmailTemplate, Role
from app.services import booking_overrides
from tests.conftest import ClientAs, CommittedDb, FreezeTime
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = "2026-12-14T16:20:00+05:30"
REASON = "Court lights not working"


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


def url(booking: Booking | uuid.UUID) -> str:
    booking_id = booking if isinstance(booking, uuid.UUID) else booking.id
    return f"/api/v1/admin/bookings/{booking_id}/override"


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


@pytest.fixture
async def staff(db_session: AsyncSession) -> User:
    await make_settings(db_session)
    return await make_staff(db_session, role=Role.RECEPTION_ADMIN)


async def cancel(
    client: httpx.AsyncClient, booking: Booking | uuid.UUID, **body: Any
) -> httpx.Response:
    return await client.post(url(booking), json={"action": "CANCEL", **body})


async def rows(session: AsyncSession, model: Any) -> list[Any]:
    return list((await session.scalars(select(model))).all())


async def test_cancel_one_player_keeps_the_others(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    venue = await make_venue(db_session, sport, name="Court 1", capacity=3)
    aarav = await make_student(db_session, full_name="Aarav Patel", email="aarav@ahduni.edu.in")
    other = await make_student(db_session)
    target = await make_booking(db_session, aarav, venue, at(16), spot_no=1)
    kept = await make_booking(db_session, other, venue, at(16), spot_no=2)

    resp = await cancel(client_as(staff), target, reason=f"  {REASON}  ")

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["status"] == "CANCELLED_BY_ADMIN"
    assert body["cancellation_reason"] == REASON
    assert (body["capacity"], body["booked_count"]) == (3, 1)
    await db_session.refresh(kept)
    assert kept.status == BookingStatus.CONFIRMED
    (mail,) = await rows(db_session, EmailOutbox)
    assert (mail.template, mail.to_email, mail.status) == (
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
        "aarav@ahduni.edu.in",
        "PENDING",
    )
    assert mail.payload == {
        "student_name": "Aarav Patel",
        "cause": "STAFF_CANCEL",
        "reason": REASON,
        "bookings": [
            {
                "booking_id": str(target.id),
                "sport_name": "Badminton",
                "venue_name": "Court 1",
                "start_time": "2026-12-14T16:00:00+05:30",
                "end_time": "2026-12-14T17:00:00+05:30",
            }
        ],
    }
    (audit,) = await rows(db_session, AuditLog)
    assert audit.action_type == AuditAction.BOOKING_CANCELLED_BY_STAFF
    assert audit.actor_id == staff.id
    assert audit.details["before"] == {"status": "CONFIRMED"}
    assert audit.details["after"] == {"status": "CANCELLED_BY_ADMIN", "cancellation_reason": REASON}
    assert audit.details["student_id"] == str(aarav.id)
    assert "target_label" in audit.details


async def test_future_day_booking_can_be_cancelled_and_spot_reused(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session), capacity=1)
    student = await make_student(db_session)
    later = await make_booking(db_session, student, venue, at(10, day=16))

    resp = await cancel(client_as(staff), later, reason=REASON)

    assert resp.status_code == 200, resp.text
    replacement = await make_booking(
        db_session, await make_student(db_session), venue, at(10, day=16)
    )
    assert replacement.spot_no == 1  # the freed spot is reusable (partial unique index)


@pytest.mark.parametrize(
    "body", [{}, {"reason": None}, {"reason": ""}, {"reason": " \t "}, {"reason": "x" * 301}]
)
async def test_bad_reason_is_invalid_override_and_writes_nothing(
    db_session: AsyncSession, client_as: ClientAs, staff: User, body: dict[str, Any]
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await cancel(client_as(staff), booking, **body)

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_OVERRIDE"
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await rows(db_session, EmailOutbox) == []
    assert await rows(db_session, AuditLog) == []


async def test_300_character_reason_is_allowed(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await cancel(client_as(staff), booking, reason="x" * 300)

    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize(
    "state",
    ["ended", "CANCELLED_BY_USER", "CANCELLED_BY_ADMIN", "NO_SHOW"],
)
async def test_not_cancellable_booking_is_invalid_override(
    db_session: AsyncSession, client_as: ClientAs, staff: User, state: str
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    student = await make_student(db_session)
    if state == "ended":
        booking = await make_booking(db_session, student, venue, at(15))
    else:
        extra: dict[str, Any] = {"no_show_at": at(16, 10)} if state == "NO_SHOW" else {}
        booking = await make_booking(
            db_session, student, venue, at(16), status=BookingStatus(state), **extra
        )

    resp = await cancel(client_as(staff), booking, reason=REASON)

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_OVERRIDE"
    assert await rows(db_session, EmailOutbox) == []
    assert await rows(db_session, AuditLog) == []


async def test_unknown_booking_is_404(client_as: ClientAs, staff: User) -> None:
    resp = await cancel(client_as(staff), uuid.uuid4(), reason=REASON)

    assert resp.status_code == 404
    assert resp.json()["error_code"] == "NOT_FOUND"


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN])
async def test_admins_may_cancel(db_session: AsyncSession, client_as: ClientAs, role: Role) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await cancel(client_as(await make_staff(db_session, role=role)), booking, reason=REASON)

    assert resp.status_code == 200, resp.text


async def test_view_only_and_student_are_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, await make_sport(db_session))
    owner = await make_student(db_session)
    booking = await make_booking(db_session, owner, venue, at(16))

    view_only = await cancel(
        client_as(await make_staff(db_session, role=Role.VIEW_ONLY)), booking, reason=REASON
    )
    student = await cancel(client_as(owner), booking, reason=REASON)

    assert (view_only.status_code, view_only.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert (student.status_code, student.json()["error_code"]) == (403, "FORBIDDEN")
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED


async def test_outbox_failure_rolls_the_cancellation_back(
    db_session: AsyncSession, staff: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    await db_session.commit()  # the setup survives the rollback below

    async def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("outbox down")

    monkeypatch.setattr(booking_overrides, "enqueue_booking_cancelled", boom)
    with pytest.raises(RuntimeError):
        await booking_overrides.cancel_booking(
            db_session, actor=staff, booking_id=booking.id, reason=REASON, now=at(16, 20)
        )
    await db_session.rollback()  # what get_session does on an error

    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await rows(db_session, AuditLog) == []


@pytest.mark.slow
async def test_loses_to_a_student_cancel_that_holds_the_row(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        actor = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        venue = await make_venue(setup, await make_sport(setup))
        booking = await make_booking(setup, await make_student(setup), venue, at(16))
        await setup.commit()
        booking_id, actor_id = booking.id, actor.id

    async def staff_cancel() -> BaseException | None:
        async with committed_db.session() as session:
            user = await session.get(User, actor_id)
            assert user is not None
            try:
                await booking_overrides.cancel_booking(
                    session, actor=user, booking_id=booking_id, reason=REASON, now=at(16, 20)
                )
            except ApiError as exc:
                return exc
            return None

    async with committed_db.session() as student_side:
        # Student cancel holds the row lock; staff waits, then sees the new status.
        await student_side.execute(
            update(Booking)
            .where(Booking.id == booking_id)
            .values(status=BookingStatus.CANCELLED_BY_USER)
        )
        racing = asyncio.create_task(staff_cancel())
        await asyncio.sleep(0.5)
        assert not racing.done()
        await student_side.commit()
        error = await racing

    assert isinstance(error, ApiError)
    assert error.error_code == "INVALID_OVERRIDE"
    async with committed_db.session() as check:
        assert await rows(check, EmailOutbox) == []
        assert await rows(check, AuditLog) == []
