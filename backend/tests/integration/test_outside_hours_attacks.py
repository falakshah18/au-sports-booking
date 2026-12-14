"""Attacks on bookings kept outside today's slots (#190): the roster and the Today board.

Clock: Monday 2026-12-14 16:20 IST. Default settings: 08:00-20:00, 60-minute slots. Each test
books first and then changes the hours or the slot length, as a Super admin would mid-day.
"""

from datetime import date, datetime, time
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import User, Venue
from app.models.enums import BookingStatus, Role
from app.services.roster import build_rosters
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

NOW = "2026-12-14T16:20:00+05:30"
ROSTER = "/api/v1/admin/bookings/roster"
TODAY = "/api/v1/admin/bookings/today"
DAY = date(2026, 12, 14)


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


@pytest.fixture
async def staff(db_session: AsyncSession) -> User:
    await make_settings(db_session)
    return await make_staff(db_session, role=Role.VIEW_ONLY)


async def court(session: AsyncSession, capacity: int = 4) -> Venue:
    return await make_venue(session, await make_sport(session), capacity=capacity)


async def roster(client: httpx.AsyncClient, venue: Venue, start: datetime) -> httpx.Response:
    return await client.get(ROSTER, params={"venue_id": venue.id, "start": start.isoformat()})


def board_slots(body: dict[str, Any], venue: Venue) -> list[dict[str, Any]]:
    entry = next(v for v in body["venues"] if v["venue_id"] == venue.id)
    return list(entry["slots"])


async def test_kept_bookings_with_one_start_and_different_ends_share_one_segment(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    """A 60-minute and a 30-minute booking at 19:00 (a sport's slot length changed earlier),
    then closing moved to 18:00: one 19:00-20:00 segment lists both, none is lost."""
    venue = await court(db_session)
    long = await make_booking(db_session, await make_student(db_session), venue, at(19))
    short = await make_booking(
        db_session, await make_student(db_session), venue, at(19), end=at(19, 30)
    )
    await make_settings(db_session, closing_time=time(18, 0))

    rosters = await build_rosters(db_session, [venue.id], DAY, at(16, 20))
    late = rosters[(venue.id, at(19))]
    assert (late.outside_hours, late.end, late.booked_count) == (True, at(20), 2)
    assert {p.booking_id for p in late.players} == {long.id, short.id}

    async with client_as(staff) as client:
        resp = await roster(client, venue, at(19))
        assert resp.status_code == 200, resp.text
        assert {p["booking_id"] for p in resp.json()["players"]} == {str(long.id), str(short.id)}
        board = (await client.get(TODAY)).json()
    outside = [s for s in board_slots(board, venue) if s["outside_hours"]]
    assert [(s["start"], s["end"], s["booked_count"]) for s in outside] == [
        ("2026-12-14T19:00:00+05:30", "2026-12-14T20:00:00+05:30", 2)
    ]


async def test_overlapping_kept_bookings_with_different_starts_get_one_segment_each(
    db_session: AsyncSession, staff: User
) -> None:
    venue = await court(db_session)
    first = await make_booking(db_session, await make_student(db_session), venue, at(19))
    second = await make_booking(
        db_session, await make_student(db_session), venue, at(19, 30), end=at(20, 30)
    )
    await make_settings(db_session, closing_time=time(18, 0))

    rosters = await build_rosters(db_session, [venue.id], DAY, at(16, 20))
    starts = [start for (_, start), slot in rosters.items() if slot.outside_hours]
    assert starts == [at(19), at(19, 30)]
    listed = [p.booking_id for slot in rosters.values() for p in slot.players]
    assert sorted(map(str, listed)) == sorted([str(first.id), str(second.id)])  # once each


async def test_a_kept_no_show_is_listed_and_a_kept_cancellation_is_not(
    db_session: AsyncSession, staff: User
) -> None:
    venue = await court(db_session)
    absent = await make_booking(
        db_session, await make_student(db_session), venue, at(19), status=BookingStatus.NO_SHOW
    )
    await make_booking(
        db_session,
        await make_student(db_session),
        venue,
        at(18),
        status=BookingStatus.CANCELLED_BY_USER,
    )
    await make_settings(db_session, closing_time=time(17, 0))

    rosters = await build_rosters(db_session, [venue.id], DAY, at(16, 20))
    outside = {start: slot for (_, start), slot in rosters.items() if slot.outside_hours}
    assert list(outside) == [at(19)]
    assert (outside[at(19)].booked_count, outside[at(19)].no_show_count) == (0, 1)
    assert [p.booking_id for p in outside[at(19)].players] == [absent.id]


async def test_only_the_segment_start_is_a_roster_start(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await court(db_session)
    other = await court(db_session)
    await make_booking(db_session, await make_student(db_session), venue, at(19))
    await make_settings(db_session, closing_time=time(18, 0))
    async with client_as(staff) as client:
        assert (await roster(client, venue, at(19))).status_code == 200
        for start in (at(19, 30), at(20), at(18, 30)):
            assert (await roster(client, venue, start)).status_code == 404, start
        assert (await roster(client, other, at(19))).status_code == 404  # another court
        assert (await roster(client, venue, at(19, day=15))).status_code == 404  # another day


async def test_a_kept_booking_is_now_on_the_board_while_it_is_played(
    db_session: AsyncSession, client_as: ClientAs, staff: User, frozen_time: FreezeTime
) -> None:
    venue = await court(db_session)
    await make_booking(db_session, await make_student(db_session), venue, at(19))
    await make_settings(db_session, closing_time=time(18, 0))
    frozen_time(at(19, 30))
    async with client_as(staff) as client:
        body = (await client.get(TODAY)).json()
    assert body["now_slot_start"] == "2026-12-14T19:00:00+05:30"
    late = board_slots(body, venue)[-1]
    assert (late["outside_hours"], late["is_now"], late["is_past"]) == (True, True, False)


async def test_a_closed_court_keeps_its_kept_no_show_on_the_board(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await court(db_session)
    await make_booking(
        db_session, await make_student(db_session), venue, at(19), status=BookingStatus.NO_SHOW
    )
    await make_settings(db_session, closing_time=time(18, 0))
    venue.is_active = False
    await db_session.flush()
    async with client_as(staff) as client:
        body = (await client.get(TODAY)).json()
    slots = board_slots(body, venue)
    assert slots[-1]["outside_hours"] is True
    assert slots[-1]["no_show_count"] == 1


async def test_students_cannot_read_an_outside_roster(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await court(db_session)
    student = await make_student(db_session)
    await make_booking(db_session, student, venue, at(19))
    await make_settings(db_session, closing_time=time(18, 0))
    async with client_as(student) as client:
        resp = await roster(client, venue, at(19))
    assert resp.status_code == 403
