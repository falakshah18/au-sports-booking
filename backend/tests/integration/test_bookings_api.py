"""``POST /api/v1/bookings`` (#51) against PostgreSQL with a frozen clock.

Clock: Monday 2026-12-14 07:00 IST; default hours 08:00-20:00, 60-minute slots, walk-in cutoff 15,
same-day booking only, quota 1 per sport. Concurrency tests are #59; here only sequential
double-submit and last-spot cases.
"""

from datetime import date, datetime, time, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import Booking, Sport, Venue
from app.models.enums import BookingStatus, QuotaScope, Role, VerificationStatus
from app.repositories import bookings as bookings_repo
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

NOW = "2026-12-14T07:00:00+05:30"
URL = "/api/v1/bookings"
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
    "cancellation_reason",
    "created_at",
    "capacity",
    "booked_count",
}


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)  # the documented defaults; tests override per case


async def court(session: AsyncSession, capacity: int = 1, sport: Sport | None = None) -> Venue:
    return await make_venue(session, sport or await make_sport(session), capacity=capacity)


async def book(
    client: httpx.AsyncClient,
    venue: Venue,
    start: datetime,
    end: datetime | None = None,
) -> httpx.Response:
    end = end or start + timedelta(hours=1)
    return await client.post(
        URL,
        json={
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": end.isoformat(),
        },
    )


