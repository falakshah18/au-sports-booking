"""Attacks on ``GET /me/bookings`` and ``GET /me/quota/today`` (#53): one cancel rule with
``POST /bookings`` and the cancel endpoint, staff and roles, parameters, IST midnight, shared
courts, bookings kept from older hours and privacy.

Clock: Monday 2026-12-14 10:30 IST unless a test moves it; default settings.
"""

import uuid
from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.enums import BookingStatus, QuotaScope, Role, VerificationStatus
from app.models.user import User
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
WINDOW_FIELDS = ("cancel_until", "undo_until", "can_cancel")


def at(h: int, m: int = 0, s: int = 0, *, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, s, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _get(client: httpx.AsyncClient, url: str, params: Any = None) -> httpx.Response:
    return await client.get(url, params=params)


def _by_id(body: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {b["id"]: b for b in body["upcoming"] + body["past"]}


# --- One cancel rule (#52) -----------------------------------------------------------------


async def test_my_bookings_and_the_cancel_endpoint_agree_at_the_grace_boundary(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """Booked 10:27:00 for 10:45 (cutoff gone): at 10:30:00 exactly the Undo still works."""
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    booking = await make_booking(
        db_session, me, court, at(10, 45), end=at(11, 45), created_at=at(10, 27)
    )
    client = client_as(me)
    item = _by_id((await _get(client, BOOKINGS)).json())[str(booking.id)]
    assert item["undo_until"] == "2026-12-14T10:30:00+05:30"
    assert item["can_cancel"] is True
    assert (await client.post(f"/api/v1/bookings/{booking.id}/cancel")).status_code == 200
    frozen_time(at(10, 30, 1))
    item = _by_id((await _get(client, BOOKINGS)).json())[str(booking.id)]
    assert item["can_cancel"] is False  # cancelled now, and past the window anyway


async def test_my_bookings_shows_the_window_post_bookings_sent(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    client = client_as(me)
    created = await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": court.id,
            "start_time": at(12).isoformat(),
            "end_time": at(13).isoformat(),
            "companions": 0,
        },
    )
    assert created.status_code == 201, created.text
    item = _by_id((await _get(client, BOOKINGS)).json())[created.json()["id"]]
    for field in WINDOW_FIELDS:
        assert item[field] == created.json()[field], field


async def test_a_walk_in_undo_window_is_capped_at_the_end(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session, walk_in_cutoff_mins=0)
    frozen_time(at(10, 58, 30))
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    await make_booking(db_session, me, court, at(10), created_at=at(10, 58, 30))
    item = (await _get(client_as(me), BOOKINGS)).json()["upcoming"][0]
    assert item["undo_until"] == "2026-12-14T11:00:00+05:30"
    frozen_time(at(11))  # the slot is over at its end: past, and nothing to undo
    body = (await _get(client_as(me), BOOKINGS)).json()
    assert body["upcoming"] == []
    assert body["past"][0]["can_cancel"] is False


# --- Who may call it ----------------------------------------------------------------------------


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_staff_see_only_their_own_bookings_and_quota(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    """Staff book for themselves since 19 Dec 2026 (ADR-017): their own bookings and quota are
    listed, never anyone else's."""
    court = await make_venue(db_session, await make_sport(db_session))
    staff = await make_staff(db_session, role=role)
    other = await make_student(db_session)
    mine_later = await make_booking(db_session, staff, court, at(17))
    mine_past = await make_booking(db_session, staff, court, at(8))
    await make_booking(db_session, other, court, at(18))
    client = client_as(staff)
    resp = await _get(client, BOOKINGS)
    assert resp.status_code == 200
    body = resp.json()
    assert [b["id"] for b in body["upcoming"]] == [str(mine_later.id)]
    assert [b["id"] for b in body["past"]] == [str(mine_past.id)]
    assert str(other.id) not in resp.text
    quota = (await _get(client, QUOTA)).json()
    assert [s["used"] for s in quota["sports"]] == [2]


async def test_writes_are_not_allowed(db_session: AsyncSession, client_as: ClientAs) -> None:
    client = client_as(await make_student(db_session))
    for url in (BOOKINGS, QUOTA):
        for method in ("POST", "PUT", "PATCH", "DELETE"):
            resp = await client.request(method, url)
            assert resp.status_code == 405, (method, url, resp.text)


async def test_a_pending_or_revoked_student_still_sees_their_history(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session, status=VerificationStatus.REVOKED)
    await make_booking(
        db_session,
        me,
        court,
        at(17),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="Your access to book courts was removed by the sports office.",
    )
    body = (await _get(client_as(me), BOOKINGS)).json()
    assert [b["cancellation_reason"] for b in body["past"]] == [
        "Your access to book courts was removed by the sports office."
    ]


# --- Parameters -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value", ["true", "-1", "0", "201", "1.5", "1e2", "", "0x5", "99999999999999999999", "٣"]
)
async def test_bad_past_limits_are_422(
    db_session: AsyncSession, client_as: ClientAs, value: str
) -> None:
    resp = await _get(client_as(await make_student(db_session)), BOOKINGS, {"past_limit": value})
    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


@pytest.mark.parametrize("spelling", [" 2", "+2", "02", "2.0"])
async def test_lax_integer_spellings_of_past_limit_are_read_as_that_number(
    db_session: AsyncSession, client_as: ClientAs, spelling: str
) -> None:
    """The same lax integer parsing as the roster's ``venue_id`` and the board's ``sport_id``."""
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    for day in range(1, 4):
        await make_booking(db_session, me, court, at(8, day=day))
    resp = await _get(client_as(me), BOOKINGS, {"past_limit": spelling})
    assert resp.status_code == 200, resp.text
    assert len(resp.json()["past"]) == 2


async def test_past_limit_bounds_and_repeats(db_session: AsyncSession, client_as: ClientAs) -> None:
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    for day in range(1, 4):
        await make_booking(db_session, me, court, at(8, day=day))
    client = client_as(me)
    assert len((await _get(client, BOOKINGS, {"past_limit": "1"})).json()["past"]) == 1
    assert len((await _get(client, BOOKINGS, {"past_limit": "200"})).json()["past"]) == 3
    # A repeated parameter answers for the last value, as everywhere in this API.
    repeated = await client.get(f"{BOOKINGS}?past_limit=3&past_limit=2")
    assert len(repeated.json()["past"]) == 2
    # Unknown parameters change nothing (no way to ask for someone else's bookings).
    other = await make_student(db_session)
    await make_booking(db_session, other, court, at(9, day=2))
    sneaky = await _get(client, BOOKINGS, {"user_id": str(other.id), "past_limit": "50"})
    assert {b["user_id"] for b in sneaky.json()["past"]} == {str(me.id)}


@pytest.mark.parametrize(
    "value",
    ["0", "1797244200", "20261214", "2026-12-14T00:00", "2026-W51-1", " 2026-12-14", "2026-02-30"],
)
async def test_malformed_quota_dates_are_422(
    db_session: AsyncSession, client_as: ClientAs, value: str
) -> None:
    resp = await _get(client_as(await make_student(db_session)), QUOTA, {"date": value})
    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"


async def test_quota_window_edges(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, advance_booking_days=0)
    await make_venue(db_session, await make_sport(db_session))
    client = client_as(await make_student(db_session))
    assert (await _get(client, QUOTA, {"date": "2026-12-14"})).status_code == 200
    for day in ("2026-12-13", "2026-12-15", "0001-01-01", "9999-12-31"):
        resp = await _get(client, QUOTA, {"date": day})
        assert resp.status_code == 400, (day, resp.text)
        assert resp.json()["error_code"] == "INVALID_WINDOW"


async def test_today_follows_ist_midnight_not_utc(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """00:10 IST on the 15th is 18:40 UTC on the 14th: 'today' is the 15th."""
    court = await make_venue(db_session, await make_sport(db_session))
    me = await make_student(db_session)
    await make_booking(db_session, me, court, at(8, day=15))
    frozen_time(datetime.fromisoformat("2026-12-14T18:40:00+00:00"))
    client = client_as(me)
    quota = (await _get(client, QUOTA)).json()
    assert quota["date"] == "2026-12-15"
    assert quota["sports"][0]["used"] == 1
    body = (await _get(client, BOOKINGS)).json()
    assert body["server_time"] == "2026-12-15T00:10:00+05:30"
    assert len(body["upcoming"]) == 1


# --- Shared courts, kept bookings, privacy ------------------------------------------------------


async def test_booked_count_on_a_shared_court_counts_overlap_and_only_confirmed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Hours changed mid-day (#190): a kept 17:30-18:30 booking overlaps the new 17:00 and 18:00."""
    court = await make_venue(db_session, await make_sport(db_session), capacity=4)
    me = await make_student(db_session, full_name="Me Myself")
    secret = await make_student(db_session, full_name="Hidden Person", email="hidden@au.example")
    await make_booking(db_session, me, court, at(17))
    await make_booking(db_session, secret, court, at(17, 30), end=at(18, 30))
    await make_booking(
        db_session,
        await make_student(db_session),
        court,
        at(17),
        status=BookingStatus.CANCELLED_BY_USER,
    )
    resp = await _get(client_as(me), BOOKINGS)
    item = resp.json()["upcoming"][0]
    assert (item["booked_count"], item["capacity"]) == (2, 4)
    for leak in ("Hidden", "hidden@", str(secret.id)):
        assert leak not in resp.text


async def test_quota_counts_bookings_on_a_court_closed_later(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A booking on a court closed afterwards still used the day's quota (Rule 2)."""
    await make_settings(db_session, quota_scope=QuotaScope.PER_SPORT, default_daily_quota=2)
    sport = await make_sport(db_session, name="Badminton")
    closed = await make_venue(db_session, sport, is_active=False)
    me = await make_student(db_session)
    await make_booking(db_session, me, closed, at(8))
    quota = (await _get(client_as(me), QUOTA)).json()
    assert quota["sports"] == [
        {"sport_id": sport.id, "sport_name": "Badminton", "used": 1, "limit": 2, "remaining": 1}
    ]
    assert quota["courts_used"] == 1


async def test_a_signed_in_user_without_a_session_row_is_401(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    ghost = User(email="ghost@au.example", role=Role.STUDENT)
    ghost.id = uuid.uuid4()
    resp = await _get(client_as(ghost), BOOKINGS)
    assert resp.status_code == 401
