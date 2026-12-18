"""What retiring courts and closing a sport does to every other view (ADR-014, 18 Dec 2026).

The Super admin's ``PATCH /admin/sports/{id}`` retires courts (``is_active = false``) and cancels
their future bookings. Everything else that lists courts must follow: students see only open
courts and their own cancellation, the Today board shows a retired court only while a game is
still on its record, History and the student's own list keep the old bookings with the reason,
and analytics count what was really booked. Clock: Monday 2026-12-14 07:00 IST.
"""

from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import Sport, Venue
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

SPORTS = "/api/v1/admin/sports"
HISTORY = "/api/v1/admin/bookings/history"
NOW = "2026-12-14T07:00:00+05:30"
DAY = {"from_date": "2026-12-14", "to_date": "2026-12-14"}


def at(hour: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, hour, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _four_courts(db: AsyncSession) -> tuple[Sport, list[Venue]]:
    sport = await make_sport(db, name="Badminton")
    return sport, [await make_venue(db, sport, name=f"Court {n}", capacity=1) for n in (1, 2, 3, 4)]


async def _get(client: httpx.AsyncClient, url: str, **params: Any) -> Any:
    resp = await client.get(url, params={k: str(v) for k, v in params.items()})
    assert resp.status_code == 200, resp.text
    return resp.json()


async def test_a_retired_court_is_gone_from_live_views_but_its_old_bookings_stay_in_history(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport, (c1, c2, c3, c4) = await _four_courts(db_session)
    admin = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    ann = await make_student(db_session, full_name="Ann Shah")
    ben = await make_student(db_session, full_name="Ben Rao")
    # Court 3 only has a booking still to come; Court 4 has one that was already played.
    future_on_3 = await make_booking(db_session, ann, c3, at(10))
    played_on_4 = await make_booking(db_session, ben, c4, at(5), end=at(6))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 2})
    assert resp.status_code == 200, resp.text
    assert resp.json()["cancelled_bookings_count"] == 1

    # Students: only the open courts, and Ann's own list shows the cancellation with its reason.
    slots = await _get(client_as(ann), "/api/v1/slots", sport_id=sport.id, date="2026-12-14")
    assert [v["name"] for v in slots["venues"]] == ["Court 1", "Court 2"]
    mine = await _get(client_as(ann), "/api/v1/me/bookings")
    assert mine["upcoming"] == []
    [cancelled] = [b for b in mine["past"] if b["id"] == str(future_on_3.id)]
    assert cancelled["status"] == "CANCELLED_BY_ADMIN"
    assert cancelled["cancellation_reason"] == "The sports office has closed Court 3 for bookings."

    # Today board: Court 3 now has nothing but a cancelled booking, so it is not listed; Court 4
    # still has a played game on its record, so it is, marked as no longer open.
    board = await _get(desk, "/api/v1/admin/bookings/today", sport_id=sport.id)
    listed = {v["venue_id"]: v["is_active"] for v in board["venues"]}
    assert listed == {c1.id: True, c2.id: True, c4.id: False}

    # History keeps both: the cancelled one with its reason, the played one as played.
    history = await _get(desk, HISTORY, **DAY)
    by_id = {item["booking_id"]: item for item in history["items"]}
    cancelled_row = by_id[str(future_on_3.id)]
    assert (cancelled_row["outcome"], cancelled_row["venue_name"]) == ("cancelled", "Court 3")
    assert cancelled_row["cancellation_reason"] == cancelled["cancellation_reason"]
    played_row = by_id[str(played_on_4.id)]
    assert (played_row["outcome"], played_row["venue_name"]) == ("played", "Court 4")

    # Analytics: the played game counts for its retired court, the cancelled one for nothing.
    stats = await _get(desk, "/api/v1/admin/analytics", **DAY)
    bookings_by_court = {c["venue_id"]: c["bookings"] for c in stats["by_court"]}
    assert bookings_by_court[c4.id] == 1
    assert bookings_by_court.get(c3.id, 0) == 0


async def test_closing_a_sport_cancels_for_everyone_and_history_names_the_sport(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport, (c1, c2, _c3, _c4) = await _four_courts(db_session)
    admin = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    ann, ben = await make_student(db_session), await make_student(db_session)
    first = await make_booking(db_session, ann, c1, at(9))
    second = await make_booking(db_session, ben, c2, at(9))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    assert resp.status_code == 200, resp.text
    assert resp.json()["cancelled_bookings_count"] == 2
    assert sport.id not in [s["id"] for s in await _get(client_as(ann), "/api/v1/sports")]
    history = await _get(desk, HISTORY, **DAY)
    reasons = {i["booking_id"]: i["cancellation_reason"] for i in history["items"]}
    assert reasons[str(first.id)] == reasons[str(second.id)]
    assert "Badminton" in str(reasons[str(first.id)])
    for row in (first, second):
        await db_session.refresh(row)
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN


async def test_retiring_and_reopening_courts_three_times_never_makes_a_third_court(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Round trips: the same rows are retired and reopened; a court is never made twice."""
    sport, courts = await _four_courts(db_session)
    admin = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))

    for _ in range(3):
        down = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 2})
        up = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 4})
        assert (down.status_code, up.status_code) == (200, 200)
        assert (down.json()["sport"]["court_count"], up.json()["sport"]["court_count"]) == (2, 4)

    student = client_as(await make_student(db_session))
    slots = await _get(student, "/api/v1/slots", sport_id=sport.id, date="2026-12-14")
    assert {v["venue_id"] for v in slots["venues"]} == {c.id for c in courts}
