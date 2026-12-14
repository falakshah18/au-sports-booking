"""``POST /api/v1/admin/bookings/{id}/override`` (#56): no-show and undo, frozen clock.

Clock: Monday 2026-12-14 16:10 IST; slot 16:00-17:00; defaults: ``no_show_after_mins`` 10, walk-in
cutoff 15, quota 1 per sport. Races are #59. The role matrix row is in tests/authz.
"""

from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import BookingStatus, Role, VerificationStatus
from tests.conftest import ClientAs, FreezeTime
from tests.factories import (
    make_block,
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = "2026-12-14T16:10:00+05:30"


def at(h: int, m: int = 0, s: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, s, tzinfo=IST)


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


async def setup_slot(
    session: AsyncSession, capacity: int = 4, players: int = 2
) -> tuple[Venue, list[Booking]]:
    venue = await make_venue(session, await make_sport(session), capacity=capacity)
    bookings = [
        await make_booking(session, await make_student(session), venue, at(16))
        for _ in range(players)
    ]
    return venue, bookings


async def refresh(session: AsyncSession, booking: Booking) -> Booking:
    await session.refresh(booking)
    return booking


# --- NO_SHOW -------------------------------------------------------------------------------


async def test_no_show_marks_frees_spot_audits_once(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    _, (_, second) = await setup_slot(db_session)
    resp = await act(client_as(admin), second, "NO_SHOW", "left early")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["booking"]["status"] == "NO_SHOW"
    assert body["booking"]["spot_no"] == 2
    assert body["booking"]["no_show_by_name"] == "Ravi Kumar"
    assert body["booking"]["no_show_at"].endswith("+05:30")
    assert body["slot"]["booked_count"] == 1
    assert body["slot"]["spots_left"] == 3
    assert body["slot"]["no_show_count"] == 1
    await refresh(db_session, second)
    assert second.no_show_by == admin.id
    log = (await db_session.execute(select(AuditLog))).scalar_one()
    assert log.action_type == "BOOKING_NO_SHOW"
    assert log.target_type == "booking" and log.target_id == str(second.id)
    assert log.details["before"] == {"status": "CONFIRMED", "spot_no": 2}
    assert log.details["after"] == {"status": "NO_SHOW"}
    assert log.details["student_id"] == str(second.user_id)
    outbox = (await db_session.execute(select(func.count()).select_from(EmailOutbox))).scalar_one()
    assert outbox == 0


async def test_boundary_is_inclusive(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    _, (booking, _) = await setup_slot(db_session)
    frozen_time("2026-12-14T16:09:59+05:30")
    body = error(await act(client_as(admin), booking, "NO_SHOW"), 400, "NO_SHOW_TOO_EARLY")
    assert body["details"]["allowed_from"] == "2026-12-14T16:10:00+05:30"
    assert await audit_count(db_session) == 0
    frozen_time("2026-12-14T16:10:00+05:30")
    assert (await act(client_as(admin), booking, "NO_SHOW")).status_code == 200


async def test_allowed_after_the_game_ended_same_day(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    _, (booking, _) = await setup_slot(db_session)
    frozen_time("2026-12-14T18:00:00+05:30")
    assert (await act(client_as(admin), booking, "NO_SHOW")).status_code == 200


async def test_rejects_other_day_wrong_status_unknown_and_cancel(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue, (booking, _) = await setup_slot(db_session)
    yesterday = await make_booking(
        db_session, await make_student(db_session), venue, at(16, day=13)
    )
    client = client_as(admin)
    error(await act(client, yesterday, "NO_SHOW"), 400, "INVALID_OVERRIDE")
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    error(await act(client, booking, "NO_SHOW"), 400, "INVALID_OVERRIDE")
    error(await act(client, booking, "CANCEL", "x"), 400, "INVALID_OVERRIDE")
    ghost = await client.post(
        "/api/v1/admin/bookings/00000000-0000-4000-8000-000000000000/override",
        json={"action": "NO_SHOW"},
    )
    error(ghost, 404, "NOT_FOUND")
    assert await audit_count(db_session) == 1


async def test_freed_spot_bookable_until_walk_in_cutoff_and_quota_not_refunded(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    venue, (booking,) = await setup_slot(db_session, capacity=1, players=1)
    assert (await act(client_as(admin), booking, "NO_SHOW")).status_code == 200
    payload = {
        "venue_id": venue.id,
        "start_time": at(16).isoformat(),
        "end_time": at(17).isoformat(),
    }
    walk_in = await make_student(db_session)
    frozen_time("2026-12-14T16:30:00+05:30")
    assert (await client_as(walk_in).post("/api/v1/bookings", json=payload)).status_code == 201
    other = await make_student(db_session)
    frozen_time("2026-12-14T16:46:00+05:30")
    error(await client_as(other).post("/api/v1/bookings", json=payload), 400, "INVALID_WINDOW")
    # The no-show student's quota stays used.
    frozen_time("2026-12-14T16:10:00+05:30")
    student = await db_session.get(User, booking.user_id)
    assert student is not None
    other_court = await make_venue(db_session, await db_session.get_one(Sport, venue.sport_id))
    again = {
        **payload,
        "venue_id": other_court.id,
        "start_time": at(18).isoformat(),
        "end_time": at(19).isoformat(),
    }
    error(await client_as(student).post("/api/v1/bookings", json=again), 409, "QUOTA_EXCEEDED")


# --- UNDO_NO_SHOW --------------------------------------------------------------------------


async def test_undo_takes_lowest_free_spot_and_audits(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    _, (first, _) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, first, "NO_SHOW")).status_code == 200
    resp = await act(client, first, "UNDO_NO_SHOW")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["booking"]["status"] == "CONFIRMED"
    assert body["booking"]["spot_no"] == 1
    assert body["booking"]["no_show_at"] is None
    assert body["slot"]["booked_count"] == 2 and body["slot"]["no_show_count"] == 0
    await refresh(db_session, first)
    assert first.no_show_at is None and first.no_show_by is None
    actions = sorted((await db_session.scalars(select(AuditLog.action_type))).all())
    assert actions == ["BOOKING_NO_SHOW", "BOOKING_NO_SHOW_UNDONE"]
    log = (
        await db_session.execute(
            select(AuditLog).where(AuditLog.action_type == "BOOKING_NO_SHOW_UNDONE")
        )
    ).scalar_one()
    assert log.details["before"] == {"status": "NO_SHOW"}
    assert log.details["after"] == {"status": "CONFIRMED", "spot_no": 1}


async def test_undo_slot_full_already_booked_not_no_show_and_over(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    venue, (booking,) = await setup_slot(db_session, capacity=1, players=1)
    client = client_as(admin)
    error(await act(client, booking, "UNDO_NO_SHOW"), 400, "INVALID_OVERRIDE")
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    taker = await make_booking(db_session, await make_student(db_session), venue, at(16))
    error(await act(client, booking, "UNDO_NO_SHOW"), 409, "SLOT_FULL")
    taker.status = BookingStatus.CANCELLED_BY_USER
    await db_session.flush()
    # The same student got another spot in the slot meanwhile.
    venue2 = await make_venue(
        db_session, await db_session.get_one(Sport, venue.sport_id), capacity=2
    )
    nos = await make_booking(
        db_session,
        await db_session.get_one(User, booking.user_id),
        venue2,
        at(16),
        status=BookingStatus.NO_SHOW,
    )
    await make_booking(db_session, await db_session.get_one(User, booking.user_id), venue2, at(16))
    error(await act(client, nos, "UNDO_NO_SHOW"), 409, "ALREADY_BOOKED_THIS_SLOT")
    assert await audit_count(db_session) == 1
    # G17: the undo stays open after the game, until midnight IST the same day.
    frozen_time("2026-12-15T00:00:00+05:30")
    error(await act(client, booking, "UNDO_NO_SHOW"), 400, "INVALID_OVERRIDE")
    frozen_time("2026-12-14T17:00:00+05:30")
    assert (await act(client, booking, "UNDO_NO_SHOW")).status_code == 200


# --- Roles ---------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("role", "status", "code"),
    [
        (Role.VIEW_ONLY, 403, "FORBIDDEN_ROLE"),
        (Role.RECEPTION_ADMIN, 200, None),
        (Role.SUPER_ADMIN, 200, None),
    ],
)
async def test_staff_roles(
    db_session: AsyncSession, client_as: ClientAs, role: Role, status: int, code: str | None
) -> None:
    _, (booking, _) = await setup_slot(db_session)
    staff = await make_staff(db_session, role=role)
    resp = await act(client_as(staff), booking, "NO_SHOW")
    assert resp.status_code == status, resp.text
    if code:
        error(resp, status, code)
        await refresh(db_session, booking)
        assert booking.status == BookingStatus.CONFIRMED
        assert await audit_count(db_session) == 0


async def test_student_is_forbidden(db_session: AsyncSession, client_as: ClientAs) -> None:
    _, (booking, _) = await setup_slot(db_session)
    student = await db_session.get_one(User, booking.user_id)
    error(await act(client_as(student), booking, "NO_SHOW"), 403, "FORBIDDEN")


# --- G17: undo until midnight IST the same day; after the game no capacity check -----------


@pytest.mark.parametrize("cutoff", [15, 0])
async def test_undo_after_the_game_is_refused_when_the_freed_spot_was_taken(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    frozen_time: FreezeTime,
    cutoff: int,
) -> None:
    await make_settings(db_session, walk_in_cutoff_mins=cutoff)
    venue, (booking,) = await setup_slot(db_session, capacity=1, players=1)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    # A walk-in takes the freed whole court through POST /bookings: at 16:30 with the default
    # cut-off, or in the last minute with cut-off 0.
    frozen_time("2026-12-14T16:30:00+05:30" if cutoff else "2026-12-14T16:59:30+05:30")
    walk_in = await client_as(await make_student(db_session)).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(16).isoformat(),
            "end_time": at(17).isoformat(),
        },
    )
    assert walk_in.status_code == 201, walk_in.text
    frozen_time("2026-12-14T17:30:00+05:30")  # after the game, before midnight

    body = error(await act(client, booking, "UNDO_NO_SHOW"), 409, "SLOT_FULL")

    assert "taken" in body["message"]
    await refresh(db_session, booking)
    assert (booking.status, booking.spot_no) == (BookingStatus.NO_SHOW, 1)
    assert await audit_count(db_session) == 1  # only the no-show


async def test_undo_after_the_game_takes_another_free_spot_if_its_own_was_taken(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    venue, (first, _) = await setup_slot(db_session, capacity=3, players=2)
    client = client_as(admin)
    assert (await act(client, first, "NO_SHOW")).status_code == 200
    # A walk-in took spot 1 (the lowest free one); spot 3 is still free.
    await make_booking(db_session, await make_student(db_session), venue, at(16))
    frozen_time("2026-12-14T17:00:00+05:30")  # the slot is over at its end

    resp = await act(client, first, "UNDO_NO_SHOW")

    assert resp.status_code == 200, resp.text
    assert resp.json()["booking"]["spot_no"] == 3
    assert resp.json()["slot"]["booked_count"] == 3
    assert resp.json()["slot"]["spots_left"] == 0


async def test_undo_after_the_game_keeps_the_lowest_free_spot(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    _, (first, _) = await setup_slot(db_session, capacity=4, players=2)
    client = client_as(admin)
    assert (await act(client, first, "NO_SHOW")).status_code == 200
    frozen_time("2026-12-14T19:30:00+05:30")

    resp = await act(client, first, "UNDO_NO_SHOW")

    assert resp.status_code == 200, resp.text
    assert resp.json()["booking"]["spot_no"] == 1
    assert resp.json()["slot"]["booked_count"] == 2


async def test_a_no_show_marked_after_the_game_can_be_undone_the_same_day(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    _, (booking, _) = await setup_slot(db_session)
    client = client_as(admin)
    frozen_time("2026-12-14T18:00:00+05:30")
    assert (await act(client, booking, "NO_SHOW")).status_code == 200

    assert (await act(client, booking, "UNDO_NO_SHOW")).status_code == 200


@pytest.mark.parametrize(
    ("clock", "status"),
    [
        ("2026-12-14T23:59:59.999999+05:30", 200),
        ("2026-12-14T18:29:59Z", 200),  # 23:59:59 IST, the clock given in UTC
        ("2026-12-15T00:00:00+05:30", 400),
        ("2026-12-14T18:30:00Z", 400),  # 00:00 IST on the 15th
        ("2026-12-16T12:00:00+05:30", 400),
    ],
)
async def test_undo_closes_at_midnight_ist(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    frozen_time: FreezeTime,
    clock: str,
    status: int,
) -> None:
    _, (booking, _) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    frozen_time(clock)

    resp = await act(client, booking, "UNDO_NO_SHOW")

    assert resp.status_code == status, resp.text
    if status == 400:
        assert resp.json()["error_code"] == "INVALID_OVERRIDE"
        assert "midnight" in resp.json()["message"]
        await refresh(db_session, booking)
        assert booking.status == BookingStatus.NO_SHOW
        assert await audit_count(db_session) == 1


async def test_undo_after_the_game_still_keeps_one_spot_per_student(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    venue, (booking,) = await setup_slot(db_session, capacity=2, players=1)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    student = await db_session.get_one(User, booking.user_id)
    await make_booking(db_session, student, venue, at(16))  # booked again (e.g. bypass_quota)
    frozen_time("2026-12-14T17:30:00+05:30")

    error(await act(client, booking, "UNDO_NO_SHOW"), 409, "ALREADY_BOOKED_THIS_SLOT")


# --- While the game runs, the undo follows the booking rules (attacks) ---------------------


async def test_undo_while_running_refuses_a_court_closed_since(
    db_session: AsyncSession, client_as: ClientAs, admin: User, frozen_time: FreezeTime
) -> None:
    venue, (booking, _) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    venue.is_active = False
    await db_session.flush()

    error(await act(client, booking, "UNDO_NO_SHOW"), 409, "SLOT_UNAVAILABLE")
    frozen_time("2026-12-14T17:05:00+05:30")  # after the game the record can be corrected
    assert (await act(client, booking, "UNDO_NO_SHOW")).status_code == 200


async def test_undo_while_running_refuses_a_closed_sport(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue, (booking, _) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    sport = await db_session.get_one(Sport, venue.sport_id)
    sport.is_active = False
    await db_session.flush()

    error(await act(client, booking, "UNDO_NO_SHOW"), 409, "SLOT_UNAVAILABLE")


async def test_undo_while_running_refuses_a_block_added_since(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue, (booking, _) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    await make_block(db_session, venue, at(16, 30), at(17), reason="Court repair")

    body = error(await act(client, booking, "UNDO_NO_SHOW"), 409, "SLOT_UNAVAILABLE")
    assert body["details"] == {"block_reason": "Court repair"}
    await refresh(db_session, booking)
    assert booking.status == BookingStatus.NO_SHOW


@pytest.mark.parametrize("status", [VerificationStatus.REVOKED, VerificationStatus.EXPIRED])
async def test_undo_while_running_refuses_a_student_whose_access_ended(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    frozen_time: FreezeTime,
    status: VerificationStatus,
) -> None:
    _, (booking, _) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, booking, "NO_SHOW")).status_code == 200
    student = await db_session.get_one(User, booking.user_id)
    student.verification_status = status
    await db_session.flush()

    error(await act(client, booking, "UNDO_NO_SHOW"), 400, "INVALID_OVERRIDE")
    frozen_time("2026-12-14T17:00:00+05:30")
    assert (await act(client, booking, "UNDO_NO_SHOW")).status_code == 200


async def test_undo_of_a_staff_members_kept_booking_while_running(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session), capacity=2)
    kept = await make_booking(
        db_session, await make_staff(db_session, role=Role.VIEW_ONLY), venue, at(16)
    )
    client = client_as(admin)
    assert (await act(client, kept, "NO_SHOW")).status_code == 200

    assert (await act(client, kept, "UNDO_NO_SHOW")).status_code == 200


# --- The optional note on a no-show or undo (attacks) --------------------------------------


@pytest.mark.parametrize(
    ("sent", "stored"),
    [
        ("  left\n\nearly\t", "left early"),
        ("left\x00 early", "left early"),  # JSONB cannot hold NUL: this was a 500
        ("\u202eleft early", "left early"),
        ("\u200b \u200b", None),  # nothing visible: no note
        ("", None),
        ("x" * 500, "x" * 500),
    ],
)
async def test_no_show_note_is_cleaned(
    db_session: AsyncSession, client_as: ClientAs, admin: User, sent: str, stored: str | None
) -> None:
    _, (booking, _) = await setup_slot(db_session)

    resp = await act(client_as(admin), booking, "NO_SHOW", sent)

    assert resp.status_code == 200, resp.text
    log = (await db_session.execute(select(AuditLog))).scalar_one()
    assert log.details.get("reason") == stored


@pytest.mark.parametrize("raw", [b'"' + b"x" * 501 + b'"', b'"left \\ud800 early"'])
async def test_bad_no_show_note_is_invalid_override(
    db_session: AsyncSession, client_as: ClientAs, admin: User, raw: bytes
) -> None:
    _, (booking, _) = await setup_slot(db_session)

    resp = await client_as(admin).post(
        url(booking),
        content=b'{"action": "NO_SHOW", "reason": ' + raw + b"}",
        headers={"Content-Type": "application/json"},
    )

    error(resp, 400, "INVALID_OVERRIDE")
    await refresh(db_session, booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await audit_count(db_session) == 0


async def test_no_show_on_a_future_day_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    tomorrow = await make_booking(db_session, await make_student(db_session), venue, at(16, day=15))

    error(await act(client_as(admin), tomorrow, "NO_SHOW"), 400, "INVALID_OVERRIDE")


async def test_no_show_then_cancel_is_refused_and_cancel_then_no_show_too(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    _, (first, second) = await setup_slot(db_session)
    client = client_as(admin)
    assert (await act(client, first, "NO_SHOW")).status_code == 200
    error(await act(client, first, "CANCEL", "Court lights are out"), 400, "INVALID_OVERRIDE")
    assert (await act(client, second, "CANCEL", "Court lights are out")).status_code == 200
    error(await act(client, second, "NO_SHOW"), 400, "INVALID_OVERRIDE")
    error(await act(client, second, "UNDO_NO_SHOW"), 400, "INVALID_OVERRIDE")
    assert await audit_count(db_session) == 2
