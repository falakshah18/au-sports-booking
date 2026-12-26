"""``GET /api/v1/admin/analytics`` (#73) against PostgreSQL with a frozen clock.

Clock: Friday 2026-12-11 15:50 IST. Settings: defaults (08:00-20:00). The database starts empty,
so every number is worked out by hand from the rows each test inserts.
"""

from datetime import date, datetime, time
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.enums import AuditAction, AuditTarget, BookingStatus, Role, VerificationStatus
from app.models.user import User
from app.services.audit import record_audit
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

# Built on an 08:00-20:00 day, the default closing time before migration 0024 (16 Dec 2026
# decision: 21:00). Pinned so the hand-computed slots and numbers below stay as written.
CLOSING_TIME = time(20, 0)


URL = "/api/v1/admin/analytics"
NOW = "2026-12-11T15:50:00+05:30"
CANCELLED = BookingStatus.CANCELLED_BY_USER


def at(h: int, m: int = 0, day: int = 2, month: int = 11) -> datetime:
    return datetime(2026, month, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


async def get(client_as: ClientAs, user: User, **params: str) -> Any:
    return await client_as(user).get(URL, params=params)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_every_staff_role_gets_200(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    staff = await make_staff(db_session, role=role)
    resp = await get(client_as, staff, from_date="2026-11-01", to_date="2026-11-30")
    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    assert set(resp.json()) == {
        "from_date", "to_date", "pending_approvals_count", "totals", "monthly", "by_sport",
        "by_court", "by_hour", "by_weekday", "peak_hours", "low_usage_hours",
        "utilization_pct", "active_users", "new_users",
    }  # fmt: skip


async def test_student_is_forbidden(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    student = await make_student(db_session)
    resp = await get(client_as, student, from_date="2026-11-01", to_date="2026-11-30")
    assert resp.status_code == 403
    assert resp.json()["error_code"] == "FORBIDDEN"


@pytest.mark.parametrize(
    "params",
    [
        {"from_date": "2026-11-30", "to_date": "2026-11-01"},
        {"from_date": "2025-11-01", "to_date": "2026-11-03"},  # 368 days
        {"from_date": "2026-11-01"},
        {"to_date": "2026-11-01"},
        {"from_date": "2026-11-01", "to_date": "2026-11-01T00:00"},
        {"from_date": "nope", "to_date": "2026-11-01"},
    ],
)
async def test_bad_range_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, params: dict[str, str]
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    staff = await make_staff(db_session, role=Role.ADMIN)
    resp = await get(client_as, staff, **params)
    assert resp.status_code == 422
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


async def test_366_day_range_is_allowed(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    staff = await make_staff(db_session, role=Role.ADMIN)
    resp = await get(client_as, staff, from_date="2025-12-12", to_date="2026-12-12")
    assert resp.status_code == 200
    assert len(resp.json()["monthly"]) == 13


async def test_fixture_month_matches_hand_computed_numbers(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """November 2026 (30 days, 08:00-20:00 = 720 min a day).

    Court 1 (capacity 4): 2 Nov three one-hour spots 09-10 (180 min), plus one spot 10-11 that
    one student cancelled and another took (60 min, counted once). Court 2 (whole court): a
    90-minute block on 3 Nov, a one-hour booking on 3 Nov 15-16, and a cancelled one (excluded).
    """
    await make_settings(db_session, closing_time=CLOSING_TIME)
    badminton = await make_sport(db_session, name="Badminton")
    c1 = await make_venue(db_session, badminton, name="Court 1", capacity=4)
    c2 = await make_venue(db_session, badminton, name="Court 2", capacity=1)
    staff = await make_staff(db_session, role=Role.SUPER_ADMIN)
    s1, s2, s3, s4 = [await make_student(db_session, created_at=at(9, day=1)) for _ in range(4)]

    for s in (s1, s2, s3):
        await make_booking(db_session, s, c1, at(9), end=at(10))
    await make_booking(db_session, s1, c1, at(10), end=at(11), status=CANCELLED)
    await make_booking(db_session, s4, c1, at(10), end=at(11))  # rebooked spot
    await make_block(
        db_session,
        c2,
        at(11),
        at(
            12,
            30,
        ),
        created_by=staff,
        block_date=date(2026, 11, 2),
    )
    await make_booking(db_session, s2, c2, at(15, day=3), end=at(16, day=3))
    await make_booking(db_session, s3, c2, at(16, day=3), end=at(17, day=3), status=CANCELLED)
    await make_student(db_session, status=VerificationStatus.PENDING, created_at=at(9, day=1))

    resp = await get(client_as, staff, from_date="2026-11-01", to_date="2026-11-30")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    # bookings = CONFIRMED: 3 + 1 + 1 = 5; all ended; 2 cancellations.
    assert body["totals"] == {
        "bookings": 5,
        "played": 5,
        "cancellations": 2,
        "staff_bookings": 0,
        "total_players": 0,
        "reported_bookings": 0,
        "avg_party_size": None,
    }
    assert body["monthly"] == [
        {
            "month": "2026-11", "bookings": 5, "cancellations": 2,
            "active_users": 4, "new_users": 5, "total_players": 0,
        }
    ]  # fmt: skip
    assert (body["active_users"], body["new_users"]) == (4, 5)
    assert body["pending_approvals_count"] == 1

    court1, court2 = body["by_court"]
    assert court1 == {
        "venue_id": c1.id, "venue_name": "Court 1", "sport_name": "Badminton", "capacity": 4,
        "bookings": 4, "total_players": 0, "avg_party_size": None,
        "booked_minutes": 240, "available_minutes": 4 * 720 * 30,
        "utilization_pct": round(240 / (4 * 720 * 30) * 100, 1),
    }  # fmt: skip
    assert len(body["by_sport"]) == 1
    assert body["by_sport"][0]["sport_name"] == "Badminton"
    assert body["by_sport"][0]["bookings"] == 5
    assert court2["bookings"] == 1
    assert court2["booked_minutes"] == 60
    assert court2["available_minutes"] == 720 * 30 - 90
    total_available = 4 * 720 * 30 + 720 * 30 - 90
    assert body["utilization_pct"] == round(300 / total_available * 100, 1)

    hours = {h["hour"]: h["bookings"] for h in body["by_hour"]}
    assert hours[9] == 3 and hours[10] == 1 and hours[15] == 1 and hours[8] == 0
    assert sorted(hours) == list(range(8, 20))
    assert body["peak_hours"] == [9, 10, 15]
    assert {w["weekday"]: w["bookings"] for w in body["by_weekday"]} == {
        0: 4, 1: 1, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0,
    }  # 2 Nov 2026 is a Monday  # fmt: skip


async def test_court_blocked_all_day_on_a_one_day_range_is_zero(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    court = await make_venue(db_session, await make_sport(db_session), capacity=1)
    staff = await make_staff(db_session, role=Role.SUPER_ADMIN)
    await make_block(db_session, court, at(7), at(21), created_by=staff)
    resp = await get(client_as, staff, from_date="2026-11-02", to_date="2026-11-02")
    body = resp.json()
    assert resp.status_code == 200
    assert body["by_court"][0]["available_minutes"] == 0
    assert body["by_court"][0]["utilization_pct"] == 0.0
    assert body["utilization_pct"] == 0.0


async def test_hours_change_mid_month_and_kept_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Hours 08:00-20:00 until 3 Nov 00:00, then 10:00-18:00. Range 2-4 Nov, one whole court:
    day 2 = 720, days 3 and 4 = 480 each; a booking kept from the old hours (19:00-20:00 on 4 Nov)
    adds its 60 minutes to that day's set."""
    await make_settings(db_session, opening_time=time(10), closing_time=time(18))
    court = await make_venue(db_session, await make_sport(db_session), capacity=1)
    staff = await make_staff(db_session, role=Role.SUPER_ADMIN)
    student = await make_student(db_session)
    await record_audit(
        db_session,
        actor=staff,
        action=AuditAction.SETTINGS_UPDATED,
        target_type=AuditTarget.SYSTEM_SETTINGS,
        target_id=1,
        before={"opening_time": "08:00", "closing_time": "20:00"},
        after={"opening_time": "10:00", "closing_time": "18:00"},
        extra={"effective_at": at(0, day=3)},
    )
    await make_booking(db_session, student, court, at(19, day=4), end=at(20, day=4))
    resp = await get(client_as, staff, from_date="2026-11-02", to_date="2026-11-04")
    court_row = resp.json()["by_court"][0]
    assert court_row["available_minutes"] == 720 + 480 + 480 + 60
    assert court_row["booked_minutes"] == 60


# --- Attacks (audit of #266) ------------------------------------------------------------------


@pytest.mark.parametrize(
    "params",
    [
        {"from_date": "2025-11-01", "to_date": "2026-11-02"},  # 367 days
        {"from_date": "2026-02-30", "to_date": "2026-03-01"},
        {"from_date": "2026-1-1", "to_date": "2026-01-31"},
        {"from_date": " 2026-11-01", "to_date": "2026-11-30"},
        {"from_date": "2026-11-01' OR '1'='1", "to_date": "2026-11-30"},
        {"from_date": "2026-11-01", "to_date": "2026-11-30; DROP TABLE bookings;--"},
        {"from_date": "2026-11-01\x00", "to_date": "2026-11-30"},
        {"from_date": "", "to_date": "2026-11-30"},
        {"from_date": "0001-01-01", "to_date": "9999-12-31"},
        {"from_date": "20261101", "to_date": "20261130"},
        # #272 casts the dates to SQL dates itself: PostgreSQL's special values never reach it.
        {"from_date": "infinity", "to_date": "infinity"},
        {"from_date": "-infinity", "to_date": "2026-11-30"},
        {"from_date": "0000-12-31", "to_date": "0001-01-01"},
        {"from_date": "9999-12-31", "to_date": "10000-01-01"},
    ],
)
async def test_malformed_or_oversized_ranges_are_422(
    db_session: AsyncSession, client_as: ClientAs, params: dict[str, str]
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    staff = await make_staff(db_session, role=Role.ADMIN)
    resp = await get(client_as, staff, **params)
    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


@pytest.mark.parametrize(
    ("first", "last"), [("0001-01-01", "0001-01-31"), ("9999-12-01", "9999-12-31")]
)
async def test_calendar_edges_answer_200_with_zeros(
    db_session: AsyncSession, client_as: ClientAs, first: str, last: str
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    await make_venue(db_session, await make_sport(db_session), capacity=1)
    staff = await make_staff(db_session, role=Role.ADMIN)
    resp = await get(client_as, staff, from_date=first, to_date=last)
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["totals"]["bookings"] == 0
    assert body["utilization_pct"] == 0.0
    assert body["peak_hours"] == [] and body["low_usage_hours"] == []


async def test_signed_out_is_401(client: Any) -> None:
    resp = await client.get(URL, params={"from_date": "2026-11-01", "to_date": "2026-11-30"})
    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"


async def test_wrong_method_is_405(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    staff = await make_staff(db_session, role=Role.SUPER_ADMIN)
    resp = await client_as(staff).post(URL, json={})
    assert resp.status_code in (403, 405)


async def test_empty_range_has_every_month_and_weekday_as_zero(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    staff = await make_staff(db_session, role=Role.ADMIN)
    resp = await get(client_as, staff, from_date="2026-01-15", to_date="2026-12-11")
    body = resp.json()
    assert resp.status_code == 200
    assert [m["month"] for m in body["monthly"]] == [f"2026-{m:02d}" for m in range(1, 13)]
    assert all(m["bookings"] == 0 for m in body["monthly"])
    assert [w["weekday"] for w in body["by_weekday"]] == list(range(7))
    assert body["by_court"] == []
    assert [h["hour"] for h in body["by_hour"]] == list(range(8, 20))
    assert body["totals"] == {
        "bookings": 0,
        "played": 0,
        "cancellations": 0,
        "staff_bookings": 0,
        "total_players": 0,
        "reported_bookings": 0,
        "avg_party_size": None,
    }


async def test_ist_midnight_and_month_boundaries(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A booking at 00:30 IST on 1 Dec (19:00 UTC on 30 Nov) is December, hour 0, a Tuesday; a
    student created at 23:59 IST on 30 Nov is November's, one at 00:01 IST on 1 Dec December's."""
    await make_settings(db_session, closing_time=CLOSING_TIME)
    court = await make_venue(db_session, await make_sport(db_session), capacity=1)
    staff = await make_staff(db_session, role=Role.ADMIN)
    nov = await make_student(db_session, created_at=at(23, 59, day=30))
    dec = await make_student(db_session, created_at=at(0, 1, day=1, month=12))
    await make_booking(db_session, nov, court, at(0, 30, day=1, month=12))
    await make_booking(db_session, dec, court, at(19, day=30))

    resp = await get(client_as, staff, from_date="2026-11-30", to_date="2026-12-01")
    body = resp.json()
    assert resp.status_code == 200, resp.text
    assert body["monthly"] == [
        {"month": "2026-11", "bookings": 1, "cancellations": 0,
         "active_users": 1, "new_users": 1, "total_players": 0},
        {"month": "2026-12", "bookings": 1, "cancellations": 0,
         "active_users": 1, "new_users": 1, "total_players": 0},
    ]  # fmt: skip
    hours = {h["hour"]: h["bookings"] for h in body["by_hour"]}
    assert hours[0] == 1 and hours[19] == 1
    assert [h["hour"] for h in body["by_hour"]] == [0, *range(8, 20)]
    assert {w["weekday"]: w["bookings"] for w in body["by_weekday"]}[0] == 1  # 30 Nov, Monday
    assert {w["weekday"]: w["bookings"] for w in body["by_weekday"]}[1] == 1  # 1 Dec, Tuesday
    # Only the range's own students: 30 Nov and 1 Dec.
    assert body["new_users"] == 2

    # The day before or after alone sees neither student's month-mate.
    only_dec = (await get(client_as, staff, from_date="2026-12-01", to_date="2026-12-01")).json()
    assert only_dec["totals"]["bookings"] == 1 and only_dec["new_users"] == 1


async def test_no_student_detail_leaks(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    court = await make_venue(db_session, await make_sport(db_session), capacity=1)
    staff = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, full_name="Zed Secretname", email="zed@ahduni.edu.in")
    await make_booking(db_session, student, court, at(9))
    resp = await get(client_as, staff, from_date="2026-11-01", to_date="2026-11-30")
    assert "Secretname" not in resp.text and "zed@" not in resp.text
    assert str(student.id) not in resp.text


async def test_many_rows_are_counted_exactly(db_session: AsyncSession, client_as: ClientAs) -> None:
    """A full month of a capacity-4 court, every opening hour booked on every spot (30 x 12 x 4
    = 1,440 bookings): 100.0 %, never more."""
    await make_settings(db_session, closing_time=CLOSING_TIME)
    court = await make_venue(db_session, await make_sport(db_session), capacity=4)
    staff = await make_staff(db_session, role=Role.ADMIN)
    players = [await make_student(db_session) for _ in range(4)]
    for day in range(1, 31):
        for hour in range(8, 20):
            for spot, player in enumerate(players, start=1):
                await make_booking(db_session, player, court, at(hour, day=day), spot_no=spot)
    resp = await get(client_as, staff, from_date="2026-11-01", to_date="2026-11-30")
    body = resp.json()
    assert body["totals"]["bookings"] == 1440
    assert body["by_court"][0]["booked_minutes"] == 1440 * 60
    assert body["utilization_pct"] == 100.0
    assert body["active_users"] == 4


async def test_player_counts_and_csv_xlsx_exports(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, closing_time=CLOSING_TIME)
    sport = await make_sport(db_session, name="Badminton")
    court = await make_venue(db_session, sport, name="Court 1", capacity=1)
    staff = await make_staff(db_session, role=Role.ADMIN)
    s1, s2 = await make_student(db_session), await make_student(db_session)
    await make_booking(db_session, s1, court, at(9), end=at(10), player_count=4)
    await make_booking(db_session, s2, court, at(10), end=at(11), player_count=2)

    json_resp = await get(client_as, staff, from_date="2026-11-01", to_date="2026-11-30")
    assert json_resp.status_code == 200
    body = json_resp.json()
    assert body["totals"]["total_players"] == 6
    assert body["totals"]["reported_bookings"] == 2
    assert body["totals"]["avg_party_size"] == 3.0
    assert body["by_sport"][0]["total_players"] == 6
    assert body["by_sport"][0]["avg_party_size"] == 3.0

    csv_resp = await get(
        client_as, staff, from_date="2026-11-01", to_date="2026-11-30", format="csv"
    )
    assert csv_resp.status_code == 200
    assert csv_resp.headers["content-type"].startswith("text/csv")
    assert csv_resp.headers["content-disposition"] == (
        'attachment; filename="ahmedabad-university-sports-usage-stats_2026-11-01_2026-11-30.csv"'
    )
    assert "Total people" in csv_resp.text and "Badminton" in csv_resp.text

    xlsx_resp = await get(
        client_as, staff, from_date="2026-11-01", to_date="2026-11-30", format="xlsx"
    )
    assert xlsx_resp.status_code == 200
    assert "spreadsheetml.sheet" in xlsx_resp.headers["content-type"]
    assert xlsx_resp.headers["content-disposition"] == (
        'attachment; filename="ahmedabad-university-sports-usage-stats_2026-11-01_2026-11-30.xlsx"'
    )
