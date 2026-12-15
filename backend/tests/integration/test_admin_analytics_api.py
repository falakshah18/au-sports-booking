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

URL = "/api/v1/admin/analytics"
NOW = "2026-12-11T15:50:00+05:30"
NO_SHOW = BookingStatus.NO_SHOW
CANCELLED = BookingStatus.CANCELLED_BY_USER


def at(h: int, m: int = 0, day: int = 2, month: int = 11) -> datetime:
    return datetime(2026, month, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


async def get(client_as: ClientAs, user: User, **params: str) -> Any:
    return await client_as(user).get(URL, params=params)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_every_staff_role_gets_200(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    await make_settings(db_session)
    staff = await make_staff(db_session, role=role)
    resp = await get(client_as, staff, from_date="2026-11-01", to_date="2026-11-30")
    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    assert set(resp.json()) == {
        "from_date", "to_date", "pending_approvals_count", "totals", "monthly", "by_court",
        "by_hour", "by_weekday", "peak_hours", "low_usage_hours", "utilization_pct",
        "active_users", "new_users",
    }  # fmt: skip


async def test_student_is_forbidden(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session)
    student = await make_student(db_session)
    resp = await get(client_as, student, from_date="2026-11-01", to_date="2026-11-30")
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "FORBIDDEN"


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
    await make_settings(db_session)
    staff = await make_staff(db_session, role=Role.VIEW_ONLY)
    resp = await get(client_as, staff, **params)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_366_day_range_is_allowed(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session)
    staff = await make_staff(db_session, role=Role.VIEW_ONLY)
    resp = await get(client_as, staff, from_date="2025-12-12", to_date="2026-12-12")
    assert resp.status_code == 200
    assert len(resp.json()["monthly"]) == 13


async def test_fixture_month_matches_hand_computed_numbers(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """November 2026 (30 days, 08:00-20:00 = 720 min a day).

    Court 1 (capacity 4): 2 Nov three one-hour spots 09-10 (180 min), plus one spot 10-11 that is a
    no-show and rebooked by someone else (60 min, counted once). Court 2 (whole court): a
    90-minute block on 3 Nov, a one-hour booking on 3 Nov 15-16, and a cancelled one (excluded).
    """
    await make_settings(db_session)
    badminton = await make_sport(db_session, name="Badminton")
    c1 = await make_venue(db_session, badminton, name="Court 1", capacity=4)
    c2 = await make_venue(db_session, badminton, name="Court 2", capacity=1)
    staff = await make_staff(db_session, role=Role.SUPER_ADMIN)
    s1, s2, s3, s4 = [await make_student(db_session, created_at=at(9, day=1)) for _ in range(4)]

    for s in (s1, s2, s3):
        await make_booking(db_session, s, c1, at(9), end=at(10))
    await make_booking(db_session, s1, c1, at(10), end=at(11), status=NO_SHOW)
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

    # bookings = CONFIRMED + NO_SHOW: 3 + 1 + 1 + 1 = 6; all ended; 1 cancellation.
    assert body["totals"] == {"bookings": 6, "played": 5, "cancellations": 1, "no_shows": 1}
    assert body["monthly"] == [
        {
            "month": "2026-11", "bookings": 6, "cancellations": 1, "no_shows": 1,
            "active_users": 4, "new_users": 5,
        }
    ]  # fmt: skip
    assert (body["active_users"], body["new_users"]) == (4, 5)
    assert body["pending_approvals_count"] == 1

    court1, court2 = body["by_court"]
    assert court1 == {
        "venue_id": c1.id, "venue_name": "Court 1", "sport_name": "Badminton", "capacity": 4,
        "bookings": 5, "booked_minutes": 240, "available_minutes": 4 * 720 * 30,
        "utilization_pct": round(240 / (4 * 720 * 30) * 100, 1),
    }  # fmt: skip
    assert court2["bookings"] == 1
    assert court2["booked_minutes"] == 60
    assert court2["available_minutes"] == 720 * 30 - 90
    total_available = 4 * 720 * 30 + 720 * 30 - 90
    assert body["utilization_pct"] == round(300 / total_available * 100, 1)

    hours = {h["hour"]: h["bookings"] for h in body["by_hour"]}
    assert hours[9] == 3 and hours[10] == 2 and hours[15] == 1 and hours[8] == 0
    assert sorted(hours) == list(range(8, 20))
    assert body["peak_hours"] == [9, 10, 15]
    assert {w["weekday"]: w["bookings"] for w in body["by_weekday"]} == {
        0: 5, 1: 1, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0,
    }  # 2 Nov 2026 is a Monday  # fmt: skip


async def test_court_blocked_all_day_on_a_one_day_range_is_zero(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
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
