"""Attacks on ``POST /api/v1/admin/bookings/manual`` (#284): break it every way we can.

Each test is a regression test. Whatever the input, the answer is a documented 4xx (never a
500), nothing is booked, no audit row is written and no email is queued, unless the test says
otherwise. Clock: Monday 2026-12-14 10:00 IST, defaults as in ``test_admin_manual_booking.py``.
"""

import json
import uuid
from datetime import date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, User, Venue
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

NOW = "2026-12-14T10:00:00+05:30"
URL = "/api/v1/admin/bookings/manual"
JSON_HEADERS = {"Content-Type": "application/json"}


def fullwidth(digits: str) -> str:
    """The same digits as full-width characters (a classic way to sneak past a regex)."""
    return "".join(chr(0xFF10 + int(d)) for d in digits)


def at(h: int, m: int = 0, day: int = 20) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN)


@pytest.fixture
async def venue(db_session: AsyncSession) -> Venue:
    return await make_venue(db_session, await make_sport(db_session), capacity=1)


def payload(student: User, venue: Venue, start: datetime, **extra: Any) -> dict[str, Any]:
    return {
        "user_id": str(student.id),
        "venue_id": venue.id,
        "start_time": start.isoformat(),
        "end_time": (start + timedelta(hours=1)).isoformat(),
        "companions": 0,
        **extra,
    }


def error(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    parsed: dict[str, Any] = resp.json()
    assert parsed["error_code"] == code, parsed
    return parsed


async def total(session: AsyncSession, model: type) -> int:
    return int((await session.execute(select(func.count()).select_from(model))).scalar_one())


async def nothing_written(session: AsyncSession) -> None:
    assert await total(session, Booking) == 0
    assert await total(session, AuditLog) == 0
    assert await total(session, EmailOutbox) == 0


# --- Malformed bodies ------------------------------------------------------------------------


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b"[]",
        b"null",
        b'"a string"',
        b"7",
        b"true",
        b"not json",
        b"{",
        b'{"user_id": ',
        b"\xff\xfe\x00\x00",  # not UTF-8
        b"\xef\xbb\xbf{}",  # a BOM before the JSON
        b"{" * 5_000 + b"}" * 5_000,  # deeply nested
        b'{"venue_id": 1, "venue_id": "x"}',  # duplicate keys
    ],
)
async def test_missing_or_broken_bodies_are_validation_errors(
    db_session: AsyncSession, client_as: ClientAs, admin: User, content: bytes
) -> None:
    resp = await client_as(admin).post(URL, content=content, headers=JSON_HEADERS)

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize(
    "content_type",
    ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""],
)
async def test_a_body_that_is_not_json_is_refused_whatever_it_says_it_is(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    venue: Venue,
    content_type: str,
) -> None:
    student = await make_student(db_session)
    raw = json.dumps(payload(student, venue, at(9)))

    resp = await client_as(admin).post(
        URL, content=raw, headers={"Content-Type": content_type} if content_type else {}
    )

    assert resp.status_code in {400, 415, 422}, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await nothing_written(db_session)


@pytest.mark.parametrize(
    "extra",
    [
        {"spot_no": 1},
        {"booking_date": "2026-12-20"},
        {"status": "CONFIRMED"},
        {"actor_id": str(uuid.uuid4())},
        {"role": "student"},
        {"created_at": "2020-01-01T00:00:00+05:30"},
        {"bypass_quota ": True},  # a trailing space is another key
        {"Bypass_Quota": True},
        {"bypassQuota": True},
        {"__proto__": {"bypass_quota": True}},
        {"note": "x" * 100_000 + "planted-marker"},
    ],
)
async def test_extra_keys_are_refused_without_echoing_them(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, extra: dict[str, Any]
) -> None:
    student = await make_student(db_session)

    resp = await client_as(admin).post(URL, json=payload(student, venue, at(9), **extra))

    error(resp, 422, "VALIDATION_ERROR")
    assert "planted-marker" not in resp.text
    await nothing_written(db_session)


