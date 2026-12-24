"""``POST /api/v1/admin/bookings/manual`` (#284): staff book a spot on behalf of a student.

Clock: Monday 2026-12-14 10:00 IST. Defaults: hours 08:00-21:00, 60-minute slots, walk-in cutoff
15, same-day-only for students (``advance_booking_days`` 0), quota 1 per sport. The student's
``verified_until`` is 180 days out, so 2026-12-20 is a day only staff can book. Races are in
``tests/concurrency/test_manual_booking_races.py``; hostile inputs in
``test_admin_manual_booking_attacks.py``; the role matrix row is in ``tests/authz``.
"""

import uuid
from datetime import date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import ROLE_PERMISSIONS, Permission
from app.core.config import AppConfig
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import (
    AuditAction,
    AuditTarget,
    BookingStatus,
    QuotaScope,
    Role,
    VerificationStatus,
)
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

NOW = "2026-12-14T10:00:00+05:30"
URL = "/api/v1/admin/bookings/manual"
FUTURE = 20  # Sunday 2026-12-20, six days after the clock
BOOKING_KEYS = {
    "id",
    "user_id",
    "venue_id",
    "venue_name",
    "sport_id",
    "sport_name",
    "booking_date",
    "start_time",
    "end_time",
    "status",
    "spot_no",
    "player_count",
    "cancellation_reason",
    "cancelled_at",
    "created_at",
    "capacity",
    "booked_count",
    "cancel_until",
    "undo_until",
    "can_cancel",
}


def at(h: int, m: int = 0, day: int = FUTURE) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)  # the documented defaults; tests override per case


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN, full_name="Ravi Kumar")


async def court(session: AsyncSession, capacity: int = 1, sport: Sport | None = None) -> Venue:
    return await make_venue(session, sport or await make_sport(session), capacity=capacity)


def body(
    student: User,
    venue: Venue,
    start: datetime,
    end: datetime | None = None,
    **extra: Any,
) -> dict[str, Any]:
    return {
        "user_id": str(student.id),
        "venue_id": venue.id,
        "start_time": start.isoformat(),
        "end_time": (end or start + timedelta(hours=1)).isoformat(),
        "companions": 0,
        **extra,
    }


async def book_for(
    client: httpx.AsyncClient,
    student: User,
    venue: Venue,
    start: datetime,
    end: datetime | None = None,
    **extra: Any,
) -> httpx.Response:
    return await client.post(URL, json=body(student, venue, start, end, **extra))


def assert_error(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    parsed: dict[str, Any] = resp.json()
    assert parsed["error_code"] == code, parsed
    return parsed


async def count(session: AsyncSession, model: type) -> int:
    return int((await session.execute(select(func.count()).select_from(model))).scalar_one())


async def confirmed_count(session: AsyncSession, venue: Venue) -> int:
    stmt = select(func.count()).where(
        Booking.venue_id == venue.id, Booking.status == BookingStatus.CONFIRMED
    )
    return int((await session.execute(stmt)).scalar_one())


# --- Happy path ----------------------------------------------------------------------------


async def test_super_admin_books_a_day_students_cannot_book_yet(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=4)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert set(out) == BOOKING_KEYS
    assert out["user_id"] == str(student.id)
    assert out["venue_id"] == venue.id
    assert out["status"] == "CONFIRMED"
    assert out["spot_no"] == 1
    assert out["booked_count"] == 1
    assert out["capacity"] == 4
    assert out["booking_date"] == "2026-12-20"
    assert out["start_time"] == "2026-12-20T09:00:00+05:30"
    assert out["end_time"] == "2026-12-20T10:00:00+05:30"
    assert out["created_at"].endswith("+05:30")
    assert resp.headers["cache-control"] == "no-store"
    row = (await db_session.execute(select(Booking))).scalar_one()
    assert (row.user_id, row.venue_id, row.status) == (student.id, venue.id, "CONFIRMED")
    assert str(row.id) == out["id"]


async def test_an_admin_may_book_too(db_session: AsyncSession, client_as: ClientAs) -> None:
    staff = await make_staff(db_session, role=Role.ADMIN)
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(staff), student, venue, at(9))

    assert resp.status_code == 201, resp.text
    assert resp.json()["user_id"] == str(student.id)