def assert_error(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


# --- Happy path and privacy ----------------------------------------------------------------


async def test_books_spot_one_then_two_with_counts_and_exact_keys(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session, capacity=4)
    first = await make_student(db_session)
    second = await make_student(db_session)

    resp = await book(client_as(first), venue, at(9))
    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert set(body) == BOOKING_KEYS
    assert body["spot_no"] == 1
    assert body["booked_count"] == 1
    assert body["capacity"] == 4
    assert body["user_id"] == str(first.id)
    assert body["status"] == "CONFIRMED"
    assert body["booking_date"] == "2026-12-14"
    assert body["start_time"] == "2026-12-14T09:00:00+05:30"
    assert body["end_time"] == "2026-12-14T10:00:00+05:30"
    assert body["created_at"].endswith("+05:30")
    assert body["cancellation_reason"] is None
    assert resp.headers["cache-control"] == "no-store"

    resp = await book(client_as(second), venue, at(9))
    assert resp.status_code == 201, resp.text
    assert resp.json()["spot_no"] == 2
    assert resp.json()["booked_count"] == 2
    assert str(first.id) not in resp.text


async def test_client_cannot_send_server_derived_fields(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    payload = {
        "venue_id": venue.id,
        "start_time": at(9).isoformat(),
        "end_time": at(10).isoformat(),
    }
    for extra in ({"spot_no": 3}, {"user_id": str(student.id)}, {"booking_date": "2026-12-14"}):
        resp = await client_as(student).post(URL, json=payload | extra)
        assert_error(resp, 422, "VALIDATION_ERROR")


async def test_naive_timestamps_are_rejected(db_session: AsyncSession, client_as: ClientAs) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    resp = await client_as(student).post(
        URL,
        json={
            "venue_id": venue.id,
            "start_time": "2026-12-14T09:00:00",
            "end_time": "2026-12-14T10:00:00",
        },
    )
    assert_error(resp, 422, "VALIDATION_ERROR")


# --- Access --------------------------------------------------------------------------------


async def test_staff_caller_gets_forbidden_role(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    staff = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    assert_error(await book(client_as(staff), venue, at(9)), 403, "FORBIDDEN_ROLE")


async def test_missing_csrf_header_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    client = client_as(await make_student(db_session))
    client.headers.pop("X-CSRF-Token")
    assert_error(await book(client, venue, at(9)), 403, "CSRF_FAILED")


async def test_unknown_court_is_404(db_session: AsyncSession, client_as: ClientAs) -> None:
    student = await make_student(db_session)
    resp = await client_as(student).post(
        URL,
        json={"venue_id": 999999, "start_time": at(9).isoformat(), "end_time": at(10).isoformat()},
    )
    assert_error(resp, 404, "NOT_FOUND")


# --- 403 ACCOUNT_UNVERIFIED ----------------------------------------------------------------


@pytest.mark.parametrize(
    "status",
    [VerificationStatus.PENDING, VerificationStatus.REVOKED, VerificationStatus.EXPIRED],
)
async def test_unverified_statuses_cannot_book(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, status=status)
    assert_error(await book(client_as(student), venue, at(9)), 403, "ACCOUNT_UNVERIFIED")


async def test_student_without_id_photos_cannot_book(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session, with_id_card=False, verified_until=date(2027, 6, 1))
    assert_error(await book(client_as(student), venue, at(9)), 403, "ACCOUNT_UNVERIFIED")


async def test_booking_after_verified_until_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, advance_booking_days=3)
    venue = await court(db_session)
    student = await make_student(db_session, verified_until=date(2026, 12, 14))
    assert (await book(client_as(student), venue, at(9))).status_code == 201
    other = await make_student(db_session, verified_until=date(2026, 12, 14))
    assert_error(await book(client_as(other), venue, at(9, day=15)), 403, "ACCOUNT_UNVERIFIED")


async def test_unverified_is_checked_before_the_court(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    inactive = await make_venue(db_session, sport, is_active=False)
    blocked = await make_venue(db_session, sport)
    await make_block(db_session, blocked, at(9), at(10))
    pending = await make_student(db_session, status=VerificationStatus.PENDING)
    client = client_as(pending)
    assert_error(await book(client, inactive, at(9)), 403, "ACCOUNT_UNVERIFIED")
    assert_error(await book(client, blocked, at(9)), 403, "ACCOUNT_UNVERIFIED")


# --- 409 SLOT_UNAVAILABLE ------------------------------------------------------------------


async def test_inactive_court_and_inactive_sport_are_unavailable(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    inactive_court = await make_venue(db_session, await make_sport(db_session), is_active=False)
    closed_sport = await make_sport(db_session, is_active=False)
    court_of_closed_sport = await make_venue(db_session, closed_sport)
    client = client_as(await make_student(db_session))
    assert_error(await book(client, inactive_court, at(9)), 409, "SLOT_UNAVAILABLE")
    assert_error(await book(client, court_of_closed_sport, at(9)), 409, "SLOT_UNAVAILABLE")


async def test_blocked_slot_is_unavailable_with_the_reason(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session)
    await make_block(db_session, venue, at(9), at(10), reason="Practice")
    body = assert_error(
        await book(client_as(await make_student(db_session)), venue, at(9)),
        409,
        "SLOT_UNAVAILABLE",
    )
    assert body["details"] == {"block_reason": "Practice"}
    assert "Practice" in body["message"]


# --- 400 INVALID_WINDOW --------------------------------------------------------------------


async def test_invalid_windows(db_session: AsyncSession, client_as: ClientAs) -> None:
    venue = await court(db_session)
    client = client_as(await make_student(db_session))
    cases = [
        (at(9, 30), at(10, 30)),  # misaligned
        (at(9), at(11)),  # two slots
        (at(9), at(9)),  # empty
        (at(10), at(9)),  # reversed
        (at(9, day=15), at(10, day=15)),  # tomorrow, advance_booking_days = 0
        (at(7), at(8)),  # before opening
        (at(6, day=13), at(7, day=13)),  # yesterday
    ]
    for start, end in cases:
        assert_error(await book(client, venue, start, end), 400, "INVALID_WINDOW")


async def test_walk_in_cutoff(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    other = await make_student(db_session)
    frozen_time("2026-12-14T12:46:00+05:30")  # 14 minutes left of 12:00-13:00
    assert_error(await book(client_as(student), venue, at(12)), 400, "INVALID_WINDOW")
    frozen_time("2026-12-14T12:40:00+05:30")  # 20 minutes left
    assert (await book(client_as(other), venue, at(12))).status_code == 201


async def test_short_final_slot_and_sub_slot_after_a_block_are_bookable_and_count(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, opening_time=time(8, 10))
    sport = await make_sport(db_session)
    venue = await court(db_session, sport=sport)
    await make_block(db_session, venue, at(8, 10), at(9, 40))
    student = await make_student(db_session)
    client = client_as(student)

    resp = await book(client, venue, at(9, 40), at(10, 10))  # sub-slot left by the block
    assert resp.status_code == 201, resp.text
    # It used the student's quota of 1.
    other_court = await court(db_session, sport=sport)
    assert_error(await book(client, other_court, at(19, 10), at(20)), 409, "QUOTA_EXCEEDED")
    fresh = await make_student(db_session)
    assert (await book(client_as(fresh), venue, at(19, 10), at(20))).status_code == 201


# --- Duplicates, quota, capacity -----------------------------------------------------------


async def test_double_submit_is_already_booked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session, capacity=4)
    client = client_as(await make_student(db_session))
    assert (await book(client, venue, at(9))).status_code == 201
    assert_error(await book(client, venue, at(9)), 409, "ALREADY_BOOKED_THIS_SLOT")
    count = await bookings_repo.count_confirmed_overlapping(db_session, venue.id, at(9), at(10))
    assert count == 1


async def test_per_sport_quota(db_session: AsyncSession, client_as: ClientAs) -> None:
    sport = await make_sport(db_session)
    a = await court(db_session, sport=sport)
    b = await court(db_session, sport=sport)
    client = client_as(await make_student(db_session))
    assert (await book(client, a, at(9))).status_code == 201
    assert_error(await book(client, b, at(11)), 409, "QUOTA_EXCEEDED")
    # Another sport has its own quota.
    assert (await book(client, await court(db_session), at(11))).status_code == 201


async def test_per_court_quota(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, quota_scope=QuotaScope.PER_COURT)
    sport = await make_sport(db_session)
    a = await court(db_session, sport=sport)
    b = await court(db_session, sport=sport)
    client = client_as(await make_student(db_session))
    assert (await book(client, a, at(9))).status_code == 201
    assert_error(await book(client, a, at(11)), 409, "QUOTA_EXCEEDED")
    assert (await book(client, b, at(11))).status_code == 201


async def test_max_courts_per_day(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, default_daily_quota=5, max_courts_per_day=1)
    sport = await make_sport(db_session)
    a = await court(db_session, sport=sport)
    b = await court(db_session, sport=sport)
    client = client_as(await make_student(db_session))
    assert (await book(client, a, at(9))).status_code == 201
    assert (await book(client, a, at(11))).status_code == 201
    assert_error(await book(client, b, at(13)), 409, "QUOTA_EXCEEDED")


async def test_last_spot_goes_to_the_first_booker(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session, capacity=1)
    first = await make_student(db_session)
    second = await make_student(db_session)
    assert (await book(client_as(first), venue, at(9))).status_code == 201
    assert_error(await book(client_as(second), venue, at(9)), 409, "SLOT_FULL")


async def set_status(session: AsyncSession, booking: Booking, status: BookingStatus) -> None:
    booking.status = status
    if status is BookingStatus.NO_SHOW:
        booking.no_show_at = at(9, 20)
    if status is BookingStatus.CANCELLED_BY_USER:
        booking.cancellation_reason = None
    await session.flush()


@pytest.mark.parametrize("freed", [BookingStatus.CANCELLED_BY_USER, BookingStatus.NO_SHOW])
async def test_freed_spot_number_is_reused(
    db_session: AsyncSession, client_as: ClientAs, freed: BookingStatus
) -> None:
    await make_settings(db_session, default_daily_quota=2)
    venue = await court(db_session, capacity=4)
    one = await make_booking(db_session, await make_student(db_session), venue, at(9))
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    await set_status(db_session, one, freed)
    resp = await book(client_as(await make_student(db_session)), venue, at(9))
    assert resp.status_code == 201, resp.text
    assert resp.json()["spot_no"] == 1
    assert resp.json()["booked_count"] == 2


async def test_capacity_cut_keeps_old_spots_and_reuses_low_numbers(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await court(db_session, capacity=2)
    holders = [await make_student(db_session) for _ in range(2)]
    three = await make_booking(db_session, holders[0], venue, at(9), spot_no=3)
    await make_booking(db_session, holders[1], venue, at(9), spot_no=4)
    client = client_as(await make_student(db_session))
    assert_error(await book(client, venue, at(9)), 409, "SLOT_FULL")
    await set_status(db_session, three, BookingStatus.CANCELLED_BY_USER)
    resp = await book(client, venue, at(9))
    assert resp.status_code == 201, resp.text
    assert resp.json()["spot_no"] == 1


# --- Database backstop ---------------------------------------------------------------------


async def test_unique_index_backstop_maps_to_409_never_500(
    db_session: AsyncSession, client_as: ClientAs, monkeypatch: pytest.MonkeyPatch
) -> None:
    await make_settings(db_session, default_daily_quota=5)
    venue = await court(db_session, capacity=4)
    holder = await make_student(db_session)
    await make_booking(db_session, holder, venue, at(9))  # spot 1
    await db_session.commit()

    async def no_user_booking(*_a: object, **_k: object) -> bool:
        return False

    async def nothing_counted(*_a: object, **_k: object) -> int:
        return 0

    async def no_spots_taken(*_a: object, **_k: object) -> set[int]:
        return set()

    monkeypatch.setattr(bookings_repo, "user_has_confirmed_overlapping", no_user_booking)
    monkeypatch.setattr(bookings_repo, "count_confirmed_overlapping", nothing_counted)
    monkeypatch.setattr(bookings_repo, "taken_spot_numbers", no_spots_taken)

    # Same spot, different student: uq_bookings_venue_start_spot.
    other = await make_student(db_session)
    await db_session.commit()
    assert_error(await book(client_as(other), venue, at(9)), 409, "SLOT_FULL")
    await db_session.rollback()
    await db_session.refresh(venue)
    await db_session.refresh(holder)

    # Same student, a free spot number: uq_bookings_venue_start_user.
    monkeypatch.setattr(bookings_repo, "lowest_free_spot", lambda *_a, **_k: 2)
    assert_error(await book(client_as(holder), venue, at(9)), 409, "ALREADY_BOOKED_THIS_SLOT")


# --- Attacks: malformed input never reaches the database as a 500 ---------------------------


@pytest.mark.parametrize("venue_id", [2**31, -(2**31) - 1, 10**30])
async def test_venue_id_outside_the_integer_column_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, venue_id: int
) -> None:
    """``venues.id`` is a 32-bit integer: a larger id is a 422, never a database error (500)."""
    student = await make_student(db_session)
    body = {"venue_id": venue_id, "start_time": at(9).isoformat(), "end_time": at(10).isoformat()}
    resp = await client_as(student).post(URL, json=body)
    assert_error(resp, 422, "VALIDATION_ERROR")


@pytest.mark.parametrize("venue_id", [0, -1, -(2**31), 2**31 - 1])
async def test_venue_id_in_range_that_names_no_court_is_404(
    db_session: AsyncSession, client_as: ClientAs, venue_id: int
) -> None:
    student = await make_student(db_session)
    body = {"venue_id": venue_id, "start_time": at(9).isoformat(), "end_time": at(10).isoformat()}
    resp = await client_as(student).post(URL, json=body)
    assert_error(resp, 404, "NOT_FOUND")


@pytest.mark.parametrize(
    ("start", "end"),
    [
        ("0001-01-01T00:00:00+14:00", "0001-01-01T01:00:00+14:00"),  # before year 1 in IST
        ("9999-12-31T23:00:00-12:00", "9999-12-31T23:30:00-12:00"),  # after year 9999 in IST
        ("2026-12-14T09:00:00+05:30", "9999-12-31T23:30:00-12:00"),  # only the end overflows
    ],
)
async def test_timestamps_that_overflow_in_ist_are_invalid_windows(
    db_session: AsyncSession, client_as: ClientAs, start: str, end: str
) -> None:
    """Valid ISO timestamps whose IST equivalent is outside year 1..9999: a 400, never a 500."""
    venue = await court(db_session)
    student = await make_student(db_session)
    body = {"venue_id": venue.id, "start_time": start, "end_time": end}
    assert_error(await client_as(student).post(URL, json=body), 400, "INVALID_WINDOW")


@pytest.mark.parametrize("days", [3_000_000, 999_999_999, 2**31 - 1])
async def test_a_huge_advance_window_setting_does_not_break_booking(
    db_session: AsyncSession, client_as: ClientAs, days: int
) -> None:
    """``advance_booking_days`` is only checked ``>= 0``; today + days may leave the date range."""
    await make_settings(db_session, advance_booking_days=days)
    venue = await court(db_session)
    client = client_as(await make_student(db_session))
    assert (await book(client, venue, at(9))).status_code == 201
    assert_error(await book(client, venue, at(9, day=13)), 400, "INVALID_WINDOW")  # yesterday