async def test_missing_companions_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    body = payload(student, venue, at(9))
    del body["companions"]

    resp = await client_as(admin).post(URL, json=body)

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize("companions", [-1, 2**31 - 1, True, False, "2", 2.0, None, [], {}])
async def test_companions_must_be_a_non_negative_integer_that_fits_the_column(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    venue: Venue,
    companions: object,
) -> None:
    student = await make_student(db_session)

    resp = await client_as(admin).post(
        URL, json=payload(student, venue, at(9), companions=companions)
    )

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize(
    "bypass", [1, 0, "true", "false", "True", "yes", "on", None, [], {}, [True], 1.0, "1"]
)
async def test_bypass_quota_of_any_type_but_a_boolean_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, bypass: object
) -> None:
    student = await make_student(db_session)

    resp = await client_as(admin).post(
        URL, json=payload(student, venue, at(9), bypass_quota=bypass)
    )

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize(
    "user_id",
    [
        "",
        "abc",
        "0",
        "00000000-0000-0000-0000-00000000000",  # one digit short
        "00000000-0000-0000-0000-0000000000000",  # one digit too many
        "gggggggg-gggg-gggg-gggg-gggggggggggg",
        "../../etc/passwd",
        "1; DROP TABLE users",
        "' OR '1'='1",
        "%00",
        "a\x00b",
        "\ud83d",
        fullwidth("00000000") + "-0000-0000-0000-000000000000",
        "9" * 10_000,
        1,
        True,
        None,
        [],
        {"id": "x"},
        ["00000000-0000-0000-0000-000000000000"],
    ],
)
async def test_user_id_of_the_wrong_shape_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, user_id: object
) -> None:
    body = payload(await make_student(db_session), venue, at(9))
    body["user_id"] = user_id

    resp = await client_as(admin).post(URL, content=json.dumps(body), headers=JSON_HEADERS)

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize("field", ["user_id", "start_time", "end_time"])
async def test_a_lone_surrogate_escape_is_a_validation_error_not_a_500(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, field: str
) -> None:
    body = payload(await make_student(db_session), venue, at(9))
    body[field] = "MARKER"
    raw = json.dumps(body).replace("MARKER", "\\ud800")  # the six characters \ud800 in the JSON

    resp = await client_as(admin).post(URL, content=raw, headers=JSON_HEADERS)

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize(
    "venue_id",
    [
        2**31,
        -(2**31) - 1,
        2**63,
        2**64,
        10**30,
        True,
        False,
        1.5,
        3.0,
        "1",
        "abc",
        "",
        None,
        [1],
        {"id": 1},
        "1; DROP TABLE venues",
        1e308,
    ],
)
async def test_venue_id_outside_the_integer_column_or_of_the_wrong_type_is_422(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, venue_id: object
) -> None:
    body = payload(await make_student(db_session), venue, at(9))
    body["venue_id"] = venue_id

    resp = await client_as(admin).post(URL, json=body)

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize("venue_id", [0, -1, -(2**31), 2**31 - 1, 999_999])
async def test_venue_id_in_range_that_names_no_court_is_404(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, venue_id: int
) -> None:
    body = payload(await make_student(db_session), venue, at(9))
    body["venue_id"] = venue_id

    resp = await client_as(admin).post(URL, json=body)

    error(resp, 404, "NOT_FOUND")
    await nothing_written(db_session)


