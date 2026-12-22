"""``GET /api/v1/slots/summary``: the "N free" under every sport tile, in one request.

The Book page used to call ``GET /slots`` once per sport (ten requests on every visit and every
change of day) only to count the free cells. This endpoint returns those counts for every active
sport at once, from a fixed number of queries. A count is the cells ``GET /slots`` would mark
``open``, ``last`` or ``limit`` for the same caller and day, which the last tests check against
``GET /slots`` itself.

Clock: Monday 2026-12-14 07:00 IST; default hours 08:00-21:00, 60-minute slots (13 a day),
walk-in cutoff 15.
"""

import re
from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import event
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import Sport, User
from app.models.enums import BookingStatus, QuotaScope, Role, VerificationStatus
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
TODAY = "2026-12-14"
SUMMARY = "/api/v1/slots/summary"
SLOTS = "/api/v1/slots"
FREE_STATES = {"open", "last", "limit"}


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


async def summary(client: httpx.AsyncClient, **params: Any) -> dict[str, Any]:
    resp = await client.get(SUMMARY, params=params)
    assert resp.status_code == 200, resp.text
    return dict(resp.json())


def counts(body: dict[str, Any]) -> dict[int, int]:
    return {row["sport_id"]: row["free_slots"] for row in body["sports"]}


# --- Who may call it -----------------------------------------------------------------------


async def test_requires_sign_in(client: httpx.AsyncClient) -> None:
    resp = await client.get(SUMMARY)

    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"
    assert resp.headers["cache-control"] == "no-store"


async def test_a_forged_or_stale_cookie_is_401(client: httpx.AsyncClient) -> None:
    for cookie in ("not-a-token", "a.b.c", ""):
        resp = await client.get(SUMMARY, headers={"Cookie": f"__session={cookie}"})
        assert resp.status_code == 401, cookie
        assert resp.json()["error_code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize(
    "status",
    [
        VerificationStatus.APPROVED,
        VerificationStatus.PENDING,
        VerificationStatus.REVOKED,
        VerificationStatus.EXPIRED,
    ],
)
async def test_every_student_can_read_it_like_the_grid(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, capacity=1)
    client = client_as(await make_student(db_session, status=status, with_id_card=False))

    body = await summary(client)

    assert counts(body) == {venue.sport_id: 13}


@pytest.mark.parametrize("role", [Role.ADMIN, Role.SUPER_ADMIN])
async def test_staff_can_read_it_too_never_403(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, capacity=1)

    resp = await client_as(await make_staff(db_session, role=role)).get(SUMMARY)

    assert resp.status_code == 200, resp.text
    assert counts(resp.json()) == {venue.sport_id: 13}


# --- Shape ---------------------------------------------------------------------------------


async def test_shape_order_and_cache_header(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session)
    tennis = await make_sport(db_session, name="Tennis")
    badminton = await make_sport(db_session, name="Badminton")
    await make_venue(db_session, tennis, capacity=1)
    await make_venue(db_session, badminton, capacity=1)
    await make_venue(db_session, badminton, capacity=4)

    resp = await client_as(await make_student(db_session)).get(SUMMARY)

    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "no-store"
    body = resp.json()
    assert set(body) == {"date", "server_time", "sports"}
    assert body["date"] == TODAY
    assert body["server_time"] == "2026-12-14T07:00:00+05:30"
    assert body["sports"] == [
        {"sport_id": badminton.id, "free_slots": 26},
        {"sport_id": tennis.id, "free_slots": 13},
    ]


