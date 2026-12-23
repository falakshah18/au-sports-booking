"""``GET /me/bookings`` and ``GET /me/quota/today`` (#53) against PostgreSQL, frozen clock.

Clock: Monday 2026-12-14 10:30 IST; default settings (advance 7 days, self-cancel cutoff 30 min).
"""

from datetime import datetime
from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.enums import BookingStatus, QuotaScope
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

NOW = "2026-12-14T10:30:00+05:30"
BOOKINGS = "/api/v1/me/bookings"
QUOTA = "/api/v1/me/quota/today"

# BookingOut's keys plus the caller's own actions; no other student's data can appear.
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
QUOTA_KEYS = {"date", "quota_scope", "sports", "venues", "max_courts_per_day", "courts_used"}


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


async def _get(client_as: ClientAs, user: Any, url: str, **params: Any) -> Any:
    return await client_as(user).get(url, params=params)


# --- GET /me/bookings ------------------------------------------------------------------------


async def test_upcoming_past_split_at_end_time_and_ordering(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    court = await make_venue(db_session, await make_sport(db_session), capacity=4)
    me = await make_student(db_session)
    later = await make_booking(db_session, me, court, at(17), created_at=at(9))
    running = await make_booking(db_session, me, court, at(10), created_at=at(9))  # ends 11:00
    ended = await make_booking(db_session, me, court, at(8), created_at=at(7))  # ended 9:00
    older = await make_booking(db_session, me, court, at(8, day=13), created_at=at(7, day=12))
    nine = await make_booking(db_session, me, court, at(9))  # ended 10:00
    cancelled = await make_booking(
        db_session, me, court, at(12), status=BookingStatus.CANCELLED_BY_USER
    )
    blocked = await make_booking(
        db_session,
        me,
        court,
        at(12, day=15),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="Team training",
    )

    resp = await _get(client_as, me, BOOKINGS)

    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert set(body) == {"upcoming", "past", "server_time"}
    assert body["server_time"] == NOW  # the server's IST clock, so the UI never trusts the device
    assert [b["id"] for b in body["upcoming"]] == [str(running.id), str(later.id)]
    # Newest first by start time; the future-dated office cancellation is past with its reason.
    assert [b["id"] for b in body["past"]] == [
        str(blocked.id),
        str(cancelled.id),
        str(nine.id),
        str(ended.id),
        str(older.id),
    ]
    assert body["past"][0]["status"] == "CANCELLED_BY_ADMIN"
    assert body["past"][0]["cancellation_reason"] == "Team training"
    assert all(set(b) == BOOKING_KEYS for b in body["upcoming"] + body["past"])
    first = body["upcoming"][0]
    assert first["venue_name"] == court.name
    assert first["start_time"] == "2026-12-14T10:00:00+05:30"
    assert first["capacity"] == 4


async def test_booked_count_follows_other_students_and_counts_only(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    court = await make_venue(db_session, await make_sport(db_session), capacity=4)
    me = await make_student(db_session)
    other = await make_student(db_session, full_name="Zed Secret", email="zed.secret@ashoka.edu.in")
    third = await make_student(db_session)
    await make_booking(db_session, me, court, at(17))
    theirs = await make_booking(db_session, other, court, at(17))
    await make_booking(db_session, third, court, at(17), status=BookingStatus.CANCELLED_BY_USER)

    resp = await _get(client_as, me, BOOKINGS)
    assert resp.json()["upcoming"][0]["booked_count"] == 2
    assert "Zed" not in resp.text and "zed.secret" not in resp.text
    assert str(other.id) not in resp.text

    theirs.status = BookingStatus.CANCELLED_BY_USER
    await db_session.flush()
    resp = await _get(client_as, me, BOOKINGS)
    assert resp.json()["upcoming"][0]["booked_count"] == 1
    await make_booking(db_session, other, court, at(17))
    resp = await _get(client_as, me, BOOKINGS)
    assert resp.json()["upcoming"][0]["booked_count"] == 2


async def test_students_never_see_each_others_bookings(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    court = await make_venue(db_session, await make_sport(db_session), capacity=4)
    a, b = await make_student(db_session), await make_student(db_session)
    mine = await make_booking(db_session, a, court, at(17))
    theirs = await make_booking(db_session, b, court, at(18))
    past_theirs = await make_booking(db_session, b, court, at(8))

    body_a = (await _get(client_as, a, BOOKINGS)).json()
    body_b = (await _get(client_as, b, BOOKINGS)).json()

    assert [x["id"] for x in body_a["upcoming"]] == [str(mine.id)]
    assert body_a["past"] == []
    assert [x["id"] for x in body_b["upcoming"]] == [str(theirs.id)]
    assert [x["id"] for x in body_b["past"]] == [str(past_theirs.id)]
    assert all(x["user_id"] == str(b.id) for x in body_b["upcoming"] + body_b["past"])


async def test_cancel_fields(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, self_cancel_cutoff_mins=30)
    sport = await make_sport(db_session)
    court, other_court = await make_venue(db_session, sport), await make_venue(db_session, sport)
    me = await make_student(db_session)
    free = await make_booking(db_session, me, court, at(13), created_at=at(9))
    tight = await make_booking(db_session, me, court, at(11), created_at=at(9))  # 30 min left
    fresh = await make_booking(db_session, me, other_court, at(11), created_at=at(10, 29))
    tooclose = await make_booking(
        db_session, me, court, at(10, 45), end=at(11, 45), created_at=at(9)
    )

    by_id = {b["id"]: b for b in (await _get(client_as, me, BOOKINGS)).json()["upcoming"]}

    assert by_id[str(free.id)]["cancel_until"] == "2026-12-14T12:30:00+05:30"
    # #52's rule everywhere: undo_until = min(created_at + 3 min, end_time), even once over.
    assert by_id[str(free.id)]["undo_until"] == "2026-12-14T09:03:00+05:30"
    assert by_id[str(free.id)]["can_cancel"] is True
    # Booked 1 minute ago: the 3-minute undo window is still open.
    assert by_id[str(fresh.id)]["undo_until"] == "2026-12-14T10:32:00+05:30"
    assert by_id[str(fresh.id)]["can_cancel"] is True
    assert by_id[str(tight.id)]["can_cancel"] is True
    assert by_id[str(tooclose.id)]["can_cancel"] is False


async def test_self_cancellation_disabled_and_past_items_cannot_cancel(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, enable_self_cancellation=False)
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    await make_booking(db_session, me, court, at(17), created_at=at(10, 29))
    await make_booking(db_session, me, court, at(8))

    body = (await _get(client_as, me, BOOKINGS)).json()

    for b in body["upcoming"] + body["past"]:
        assert (b["cancel_until"], b["undo_until"], b["can_cancel"]) == (None, None, False)

    await make_settings(db_session)  # on again: a past booking keeps its window but can't cancel
    past = (await _get(client_as, me, BOOKINGS)).json()["past"][0]
    assert past["cancel_until"] == "2026-12-14T07:30:00+05:30"
    assert past["can_cancel"] is False


async def test_past_limit_and_validation(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session)
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    for d in range(1, 6):
        await make_booking(db_session, me, court, at(8, day=d))

    resp = await _get(client_as, me, BOOKINGS, past_limit=2)
    assert [b["booking_date"] for b in resp.json()["past"]] == ["2026-12-05", "2026-12-04"]
    for bad in (0, 201, "x"):
        assert (await _get(client_as, me, BOOKINGS, past_limit=bad)).status_code == 422
    assert (await _get(client_as, me, BOOKINGS, past_limit=200)).status_code == 200


async def test_staff_get_empty_lists_and_anonymous_is_401(
    db_session: AsyncSession, client_as: ClientAs, client: Any
) -> None:
    await make_settings(db_session)
    staff = await make_staff(db_session)

    resp = await _get(client_as, staff, BOOKINGS)

    assert resp.status_code == 200
    assert resp.json() == {"upcoming": [], "past": [], "server_time": NOW}
    for url in (BOOKINGS, QUOTA):
        anon = await client.get(url)
        assert anon.status_code == 401
        assert anon.json()["error_code"] == "UNAUTHENTICATED"


# --- GET /me/quota/today ---------------------------------------------------------------------


async def test_quota_per_sport_counts_bookings_not_cancellations(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(
        db_session,
        quota_scope=QuotaScope.PER_SPORT,
        default_daily_quota=2,
        advance_booking_days=7,
    )
    badminton = await make_sport(db_session, name="Badminton")
    squash = await make_sport(db_session, name="Squash", daily_quota_override=3)
    await make_sport(db_session, name="Closed", is_active=False)
    c1 = await make_venue(db_session, badminton)
    c2 = await make_venue(db_session, badminton)
    s1 = await make_venue(db_session, squash)
    me = await make_student(db_session)
    await make_booking(db_session, me, c1, at(17))
    await make_booking(db_session, me, c2, at(8))
    await make_booking(db_session, me, c1, at(18), status=BookingStatus.CANCELLED_BY_USER)
    await make_booking(db_session, me, s1, at(17, day=15))  # another day

    resp = await _get(client_as, me, QUOTA)

    assert resp.status_code == 200
    body = resp.json()
    assert set(body) == QUOTA_KEYS
    assert body["date"] == "2026-12-14"
    assert body["quota_scope"] == "per_sport"
    assert body["venues"] == []
    assert body["sports"] == [
        {
            "sport_id": badminton.id,
            "sport_name": "Badminton",
            "used": 2,
            "limit": 2,
            "remaining": 0,
        },
        {"sport_id": squash.id, "sport_name": "Squash", "used": 0, "limit": 3, "remaining": 3},
    ]
    assert body["courts_used"] == 2
    assert body["max_courts_per_day"] is None

    body = (await _get(client_as, me, QUOTA, date="2026-12-15")).json()
    assert body["date"] == "2026-12-15"
    assert [s["used"] for s in body["sports"]] == [0, 1]


async def test_quota_per_court_and_max_courts(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(
        db_session, quota_scope=QuotaScope.PER_COURT, default_daily_quota=1, max_courts_per_day=2
    )
    sport = await make_sport(db_session, name="Badminton", daily_quota_override=2)
    c1 = await make_venue(db_session, sport, name="Court 1")
    c2 = await make_venue(db_session, sport, name="Court 2")
    await make_venue(db_session, sport, name="Court 3", is_active=False)
    me = await make_student(db_session)
    await make_booking(db_session, me, c1, at(17))
    await make_booking(db_session, me, c1, at(18))
    await make_booking(db_session, me, c2, at(17))

    body = (await _get(client_as, me, QUOTA)).json()

    assert body["quota_scope"] == "per_court"
    # The frontend reads each sport's daily limit from sports[] in both scopes (quotaFor, the
    # Profile rules); in per_court the venues[] rows decide what is left.
    assert body["sports"] == [
        {"sport_id": sport.id, "sport_name": "Badminton", "used": 3, "limit": 2, "remaining": 0}
    ]
    assert body["venues"] == [
        {"venue_id": c1.id, "name": "Court 1", "used": 2, "limit": 2, "remaining": 0},
        {"venue_id": c2.id, "name": "Court 2", "used": 1, "limit": 2, "remaining": 1},
    ]
    assert body["courts_used"] == 2
    assert body["max_courts_per_day"] == 2


async def test_quota_is_per_caller_and_window_is_enforced(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, advance_booking_days=1)
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    me, other = await make_student(db_session), await make_student(db_session)
    await make_booking(db_session, other, court, at(17))

    body = (await _get(client_as, me, QUOTA)).json()
    assert body["sports"][0]["used"] == 0
    assert body["courts_used"] == 0

    for day in ("2026-12-13", "2026-12-16"):
        resp = await _get(client_as, me, QUOTA, date=day)
        assert resp.status_code == 400
        assert resp.json()["error_code"] == "INVALID_WINDOW"
    assert (await _get(client_as, me, QUOTA, date="2026-12-15")).status_code == 200
    assert (await _get(client_as, me, QUOTA, date="20261215")).status_code == 422


async def test_staff_quota_is_unused(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session)
    await make_venue(db_session, await make_sport(db_session))
    staff = await make_staff(db_session)

    body = (await _get(client_as, staff, QUOTA)).json()

    assert body["courts_used"] == 0
    assert [s["used"] for s in body["sports"]] == [0]