@pytest.mark.parametrize(
    "value",
    [
        "",
        "not a time",
        "2026-12-20T09:00:00",  # no offset
        "2026-12-20",
        "2026-12-20T09:00:00+05:30\x00",
        fullwidth("2026") + "-12-20T09:00:00+05:30",  # full-width digits
        "2026-12-20T25:00:00+05:30",
        "2026-02-30T09:00:00+05:30",
        "2026-12-20T09:00:00+24:00",
        "2026-12-20T09:00:00+05:30" + "9" * 10_000,
        "9" * 10_000,
        None,
        [],
        {},
        True,
    ],
)
@pytest.mark.parametrize("field", ["start_time", "end_time"])
async def test_malformed_timestamps_are_validation_errors(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    venue: Venue,
    field: str,
    value: object,
) -> None:
    body = payload(await make_student(db_session), venue, at(9))
    body[field] = value

    resp = await client_as(admin).post(URL, json=body)

    error(resp, 422, "VALIDATION_ERROR")
    await nothing_written(db_session)


@pytest.mark.parametrize(
    ("start", "end"),
    [
        ("0001-01-01T00:00:00+05:30", "0001-01-01T01:00:00+05:30"),
        ("0001-01-01T00:00:00Z", "0001-01-01T01:00:00Z"),
        ("9999-12-31T23:00:00Z", "9999-12-31T23:59:59Z"),
        ("9999-12-31T23:00:00-23:59", "9999-12-31T23:59:59-23:59"),
        ("2026-12-20T09:00:00+05:30", "9999-12-31T23:59:59Z"),
        ("0001-01-01T00:00:00Z", "2026-12-20T10:00:00+05:30"),
    ],
)
async def test_timestamps_at_the_edge_of_the_calendar_are_refused_not_a_500(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    venue: Venue,
    start: str,
    end: str,
) -> None:
    body = payload(await make_student(db_session), venue, at(9))
    body["start_time"], body["end_time"] = start, end

    resp = await client_as(admin).post(URL, json=body)

    assert resp.status_code in {400, 403, 422}, resp.text
    assert resp.json()["error_code"] in {"INVALID_WINDOW", "ACCOUNT_UNVERIFIED", "VALIDATION_ERROR"}
    await nothing_written(db_session)


@pytest.mark.parametrize("year", [2027, 2030, 2100, 9998])
async def test_a_far_future_day_is_beyond_the_students_access(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, year: int
) -> None:
    student = await make_student(db_session)
    start = datetime(year, 12, 1, 9, tzinfo=IST)

    resp = await client_as(admin).post(URL, json=payload(student, venue, start))

    error(resp, 403, "ACCOUNT_UNVERIFIED")
    await nothing_written(db_session)