async def test_closed_sports_and_retired_courts_are_left_out(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    open_sport = await make_sport(db_session, name="Badminton")
    await make_venue(db_session, open_sport, capacity=1)
    await make_venue(db_session, open_sport, capacity=1, is_active=False)  # retired court
    closed = await make_sport(db_session, name="Chess", is_active=False)
    await make_venue(db_session, closed, capacity=1)
    no_courts = await make_sport(db_session, name="Kabaddi")

    body = await summary(client_as(await make_student(db_session)))

    assert counts(body) == {open_sport.id: 13, no_courts.id: 0}


async def test_no_sports_at_all_is_an_empty_list(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)

    body = await summary(client_as(await make_student(db_session)))

    assert body["sports"] == []


# --- What is counted -----------------------------------------------------------------------


async def test_blocks_bookings_and_the_callers_own_slots_are_not_free(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    sport = await make_sport(db_session)
    whole = await make_venue(db_session, sport, capacity=1)
    shared = await make_venue(db_session, sport, capacity=4)
    me = await make_student(db_session)
    await make_block(db_session, whole, at(8), at(10))  # 2 blocked
    await make_booking(db_session, await make_student(db_session), whole, at(12))  # 1 full
    await make_booking(db_session, me, shared, at(9))  # mine: not free for me
    for _ in range(3):  # last spot left: still free
        await make_booking(db_session, await make_student(db_session), shared, at(15))

    body = await summary(client_as(me))

    assert counts(body) == {sport.id: (13 - 3) + (13 - 1)}


async def test_cancelled_bookings_and_other_days_do_not_count(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, capacity=1)
    other = await make_student(db_session)
    await make_booking(db_session, other, venue, at(9), status=BookingStatus.CANCELLED_BY_ADMIN)
    await make_booking(db_session, other, venue, at(10), status=BookingStatus.CANCELLED_BY_USER)
    await make_booking(db_session, other, venue, at(11, day=15))

    body = await summary(client_as(await make_student(db_session)))

    assert counts(body) == {venue.sport_id: 13}


async def test_past_hours_are_not_free(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, capacity=1)
    client = client_as(await make_student(db_session))

    frozen_time("2026-12-14T09:50:00+05:30")  # 08:00-09:00 over; 10 min left of 09:00-10:00
    assert counts(await summary(client)) == {venue.sport_id: 11}
    frozen_time("2026-12-14T20:46:00+05:30")  # 14 min left of the last slot
    assert counts(await summary(client)) == {venue.sport_id: 0}


async def test_a_used_daily_limit_still_counts_the_free_courts(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """``limit`` cells are free courts: the tile counts them, as it did from ``GET /slots``."""
    await make_settings(db_session, quota_scope=QuotaScope.PER_SPORT, default_daily_quota=1)
    sport = await make_sport(db_session)
    first = await make_venue(db_session, sport, capacity=1)
    await make_venue(db_session, sport, capacity=1)
    me = await make_student(db_session)
    await make_booking(db_session, me, first, at(9))

    mine = counts(await summary(client_as(me)))
    fresh = counts(await summary(client_as(await make_student(db_session))))

    assert mine == {sport.id: 26 - 1}  # only my own slot is gone
    assert fresh == {sport.id: 26 - 1}  # for anyone else it is a booked court


async def test_a_sport_slot_length_changes_its_count(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    sport = await make_sport(db_session, slot_duration_override=90)
    await make_venue(db_session, sport, capacity=1)

    assert counts(await summary(client_as(await make_student(db_session)))) == {sport.id: 9}


# --- The date ------------------------------------------------------------------------------


async def test_another_day_in_the_window(db_session: AsyncSession, client_as: ClientAs) -> None:
    await make_settings(db_session, advance_booking_days=2)
    venue = await make_venue(db_session, capacity=1)
    await make_booking(db_session, await make_student(db_session), venue, at(9, day=16))
    client = client_as(await make_student(db_session))

    body = await summary(client, date="2026-12-16")

    assert body["date"] == "2026-12-16"
    assert counts(body) == {venue.sport_id: 12}


async def test_dates_outside_the_window_are_400(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, advance_booking_days=1)
    await make_venue(db_session, capacity=1)
    client = client_as(await make_student(db_session))

    for bad in ("2026-12-13", "2026-12-16", "2000-01-01", "9999-12-31", "0001-01-01"):
        resp = await client.get(SUMMARY, params={"date": bad})
        assert resp.status_code == 400, bad
        assert resp.json()["error_code"] == "INVALID_WINDOW"
        assert resp.headers["cache-control"] == "no-store"
    for good in ("2026-12-14", "2026-12-15"):
        assert (await summary(client, date=good))["date"] == good


async def test_same_day_only_booking_refuses_tomorrow(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, advance_booking_days=0)
    client = client_as(await make_student(db_session))

    resp = await client.get(SUMMARY, params={"date": "2026-12-15"})

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_WINDOW"


@pytest.mark.parametrize(
    "value",
    [
        "tomorrow",
        "2026-13-01",
        "2026-02-30",
        "14-12-2026",
        "2026/12/14",
        "2026-12-14T10:00:00",
        "2026-12-14; DROP TABLE bookings",
        "\uff12\uff10\uff12\uff16-12-14",
        "",
        "1" * 5000,
    ],
)
async def test_a_malformed_date_is_422(
    db_session: AsyncSession, client_as: ClientAs, value: str
) -> None:
    await make_settings(db_session)
    client = client_as(await make_student(db_session))

    resp = await client.get(SUMMARY, params={"date": value})

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    assert len(value) < 2 or value not in resp.text  # the input is never echoed


async def test_huge_advance_booking_days_does_not_crash_the_window_check(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, advance_booking_days=2**31 - 1)
    client = client_as(await make_student(db_session))

    assert (await client.get(SUMMARY, params={"date": "9999-12-31"})).status_code == 200


# --- Attacks -------------------------------------------------------------------------------


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_only_get_is_allowed(
    db_session: AsyncSession, client_as: ClientAs, method: str
) -> None:
    client = client_as(await make_student(db_session))

    resp = await client.request(method, SUMMARY)

    assert resp.status_code == 405
    assert resp.json()["error_code"] == "METHOD_NOT_ALLOWED"


async def test_extra_parameters_cannot_change_whose_view_it_is_or_leak_anyone(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, capacity=4)
    alice = await make_student(db_session)
    bob = await make_student(db_session)
    bobs = await make_booking(db_session, bob, venue, at(9))

    resp = await client_as(alice).get(
        f"{SUMMARY}?user_id={bob.id}&caller_id={bob.id}&sport_id={venue.sport_id}&is_mine=true"
    )

    assert resp.status_code == 200
    assert counts(resp.json()) == {venue.sport_id: 13}  # Bob's spot is not Alice's
    assert counts(await summary(client_as(bob))) == {venue.sport_id: 12}
    uuid_re = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
    assert not uuid_re.search(resp.text)
    assert str(bobs.id) not in resp.text and str(bob.id) not in resp.text


async def test_query_count_does_not_grow_with_sports_courts_or_bookings(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    first = await make_venue(db_session, capacity=4)
    me = await make_student(db_session)
    statements: list[str] = []

    def count(_conn: Any, _cursor: Any, statement: str, *_args: Any) -> None:
        statements.append(statement)

    assert db_session.bind is not None
    raw = db_session.bind.sync_connection  # type: ignore[union-attr]
    event.listen(raw, "before_cursor_execute", count)
    try:
        await summary(client_as(me))
        small = len(statements)
        for _ in range(4):
            sport = await make_sport(db_session)
            for _ in range(3):
                venue = await make_venue(db_session, sport, capacity=2)
                await make_block(db_session, venue, at(8), at(9))
                for hour in range(10, 20):
                    await make_booking(db_session, await make_student(db_session), venue, at(hour))
        await make_booking(db_session, me, first, at(9))
        statements.clear()
        body = await summary(client_as(me))
        large = len(statements)
    finally:
        event.remove(raw, "before_cursor_execute", count)

    assert len(body["sports"]) == 5
    assert large == small
    assert large <= 6


# --- It agrees with GET /slots -------------------------------------------------------------


async def _free_from_grids(
    client: httpx.AsyncClient, sports: list[Sport], **params: Any
) -> dict[int, int]:
    out: dict[int, int] = {}
    for sport in sports:
        resp = await client.get(SLOTS, params={"sport_id": sport.id, **params})
        assert resp.status_code == 200, resp.text
        out[sport.id] = sum(
            1
            for court in resp.json()["venues"]
            for cell in court["slots"]
            if cell["state"] in FREE_STATES
        )
    return out


async def _busy_day(db_session: AsyncSession) -> tuple[list[Sport], User]:
    """Three sports with blocks, shared and whole courts, kept bookings and the caller's own."""
    await make_settings(
        db_session,
        advance_booking_days=1,
        quota_scope=QuotaScope.PER_SPORT,
        default_daily_quota=1,
        max_courts_per_day=1,
    )
    me = await make_student(db_session)
    badminton = await make_sport(db_session, name="Badminton")
    squash = await make_sport(db_session, name="Squash", slot_duration_override=45)
    tennis = await make_sport(db_session, name="Tennis", daily_quota_override=3)
    b1 = await make_venue(db_session, badminton, capacity=1)
    b2 = await make_venue(db_session, badminton, capacity=1)
    s1 = await make_venue(db_session, squash, capacity=2)
    t1 = await make_venue(db_session, tennis, capacity=4)
    await make_venue(db_session, tennis, capacity=1, is_active=False)
    for day in (14, 15):
        await make_block(db_session, b1, at(16, 15, day), at(16, 45, day))
        await make_block(db_session, b2, at(8, day=day), at(12, day=day), reason="Team practice")
        await make_block(db_session, s1, at(18, day=day), at(21, day=day))
        await make_booking(db_session, me, b1, at(10, day=day))
        await make_booking(db_session, await make_student(db_session), b1, at(13, day=day))
        await make_booking(
            db_session, await make_student(db_session), b2, at(14, day=day), end=at(16, day=day)
        )
        for _ in range(2):
            await make_booking(db_session, await make_student(db_session), s1, at(9, day=day))
        await make_booking(db_session, me, t1, at(11, day=day))
        for _ in range(3):
            await make_booking(db_session, await make_student(db_session), t1, at(17, day=day))
        await make_booking(
            db_session,
            await make_student(db_session),
            t1,
            at(19, day=day),
            status=BookingStatus.CANCELLED_BY_USER,
        )
    return [badminton, squash, tennis], me


@pytest.mark.parametrize(
    ("instant", "params"),
    [
        ("2026-12-14T07:00:00+05:30", {}),
        ("2026-12-14T13:20:00+05:30", {}),
        ("2026-12-14T16:50:00+05:30", {"date": "2026-12-14"}),
        ("2026-12-14T13:20:00+05:30", {"date": "2026-12-15"}),
    ],
)
async def test_agrees_with_summing_get_slots_per_sport(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    instant: str,
    params: dict[str, str],
) -> None:
    sports, me = await _busy_day(db_session)
    frozen_time(instant)

    for caller in (me, await make_student(db_session), await make_staff(db_session)):
        client = client_as(caller)
        expected = await _free_from_grids(client, sports, **params)
        assert counts(await summary(client, **params)) == expected, caller.email
    assert any(expected.values())