async def test_the_student_sees_it_in_their_own_upcoming_bookings(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    made = await book_for(client_as(admin), student, venue, at(9))

    mine = await client_as(student).get("/api/v1/me/bookings")

    assert mine.status_code == 200, mine.text
    assert [b["id"] for b in mine.json()["upcoming"]] == [made.json()["id"]]


async def test_a_manual_booking_takes_the_next_free_spot_and_counts_the_slot(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=3)
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert resp.status_code == 201, resp.text
    assert (resp.json()["spot_no"], resp.json()["booked_count"]) == (2, 2)


async def test_today_is_allowed_as_long_as_the_walk_in_cutoff_is_not_passed(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(12, day=14))

    assert resp.status_code == 201, resp.text
    assert resp.json()["booking_date"] == "2026-12-14"


async def test_a_time_sent_in_utc_is_the_same_slot(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    payload = body(student, venue, at(9))
    payload["start_time"] = "2026-12-20T03:30:00Z"  # 09:00 IST
    payload["end_time"] = "2026-12-20T04:30:00Z"

    resp = await client_as(admin).post(URL, json=payload)

    assert resp.status_code == 201, resp.text
    assert resp.json()["start_time"] == "2026-12-20T09:00:00+05:30"


async def test_the_last_day_of_access_is_bookable_and_the_day_after_is_not(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, verified_until=date(2026, 12, 20))

    ok = await book_for(client_as(admin), student, venue, at(9))
    late = await book_for(client_as(admin), student, venue, at(9, day=21))

    assert ok.status_code == 201, ok.text
    assert_error(late, 403, "ACCOUNT_UNVERIFIED")
    assert await confirmed_count(db_session, venue) == 1


# --- Audit trail and emails ----------------------------------------------------------------


async def test_one_audit_row_names_the_staff_member_the_student_and_the_booking(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    row = (await db_session.execute(select(AuditLog))).scalar_one()
    assert row.action_type == AuditAction.BOOKING_MANUAL_CREATED
    assert row.target_type == AuditTarget.BOOKING
    assert row.target_id == resp.json()["id"]
    assert row.actor_id == admin.id
    assert row.actor_role == Role.SUPER_ADMIN
    assert row.details["after"] == {"status": "CONFIRMED", "spot_no": 1, "player_count": 1}
    assert row.details["student_id"] == str(student.id)
    assert row.details["bypass_quota"] is False


async def test_the_desk_records_the_party_size(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9), companions=4)

    assert resp.status_code == 201, resp.text
    assert resp.json()["player_count"] == 5
    booking = await db_session.get(Booking, uuid.UUID(resp.json()["id"]))
    assert booking is not None and booking.player_count == 5
    row = (await db_session.execute(select(AuditLog))).scalar_one()
    assert row.details["after"] == {"status": "CONFIRMED", "spot_no": 1, "player_count": 5}


async def test_the_activity_log_reads_it_in_plain_english(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    venue = await make_venue(db_session, sport, name="Badminton Court 1", capacity=1)
    student = await make_student(db_session, full_name="Riya Shah")
    await book_for(client_as(admin), student, venue, at(16))

    log = await client_as(admin).get("/api/v1/admin/audit-logs")

    assert log.status_code == 200, log.text
    assert [item["summary"] for item in log.json()["items"]] == [
        "Ravi Kumar booked a court for Riya Shah (Badminton Court 1, 20 Dec, 4:00 PM)"
    ]


async def test_no_email_is_queued_for_a_booking_confirmation(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """Rule 7: students are not emailed for booking confirmations, manual ones included."""
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert resp.status_code == 201
    assert await count(db_session, EmailOutbox) == 0


async def test_a_refused_booking_leaves_no_audit_row(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, venue, at(9))

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert_error(resp, 409, "ALREADY_BOOKED_THIS_SLOT")
    assert await count(db_session, AuditLog) == 0


# --- Quota ---------------------------------------------------------------------------------


async def test_the_quota_is_enforced_by_default(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session)
    first = await make_venue(db_session, sport, capacity=1)
    second = await make_venue(db_session, sport, capacity=1)
    student = await make_student(db_session)
    await make_booking(db_session, student, first, at(9))

    resp = await book_for(client_as(admin), student, second, at(11))

    assert_error(resp, 409, "QUOTA_EXCEEDED")
    assert await confirmed_count(db_session, second) == 0
    assert await count(db_session, AuditLog) == 0


async def test_bypass_quota_books_past_the_quota_and_the_audit_row_says_so(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session)
    first = await make_venue(db_session, sport, capacity=1)
    second = await make_venue(db_session, sport, capacity=1)
    student = await make_student(db_session)
    await make_booking(db_session, student, first, at(9))

    resp = await book_for(client_as(admin), student, second, at(11), bypass_quota=True)

    assert resp.status_code == 201, resp.text
    row = (await db_session.execute(select(AuditLog))).scalar_one()
    assert row.details["bypass_quota"] is True


async def test_a_quota_of_two_lets_the_second_in_and_refuses_the_third(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session)
    courts = [await make_venue(db_session, sport, capacity=1) for _ in range(3)]
    student = await make_student(db_session)
    await make_settings(db_session, default_daily_quota=2)
    client = client_as(admin)

    first = await book_for(client, student, courts[0], at(9))
    second = await book_for(client, student, courts[1], at(10))
    third = await book_for(client, student, courts[2], at(11))

    assert (first.status_code, second.status_code) == (201, 201)
    assert_error(third, 409, "QUOTA_EXCEEDED")


async def test_the_quota_is_counted_per_day_so_another_day_is_free(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, venue, at(9, day=19))

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert resp.status_code == 201, resp.text


async def test_per_court_quota_and_max_courts_are_part_of_the_quota(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await make_settings(
        db_session, quota_scope=QuotaScope.PER_COURT, default_daily_quota=1, max_courts_per_day=1
    )
    sport = await make_sport(db_session)
    first = await make_venue(db_session, sport, capacity=1)
    second = await make_venue(db_session, sport, capacity=1)
    student = await make_student(db_session)
    await make_booking(db_session, student, first, at(9))
    client = client_as(admin)

    other_court = await book_for(client, student, second, at(11))
    bypassed = await book_for(client, student, second, at(11), bypass_quota=True)

    assert_error(other_court, 409, "QUOTA_EXCEEDED")
    assert bypassed.status_code == 201, bypassed.text


async def test_bypass_quota_does_not_bypass_the_one_spot_per_student_rule(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=4)
    student = await make_student(db_session)
    await make_booking(db_session, student, venue, at(9))

    resp = await book_for(client_as(admin), student, venue, at(9), bypass_quota=True)

    assert_error(resp, 409, "ALREADY_BOOKED_THIS_SLOT")
    assert await confirmed_count(db_session, venue) == 1


# --- Time: the walk-in cutoff and the grid -------------------------------------------------


@pytest.mark.parametrize(
    ("now", "ok"),
    [
        ("2026-12-14T11:44:59+05:30", True),  # 15 min and 1 s left
        ("2026-12-14T11:45:00+05:30", True),  # exactly the cutoff: still bookable
        ("2026-12-14T11:45:01+05:30", False),  # 14 min 59 s left
        ("2026-12-14T11:59:00+05:30", False),
        ("2026-12-14T12:00:00+05:30", False),  # over
    ],
)
async def test_the_walk_in_cutoff_applies_to_staff_to_the_second(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    frozen_time: FreezeTime,
    now: str,
    ok: bool,
) -> None:
    frozen_time(now)
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(11, day=14))

    if ok:
        assert resp.status_code == 201, resp.text
    else:
        assert_error(resp, 400, "INVALID_WINDOW")
        assert await confirmed_count(db_session, venue) == 0


@pytest.mark.parametrize("day", [13, 1])
async def test_a_past_day_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: User, day: int
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(12, day=day))

    assert_error(resp, 400, "INVALID_WINDOW")


@pytest.mark.parametrize(
    ("start", "end"),
    [
        (at(9, 30), at(10, 30)),  # off the grid
        (at(9), at(11)),  # two slots in one request
        (at(9), at(9, 30)),  # half a slot
        (at(7), at(8)),  # before opening
        (at(20), at(22)),  # across closing
        (at(21), at(22)),  # after closing
        (at(10), at(9)),  # backwards
        (at(10), at(10)),  # empty
    ],
)
async def test_only_an_exact_slot_can_be_booked(
    db_session: AsyncSession, client_as: ClientAs, admin: User, start: datetime, end: datetime
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, start, end)

    assert_error(resp, 400, "INVALID_WINDOW")
    assert await confirmed_count(db_session, venue) == 0


async def test_a_sport_with_its_own_slot_length_uses_that_grid(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session, slot_duration_override=30)
    venue = await make_venue(db_session, sport, capacity=1)
    student = await make_student(db_session)

    on_grid = await book_for(client_as(admin), student, venue, at(9, 30), at(10))
    hour = await book_for(client_as(admin), student, venue, at(11), at(12))

    assert on_grid.status_code == 201, on_grid.text
    assert_error(hour, 400, "INVALID_WINDOW")


# --- Capacity and availability -------------------------------------------------------------


async def test_a_full_court_is_slot_full_by_one(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=2)
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert_error(resp, 409, "SLOT_FULL")
    assert await confirmed_count(db_session, venue) == 2
    assert await count(db_session, AuditLog) == 0


async def test_one_spot_left_is_taken_and_the_next_try_is_full(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=2)
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    last, late = await make_student(db_session), await make_student(db_session)

    first = await book_for(client_as(admin), last, venue, at(9))
    second = await book_for(client_as(admin), late, venue, at(9))

    assert first.status_code == 201, first.text
    assert_error(second, 409, "SLOT_FULL")


async def test_a_cancelled_spot_can_be_booked_again(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=1)
    other = await make_student(db_session)
    await make_booking(
        db_session,
        other,
        venue,
        at(9),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="Court flooded",
    )
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert resp.status_code == 201, resp.text


async def test_the_student_already_in_the_slot_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=4)
    student = await make_student(db_session)
    await make_booking(db_session, student, venue, at(9))

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert_error(resp, 409, "ALREADY_BOOKED_THIS_SLOT")


async def test_a_blocked_slot_is_unavailable_with_the_reason(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    await make_block(db_session, venue, at(9), at(11), reason="Tournament")

    resp = await book_for(client_as(admin), student, venue, at(10))

    parsed = assert_error(resp, 409, "SLOT_UNAVAILABLE")
    assert parsed["details"]["block_reason"] == "Tournament"
    assert await confirmed_count(db_session, venue) == 0


async def test_the_slot_after_a_block_is_still_open(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    await make_block(db_session, venue, at(9), at(10))

    resp = await book_for(client_as(admin), student, venue, at(10))

    assert resp.status_code == 201, resp.text


async def test_a_closed_court_is_unavailable(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session), is_active=False)
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert_error(resp, 409, "SLOT_UNAVAILABLE")


async def test_a_closed_sport_is_unavailable_even_with_an_open_court(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session, is_active=False))
    student = await make_student(db_session)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert_error(resp, 409, "SLOT_UNAVAILABLE")
    assert await confirmed_count(db_session, venue) == 0


async def test_an_unknown_court_is_not_found(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    student = await make_student(db_session)
    payload = {
        "user_id": str(student.id),
        "venue_id": 2_000_000_000,
        "start_time": at(9).isoformat(),
        "end_time": at(10).isoformat(),
        "companions": 0,
    }

    resp = await client_as(admin).post(URL, json=payload)

    assert_error(resp, 404, "NOT_FOUND")


# --- Who can be booked ---------------------------------------------------------------------


async def test_an_unknown_student_is_not_found_and_a_staff_member_is_not_a_student(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    colleague = await make_staff(db_session, role=Role.ADMIN)
    client = client_as(admin)
    unknown = body(await make_student(db_session), venue, at(9))
    unknown["user_id"] = str(uuid.uuid4())

    missing = await client.post(URL, json=unknown)
    staff = await book_for(client, colleague, venue, at(9))
    myself = await book_for(client, admin, venue, at(9))

    assert_error(missing, 404, "NOT_FOUND")
    assert_error(staff, 404, "NOT_FOUND")
    assert_error(myself, 404, "NOT_FOUND")
    assert await confirmed_count(db_session, venue) == 0
    assert await count(db_session, AuditLog) == 0


@pytest.mark.parametrize(
    "status",
    [VerificationStatus.PENDING, VerificationStatus.REVOKED, VerificationStatus.EXPIRED],
)
async def test_a_student_who_is_not_approved_cannot_be_booked(
    db_session: AsyncSession, client_as: ClientAs, admin: User, status: VerificationStatus
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, status=status)

    resp = await book_for(client_as(admin), student, venue, at(9))

    parsed = assert_error(resp, 403, "ACCOUNT_UNVERIFIED")
    assert "Your" not in parsed["message"]  # worded for the staff member, not the student
    assert await confirmed_count(db_session, venue) == 0
    assert await count(db_session, AuditLog) == 0


async def test_an_approved_student_whose_date_has_passed_is_expired_even_before_the_sweep(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, verified_until=date(2026, 12, 13))  # yesterday

    resp = await book_for(client_as(admin), student, venue, at(9))

    parsed = assert_error(resp, 403, "ACCOUNT_UNVERIFIED")
    assert "13 December 2026" in parsed["message"]


async def test_a_student_who_has_not_finished_onboarding_cannot_be_booked(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, with_id_card=False)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert_error(resp, 403, "ACCOUNT_UNVERIFIED")


async def test_a_student_beyond_their_access_is_told_when_it_ends(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, verified_until=date(2026, 12, 18))

    resp = await book_for(client_as(admin), student, venue, at(9, day=19))

    parsed = assert_error(resp, 403, "ACCOUNT_UNVERIFIED")
    assert "18 December 2026" in parsed["message"]
    assert "Your" not in parsed["message"]


@pytest.mark.parametrize(
    "terms",
    [
        pytest.param({"terms_accepted_at": None, "terms_version": None}, id="never-accepted"),
        pytest.param({"terms_version": "2026-01-01"}, id="older-version"),
    ],
)
async def test_a_desk_booking_skips_the_accepted_terms_check(
    db_session: AsyncSession, client_as: ClientAs, admin: User, terms: dict[str, Any]
) -> None:
    """Decided 18 Dec 2026: staff book for an approved student who has not accepted the latest
    rules; the student's own booking still needs them (defence in depth)."""
    venue = await court(db_session, capacity=2)
    student = await make_student(db_session, **terms)

    resp = await book_for(client_as(admin), student, venue, at(9))

    assert resp.status_code == 201, resp.text
    assert resp.json()["user_id"] == str(student.id)
    assert await confirmed_count(db_session, venue) == 1
    assert await count(db_session, AuditLog) == 1
    # The student's own request is refused until they accept (nothing about the desk changed it).
    own = await client_as(student).post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": at(11, day=14).isoformat(),
            "end_time": at(12, day=14).isoformat(),
            "companions": 0,
        },
    )
    assert_error(own, 403, "TERMS_NOT_ACCEPTED")
    assert await confirmed_count(db_session, venue) == 1


async def test_skipping_the_terms_does_not_skip_the_verification_or_the_cutoff_checks(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    unverified = await make_student(
        db_session, status=VerificationStatus.PENDING, terms_accepted_at=None
    )
    expired = await make_student(
        db_session, verified_until=date(2026, 12, 13), terms_accepted_at=None, terms_version=None
    )
    approved = await make_student(db_session, terms_accepted_at=None, terms_version=None)

    for student in (unverified, expired):
        resp = await book_for(client_as(admin), student, venue, at(9))
        assert_error(resp, 403, "ACCOUNT_UNVERIFIED")
    past = await book_for(client_as(admin), approved, venue, at(9, day=14))
    assert_error(past, 400, "INVALID_WINDOW")
    assert await confirmed_count(db_session, venue) == 0
    assert await count(db_session, AuditLog) == 0


async def test_skipping_the_terms_does_not_skip_the_daily_limit_unless_staff_ask(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=2)
    student = await make_student(db_session, terms_accepted_at=None, terms_version=None)

    first = await book_for(client_as(admin), student, venue, at(9))
    second = await book_for(client_as(admin), student, venue, at(11))
    bypassed = await book_for(client_as(admin), student, venue, at(11), bypass_quota=True)

    assert first.status_code == 201, first.text
    assert_error(second, 409, "QUOTA_EXCEEDED")
    assert bypassed.status_code == 201, bypassed.text
    assert await confirmed_count(db_session, venue) == 2


# --- Who may call it -----------------------------------------------------------------------


async def test_without_a_session_it_is_401_and_without_an_origin_403(
    db_session: AsyncSession, client: httpx.AsyncClient, test_config: AppConfig
) -> None:
    payload = {
        "user_id": "0b5c7c7e-6c0d-4f8e-9a53-2b1a3f0d9a11",
        "venue_id": 1,
        "start_time": at(9).isoformat(),
        "end_time": at(10).isoformat(),
        "companions": 0,
    }

    no_origin = await client.post(URL, json=payload)
    signed_out = await client.post(
        URL, json=payload, headers={"Origin": test_config.CORS_ORIGINS[0]}
    )

    assert_error(no_origin, 403, "CSRF_FAILED")
    assert_error(signed_out, 401, "UNAUTHENTICATED")


async def test_a_student_cannot_call_it_and_nothing_is_booked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    friend = await make_student(db_session)

    own = await book_for(client_as(student), student, venue, at(9), bypass_quota=True)
    other = await book_for(client_as(student), friend, venue, at(9))

    assert_error(own, 403, "FORBIDDEN")
    assert_error(other, 403, "FORBIDDEN")
    assert await confirmed_count(db_session, venue) == 0
    assert await count(db_session, AuditLog) == 0


async def test_a_student_sending_a_valid_body_for_a_non_student_target_still_gets_403(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    resp = await book_for(client_as(student), admin, venue, at(9))

    assert_error(resp, 403, "FORBIDDEN")


async def test_it_needs_the_csrf_token(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    client = client_as(admin)
    del client.headers["X-CSRF-Token"]

    resp = await book_for(client, student, venue, at(9))

    assert_error(resp, 403, "CSRF_FAILED")
    assert await confirmed_count(db_session, venue) == 0


async def test_a_staff_role_without_manage_bookings_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    roles = [
        role
        for role, permissions in ROLE_PERMISSIONS.items()
        if role != Role.STUDENT and Permission.MANAGE_BOOKINGS not in permissions
    ]
    for role in roles:
        staff = await make_staff(db_session, role=role)
        resp = await book_for(client_as(staff), student, venue, at(9))
        assert_error(resp, 403, "FORBIDDEN_ROLE")
    assert await confirmed_count(db_session, venue) == 0


# --- Double submit -------------------------------------------------------------------------


async def test_the_same_request_twice_books_once(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=4)
    student = await make_student(db_session)
    client = client_as(admin)

    first = await book_for(client, student, venue, at(9))
    second = await book_for(client, student, venue, at(9))

    assert first.status_code == 201, first.text
    assert_error(second, 409, "ALREADY_BOOKED_THIS_SLOT")
    assert await confirmed_count(db_session, venue) == 1
    assert await count(db_session, AuditLog) == 1


async def test_the_same_request_twice_on_a_one_spot_court_books_once(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session, capacity=1)
    student = await make_student(db_session)
    client = client_as(admin)

    first = await book_for(client, student, venue, at(9))
    second = await book_for(client, student, venue, at(9))

    assert first.status_code == 201, first.text
    assert second.status_code == 409
    assert second.json()["error_code"] in {"ALREADY_BOOKED_THIS_SLOT", "SLOT_FULL"}
    assert await confirmed_count(db_session, venue) == 1


# --- A staff member's old bookings and the other routes ------------------------------------


async def test_the_staff_member_who_books_is_not_the_booked_student(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)

    await book_for(client_as(admin), student, venue, at(9))

    row = (await db_session.execute(select(Booking))).scalar_one()
    assert row.user_id == student.id
    assert row.user_id != admin.id


async def test_a_manual_booking_can_be_cancelled_by_the_student_like_any_other(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    made = await book_for(client_as(admin), student, venue, at(9))

    cancelled = await client_as(student).post(f"/api/v1/bookings/{made.json()['id']}/cancel")

    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "CANCELLED_BY_USER"
    assert await confirmed_count(db_session, venue) == 0