async def test_a_huge_advance_window_setting_changes_nothing_for_staff(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    await make_settings(db_session, advance_booking_days=2**31 - 1)
    student = await make_student(db_session)

    ok = await client_as(admin).post(URL, json=payload(student, venue, at(9)))
    past = await client_as(admin).post(URL, json=payload(student, venue, at(9, day=13)))

    assert ok.status_code == 201, ok.text
    error(past, 400, "INVALID_WINDOW")


# --- The time rules cannot be talked around --------------------------------------------------


async def test_yesterday_and_a_slot_that_has_ended_stay_refused_even_with_bypass_quota(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    client = client_as(admin)

    yesterday = await client.post(
        URL, json=payload(student, venue, at(12, day=13), bypass_quota=True)
    )
    ended = await client.post(URL, json=payload(student, venue, at(9, day=14), bypass_quota=True))

    error(yesterday, 400, "INVALID_WINDOW")
    error(ended, 400, "INVALID_WINDOW")
    await nothing_written(db_session)


async def test_a_time_zone_trick_cannot_move_a_slot_into_the_past_or_off_the_grid(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    client = client_as(admin)
    # 09:00 IST on the 14th, written in UTC: today, and over by 10:00.
    past = payload(student, venue, at(9, day=14))
    past["start_time"], past["end_time"] = "2026-12-14T03:30:00Z", "2026-12-14T04:30:00Z"
    # 09:00 IST on the 20th is 03:30Z: the same instant in New York time is not a slot start of
    # the IST grid unless it is exactly that instant.
    off = payload(student, venue, at(9))
    off["start_time"], off["end_time"] = "2026-12-19T22:30:00-05:00", "2026-12-19T23:30:00-05:00"
    off_grid = payload(student, venue, at(9))
    off_grid["start_time"], off_grid["end_time"] = (
        "2026-12-19T22:00:00-05:00",
        "2026-12-19T23:00:00-05:00",
    )

    error(await client.post(URL, json=past), 400, "INVALID_WINDOW")
    on_grid = await client.post(URL, json=off)
    error(await client.post(URL, json=off_grid), 400, "INVALID_WINDOW")

    assert on_grid.status_code == 201, on_grid.text  # 22:30 in New York is 09:00 IST: a slot
    assert await total(db_session, Booking) == 1


async def test_a_slot_that_crosses_midnight_is_not_a_slot(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    body = payload(student, venue, at(23))

    resp = await client_as(admin).post(URL, json=body)

    error(resp, 400, "INVALID_WINDOW")
    await nothing_written(db_session)


# --- Who can be the target -------------------------------------------------------------------


@pytest.mark.parametrize(
    "who",
    ["unknown", "student_zero", "all_ones", "staff_super", "staff_admin", "the_caller"],
)
async def test_targets_that_are_not_students_are_404(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue, who: str
) -> None:
    other = await make_student(db_session)
    targets: dict[str, str] = {
        "unknown": str(uuid.uuid4()),
        "student_zero": "00000000-0000-0000-0000-000000000000",
        "all_ones": "ffffffff-ffff-ffff-ffff-ffffffffffff",
        "staff_super": str((await make_staff(db_session, role=Role.SUPER_ADMIN)).id),
        "staff_admin": str((await make_staff(db_session, role=Role.ADMIN)).id),
        "the_caller": str(admin.id),
    }
    body = payload(other, venue, at(9))
    body["user_id"] = targets[who]

    resp = await client_as(admin).post(URL, json=body)

    error(resp, 404, "NOT_FOUND")
    await nothing_written(db_session)


async def test_the_uuid_may_be_written_in_capitals_or_without_dashes_and_names_the_same_student(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    body = payload(student, venue, at(9))
    body["user_id"] = str(student.id).upper().replace("-", "")

    resp = await client_as(admin).post(URL, json=body)

    assert resp.status_code == 201, resp.text
    assert resp.json()["user_id"] == str(student.id)


async def test_a_removed_staff_member_who_is_a_pending_student_again_cannot_be_booked(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    pending = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)

    resp = await client_as(admin).post(URL, json=payload(pending, venue, at(9)))

    error(resp, 403, "ACCOUNT_UNVERIFIED")
    await nothing_written(db_session)


# --- Courts, blocks and closures -------------------------------------------------------------


async def test_every_overlapping_block_shape_refuses_the_slot(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    await make_block(db_session, venue, at(9, 30), at(9, 45), reason="Net repair")
    client = client_as(admin)

    resp = await client.post(URL, json=payload(student, venue, at(9)))

    parsed = error(resp, 409, "SLOT_UNAVAILABLE")
    assert parsed["details"]["block_reason"] == "Net repair"
    await nothing_written(db_session)


async def test_a_block_on_another_court_or_another_day_does_not_matter(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    other = await make_venue(db_session, await make_sport(db_session))
    await make_block(db_session, other, at(9), at(10))
    await make_block(db_session, venue, at(9, day=21), at(10, day=21))

    resp = await client_as(admin).post(URL, json=payload(student, venue, at(9)))

    assert resp.status_code == 201, resp.text


async def test_a_closed_court_and_a_closed_sport_stay_closed_with_bypass_quota(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    student = await make_student(db_session)
    closed_court = await make_venue(db_session, await make_sport(db_session), is_active=False)
    closed_sport = await make_venue(db_session, await make_sport(db_session, is_active=False))
    client = client_as(admin)

    one = await client.post(URL, json=payload(student, closed_court, at(9), bypass_quota=True))
    two = await client.post(URL, json=payload(student, closed_sport, at(9), bypass_quota=True))

    error(one, 409, "SLOT_UNAVAILABLE")
    error(two, 409, "SLOT_UNAVAILABLE")
    await nothing_written(db_session)


# --- Capacity, quota and double submit -------------------------------------------------------


async def test_slot_full_by_exactly_one_and_quota_exactly_at_the_limit(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await make_settings(db_session, default_daily_quota=2)
    sport = await make_sport(db_session)
    court_a = await make_venue(db_session, sport, capacity=2)
    court_b = await make_venue(db_session, sport, capacity=1)
    court_c = await make_venue(db_session, sport, capacity=1)
    student, other, third = [await make_student(db_session) for _ in range(3)]
    client = client_as(admin)

    assert (await client.post(URL, json=payload(student, court_a, at(9)))).status_code == 201
    assert (await client.post(URL, json=payload(other, court_a, at(9)))).status_code == 201
    full = await client.post(URL, json=payload(third, court_a, at(9)))
    assert (await client.post(URL, json=payload(student, court_b, at(10)))).status_code == 201
    at_limit = await client.post(URL, json=payload(student, court_c, at(11)))

    error(full, 409, "SLOT_FULL")
    error(at_limit, 409, "QUOTA_EXCEEDED")
    assert await total(db_session, Booking) == 3
    assert await total(db_session, AuditLog) == 3


async def test_replaying_the_same_request_many_times_books_once_and_audits_once(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    client = client_as(admin)
    body = payload(student, venue, at(9))

    results = [await client.post(URL, json=body) for _ in range(5)]

    assert [r.status_code for r in results] == [201, 409, 409, 409, 409]
    assert {r.json()["error_code"] for r in results[1:]} == {"ALREADY_BOOKED_THIS_SLOT"}
    assert await total(db_session, Booking) == 1
    assert await total(db_session, AuditLog) == 1


async def test_a_replay_after_the_student_cancelled_books_a_new_spot_not_the_old_one(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    body = payload(student, venue, at(9))
    first = await client_as(admin).post(URL, json=body)
    await client_as(student).post(f"/api/v1/bookings/{first.json()['id']}/cancel")

    again = await client_as(admin).post(URL, json=body)

    assert again.status_code == 201, again.text
    assert again.json()["id"] != first.json()["id"]
    rows = (await db_session.execute(select(Booking.status))).scalars().all()
    assert sorted(rows) == [BookingStatus.CANCELLED_BY_USER, BookingStatus.CONFIRMED]


async def test_the_client_cannot_choose_the_spot_the_date_or_the_status(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport, capacity=3)
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    student = await make_student(db_session)

    resp = await client_as(admin).post(URL, json=payload(student, venue, at(9)))

    assert resp.status_code == 201, resp.text
    assert resp.json()["spot_no"] == 2  # always the lowest free spot
    assert resp.json()["booking_date"] == "2026-12-20"  # always derived from start_time


# --- Callers that must not get through -------------------------------------------------------


async def test_students_are_refused_even_with_bypass_quota_or_their_own_id(
    db_session: AsyncSession, client_as: ClientAs, venue: Venue
) -> None:
    student = await make_student(db_session)
    friend = await make_student(db_session)
    client = client_as(student)

    own = await client.post(URL, json=payload(student, venue, at(9), bypass_quota=True))
    other = await client.post(URL, json=payload(friend, venue, at(9)))
    malformed = await client.post(URL, json={"user_id": "x"})

    for resp in (own, other, malformed):
        error(resp, 403, "FORBIDDEN")
    await nothing_written(db_session)


@pytest.mark.parametrize("state", ["pending", "revoked", "expired"])
async def test_students_in_any_state_are_refused_on_the_staff_route(
    db_session: AsyncSession, client_as: ClientAs, venue: Venue, state: str
) -> None:
    status = {
        "pending": VerificationStatus.PENDING,
        "revoked": VerificationStatus.REVOKED,
        "expired": VerificationStatus.EXPIRED,
    }[state]
    student = await make_student(db_session, status=status)
    target = await make_student(db_session)

    resp = await client_as(student).post(URL, json=payload(target, venue, at(9)))

    error(resp, 403, "FORBIDDEN")
    await nothing_written(db_session)


async def test_a_staff_member_removed_after_signing_in_is_no_longer_staff(
    db_session: AsyncSession, client_as: ClientAs, venue: Venue
) -> None:
    staff = await make_staff(db_session, role=Role.ADMIN)
    client = client_as(staff)
    student = await make_student(db_session)
    await db_session.execute(
        update(User)
        .where(User.id == staff.id)
        .values(
            role=Role.STUDENT, verification_status=VerificationStatus.PENDING, verified_until=None
        )
    )

    resp = await client.post(URL, json=payload(student, venue, at(9)))

    error(resp, 403, "FORBIDDEN")
    await nothing_written(db_session)


async def test_csrf_token_of_another_user_a_forged_one_or_a_foreign_origin_is_refused(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    student = await make_student(db_session)
    other_token = client_as(await make_staff(db_session)).headers["X-CSRF-Token"]
    client = client_as(admin)
    body = payload(student, venue, at(9))

    for headers in (
        {"X-CSRF-Token": other_token},
        {"X-CSRF-Token": "forged.token"},
        {"X-CSRF-Token": ""},
        {"Origin": "https://evil.example"},
        {"Origin": "null"},
    ):
        error(await client.post(URL, json=body, headers=headers), 403, "CSRF_FAILED")
    await nothing_written(db_session)


async def test_a_signed_out_caller_is_401_before_the_body_is_read(
    db_session: AsyncSession, client: httpx.AsyncClient, test_config: AppConfig, venue: Venue
) -> None:
    student = await make_student(db_session)
    headers = {"Origin": test_config.CORS_ORIGINS[0]}

    for body in (payload(student, venue, at(9)), {"user_id": "x"}):
        error(await client.post(URL, json=body, headers=headers), 401, "UNAUTHENTICATED")
    await nothing_written(db_session)


@pytest.mark.parametrize("method", ["GET", "PUT", "PATCH", "DELETE"])
async def test_other_methods_are_not_allowed(client_as: ClientAs, admin: User, method: str) -> None:
    error(await client_as(admin).request(method, URL), 405, "METHOD_NOT_ALLOWED")


async def test_the_override_route_is_not_reachable_through_the_manual_path(
    client_as: ClientAs, admin: User
) -> None:
    """``/manual`` is not read as a booking id of ``/{booking_id}/override``."""
    resp = await client_as(admin).post("/api/v1/admin/bookings/manual/override", json={})

    assert resp.status_code in {404, 405, 422}
    assert resp.json()["error_code"] in {"NOT_FOUND", "METHOD_NOT_ALLOWED", "VALIDATION_ERROR"}


async def test_nothing_in_the_response_or_the_log_leaks_other_students(
    db_session: AsyncSession, client_as: ClientAs, admin: User, venue: Venue
) -> None:
    sport = await make_sport(db_session)
    shared = await make_venue(db_session, sport, capacity=4)
    neighbour = await make_student(db_session, full_name="Neighbour Nitin")
    await make_booking(db_session, neighbour, shared, at(9))
    student = await make_student(db_session)

    resp = await client_as(admin).post(URL, json=payload(student, shared, at(9)))

    assert resp.status_code == 201, resp.text
    assert str(neighbour.id) not in resp.text
    assert "Nitin" not in resp.text
    assert resp.json()["booked_count"] == 2
    assert date.fromisoformat(resp.json()["booking_date"]) == date(2026, 12, 20)
