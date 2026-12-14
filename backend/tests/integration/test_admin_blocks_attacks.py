"""Attacks on ``/api/v1/admin/blocks`` (#64), kept as regression tests.

Reasons (H22), IST midnight and the year end, the row and date limits, repeated ``scope``,
series edits after a single edit or a deleted occurrence, retired courts and closed sports, every
role, CSRF and signed-out callers. The clock is frozen at Monday 14 Dec 2026, 07:00 IST.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AdminBlock, AuditLog, Booking, EmailOutbox, Sport, User, Venue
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

PATH = "/api/v1/admin/blocks"
SLOTS = "/api/v1/slots"
NOW = "2026-12-14T07:00:00+05:30"
TUESDAY = date(2026, 12, 15)
WEDNESDAY = date(2026, 12, 16)


def at(hhmm: str, day: date = TUESDAY) -> datetime:
    hours, minutes = (int(p) for p in hhmm.split(":"))
    return datetime(day.year, day.month, day.day, hours, minutes, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


def _body(venue_ids: list[int], **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "venue_ids": venue_ids,
        "start_time": "16:00",
        "end_time": "17:30",
        "reason": "Team training",
        "dates": [TUESDAY.isoformat()],
    }
    body.update(over)
    return body


async def _count(db: AsyncSession, model: Any) -> int:
    return (await db.scalar(select(func.count()).select_from(model))) or 0


async def _blocks(db: AsyncSession) -> list[AdminBlock]:
    stmt = select(AdminBlock).order_by(AdminBlock.block_date, AdminBlock.venue_id)
    return list((await db.scalars(stmt.execution_options(populate_existing=True))).all())


def _err(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


async def _series(
    db: AsyncSession, courts: list[Venue], admin: User, days: list[date], start: str = "16:00",
    end: str = "17:00",
) -> uuid.UUID:  # fmt: skip
    group = uuid.uuid4()
    for day in days:
        for court in courts:
            await make_block(
                db, court, at(start, day), at(end, day),
                recurrence_group_id=group, created_by=admin,
            )  # fmt: skip
    return group


async def _status(db: AsyncSession, booking: Booking) -> BookingStatus:
    await db.refresh(booking)
    return booking.status


# --- Reason (H22) -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "stored"),
    [
        ("Team\ntraining", "Team training"),
        ("\u202eevil\u202c reason", "evil reason"),
        ("  " + "x" * 120 + "\t", "x" * 120),
        ("Gujarati \u0a95\u0acd\u200d\u0ab7", "Gujarati \u0a95\u0acd\u200d\u0ab7"),
    ],
)
async def test_create_stores_the_cleaned_reason_and_emails_it(
    db_session: AsyncSession, client_as: ClientAs, raw: str, stored: str
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    resp = await client_as(admin).post(PATH, json=_body([court.id], reason=raw))
    assert resp.status_code == 201, resp.text
    (row,) = await _blocks(db_session)
    assert row.reason == stored
    await db_session.refresh(booking)
    assert booking.cancellation_reason == stored
    email = (await db_session.scalars(select(EmailOutbox))).one()
    assert email.payload["reason"] == stored


@pytest.mark.parametrize(
    "raw",
    ["\u200b\u200b", "\u202e\u202c", "\u3164", "x" * 121, "x" * 55 + "\u200d" * 11 + "x" * 55],
)
async def test_create_refuses_an_invisible_or_long_reason(
    db_session: AsyncSession, client_as: ClientAs, raw: str
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    resp = await client_as(admin).post(PATH, json=_body([court.id], reason=raw))
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "reason"
    assert await _count(db_session, AdminBlock) == 0


async def test_a_lone_surrogate_in_the_reason_is_400_not_500(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    raw = f'{{"venue_ids": [{court.id}], "start_time": "16:00", "end_time": "17:00", '
    raw += '"reason": "Practice \\ud800", "dates": ["2026-12-15"]}'
    resp = await client_as(admin).post(
        PATH, content=raw, headers={"Content-Type": "application/json"}
    )
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "reason"


async def test_edit_cleans_the_reason_the_same_way(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    client = client_as(admin)
    resp = await client.patch(
        f"{PATH}/{block.id}", json={"reason": "Net\nrepairs\u202e", "confirm": True}
    )
    assert resp.status_code == 200, resp.text
    await db_session.refresh(block)
    assert block.reason == "Net repairs"
    bad = await client.patch(f"{PATH}/{block.id}", json={"reason": "\u200b", "confirm": True})
    assert _err(bad, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "reason"


# --- IST midnight and the year end ------------------------------------------------------------


async def test_a_series_over_new_year_keeps_ist_dates_and_times(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """00:00 IST on 1 Jan is still 31 Dec in UTC: the row is dated by IST, and a series edit
    moves it on its own IST date."""
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    early = await make_booking(
        db_session, await make_student(db_session), court, at("00:00", date(2027, 1, 1))
    )
    rec = {"weekdays": [3, 4], "from_date": "2026-12-28", "to_date": "2027-01-08"}
    resp = await client_as(admin).post(
        PATH, json=_body([court.id], start_time="00:00", end_time="01:00", dates=None,
                         recurrence=rec),
    )  # fmt: skip
    assert resp.status_code == 201, resp.text
    assert resp.json()["affected_dates"] == ["2027-01-01"]
    rows = await _blocks(db_session)
    new_year = date(2027, 1, 1)
    assert [r.block_date for r in rows] == [
        date(2026, 12, 31), new_year, date(2027, 1, 7), date(2027, 1, 8)
    ]  # fmt: skip
    first = next(r for r in rows if r.block_date == new_year)
    assert first.start_time.astimezone(UTC) == datetime(2026, 12, 31, 18, 30, tzinfo=UTC)
    assert await _status(db_session, early) == BookingStatus.CANCELLED_BY_ADMIN

    late = await make_booking(
        db_session, await make_student(db_session), court, at("23:00", new_year),
        end=at("23:45", new_year),
    )  # fmt: skip
    resp = await client_as(admin).patch(
        f"{PATH}/{first.id}",
        params={"scope": "series"},
        json={"start_time": "23:00", "end_time": "23:45", "confirm": True},
    )
    assert resp.status_code == 200, resp.text
    for row in await _blocks(db_session):
        assert row.start_time == at("23:00", row.block_date)
        assert row.end_time == at("23:45", row.block_date)
    assert await _status(db_session, late) == BookingStatus.CANCELLED_BY_ADMIN

    client = client_as(admin)
    listed = (await client.get(PATH, params={"from_date": "2027-01-01"})).json()["items"]
    assert [i["block_date"] for i in listed] == ["2027-01-01", "2027-01-07", "2027-01-08"]
    capped = (await client.get(PATH, params={"to_date": "2026-12-31"})).json()["items"]
    assert [i["block_date"] for i in capped] == ["2026-12-31"]


async def test_a_series_starting_today_skips_today_once_it_has_ended(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    rec = {"weekdays": [0], "from_date": "2026-12-14", "to_date": "2026-12-21"}
    resp = await client_as(admin).post(
        PATH, json=_body([court.id], start_time="06:00", end_time="07:00", dates=None,
                         recurrence=rec),
    )  # fmt: skip
    assert resp.status_code == 201, resp.text
    assert [r.block_date for r in await _blocks(db_session)] == [date(2026, 12, 21)]


async def test_an_ongoing_block_can_be_saved_and_cancels_the_game_in_progress(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    today = date(2026, 12, 14)
    playing = await make_booking(
        db_session, await make_student(db_session), court, at("06:30", today),
        end=at("07:30", today),
    )  # fmt: skip
    resp = await client_as(admin).post(
        PATH, json=_body([court.id], start_time="06:00", end_time="08:00", dates=["2026-12-14"])
    )
    assert resp.status_code == 201, resp.text
    assert await _status(db_session, playing) == BookingStatus.CANCELLED_BY_ADMIN


# --- Limits -----------------------------------------------------------------------------------


async def test_a_series_of_one_date_is_still_a_series(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    rec = {"weekdays": [1], "from_date": "2026-12-15", "to_date": "2026-12-15"}
    resp = await client_as(admin).post(PATH, json=_body([court.id], dates=None, recurrence=rec))
    assert resp.status_code == 201, resp.text
    assert resp.json()["blocks_created"] == 1
    assert resp.json()["recurrence_group_id"] is not None


async def test_exactly_2000_rows_is_allowed_and_2050_is_not(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    courts = [await make_venue(db_session, sport) for _ in range(50)]
    ids = [c.id for c in courts]
    every_day = list(range(7))
    client = client_as(admin)
    too_many = {"weekdays": every_day, "from_date": "2026-12-15", "to_date": "2027-01-24"}
    resp = await client.post(PATH, json=_body(ids, dates=None, recurrence=too_many))
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "venue_ids"
    assert await _count(db_session, AdminBlock) == 0
    most = {"weekdays": every_day, "from_date": "2026-12-15", "to_date": "2027-01-23"}
    resp = await client.post(PATH, json=_body(ids, dates=None, recurrence=most))
    assert resp.status_code == 201, resp.text
    assert resp.json()["blocks_created"] == 2000
    assert await _count(db_session, AdminBlock) == 2000
    listing = (await client.get(PATH, params={"to_date": "2026-12-15"})).json()["items"]
    assert len(listing) == 50
    assert listing[0]["series"]["remaining"] == 2000  # rows still to end, every court


async def test_the_longest_setting_allows_a_year_long_daily_series(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, max_block_series_days=366)
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    rec = {"weekdays": list(range(7)), "from_date": "2026-12-15", "to_date": "2027-12-16"}
    resp = await client_as(admin).post(PATH, json=_body([court.id], dates=None, recurrence=rec))
    assert resp.status_code == 201, resp.text
    assert resp.json()["blocks_created"] == 367


async def test_31_dates_are_allowed_and_32_are_not(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    client = client_as(admin)
    days = [(TUESDAY + timedelta(days=n)).isoformat() for n in range(32)]
    resp = await client.post(PATH, json=_body([court.id], dates=days))
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "dates"
    assert (await client.post(PATH, json=_body([court.id], dates=days[:31]))).status_code == 201


@pytest.mark.parametrize(
    "override",
    [
        {"venue_ids": [True]},
        {"venue_ids": ["1"]},
        {"venue_ids": 1},
        {"start_time": 1600},
        {"reason": None},
        {"dates": ["15-12-2026"]},
        {"recurrence": {"weekdays": [True], "from_date": "2026-12-15", "to_date": "2026-12-22"}},
        {"recurrence": {"weekdays": [1], "from_date": "2026-12-15"}},
        {"block_date": "2026-12-15"},
    ],
)
async def test_wrong_json_types_are_422_and_write_nothing(
    db_session: AsyncSession, client_as: ClientAs, override: dict[str, Any]
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    body = {**_body([court.id]), **override}
    if "recurrence" in override:
        body["dates"] = None
    _err(await client_as(admin).post(PATH, json=body), 422, "VALIDATION_ERROR")
    assert await _count(db_session, AdminBlock) == 0


@pytest.mark.parametrize("start", ["24:00", "23:60", "7:00", "07:00:00", " 07:00", "-1:00"])
async def test_odd_times_are_400(db_session: AsyncSession, client_as: ClientAs, start: str) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    resp = await client_as(admin).post(PATH, json=_body([court.id], start_time=start))
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "start_time"


async def test_negative_and_huge_ids(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    client = client_as(admin)
    _err(await client.post(PATH, json=_body([-1])), 404, "NOT_FOUND")
    _err(await client.post(PATH, json=_body([0])), 404, "NOT_FOUND")
    _err(await client.post(PATH, json=_body([court.id, 2**63])), 404, "NOT_FOUND")
    assert (await client.get(PATH, params={"venue_id": 2**31})).status_code == 422
    assert (await client.get(PATH, params={"venue_id": 0})).status_code == 422
    assert (await client.get(PATH, params={"from_date": "soon"})).status_code == 422
    assert (await client.patch(f"{PATH}/not-a-uuid", json={"confirm": True})).status_code == 422
    assert (await client.delete(f"{PATH}/{'f' * 40}")).status_code == 422
    assert await _count(db_session, AdminBlock) == 0


# --- Repeated parameters ----------------------------------------------------------------------


async def test_a_repeated_scope_is_422_and_deletes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """FastAPI reads only the last ``scope``: ``single&scope=series`` must not wipe a series."""
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, [court], admin, [TUESDAY, WEDNESDAY])
    target = (await _blocks(db_session))[0]
    client = client_as(admin)
    url = f"{PATH}/{target.id}?scope=single&scope=series"
    _err(await client.delete(url), 422, "VALIDATION_ERROR")
    _err(
        await client.patch(url, json={"start_time": "18:00", "end_time": "19:00", "confirm": True}),
        422,
        "VALIDATION_ERROR",
    )
    assert [r.start_time for r in await _blocks(db_session)] == [
        at("16:00", TUESDAY), at("16:00", WEDNESDAY)
    ]  # fmt: skip
    assert await _count(db_session, AuditLog) == 0
    _err(await client.delete(f"{PATH}/{target.id}?scope=all"), 422, "VALIDATION_ERROR")


# --- Series edits after a single edit or a deleted occurrence ---------------------------------


async def test_a_reason_only_series_edit_keeps_each_rows_own_times(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Wednesday was moved on its own; renaming the series must not move it back."""
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, [court], admin, [TUESDAY, WEDNESDAY])
    tuesday, wednesday = await _blocks(db_session)
    client = client_as(admin)
    moved = await client.patch(
        f"{PATH}/{wednesday.id}", json={"start_time": "18:00", "end_time": "19:00", "confirm": True}
    )
    assert moved.status_code == 200, moved.text
    resp = await client.patch(
        f"{PATH}/{tuesday.id}",
        params={"scope": "series"},
        json={"reason": "Inter-college practice", "confirm": True},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks_updated"] == 2
    tuesday, wednesday = await _blocks(db_session)
    assert (tuesday.start_time, tuesday.end_time) == (at("16:00"), at("17:00"))
    assert (wednesday.start_time, wednesday.end_time) == (
        at("18:00", WEDNESDAY), at("19:00", WEDNESDAY)
    )  # fmt: skip
    assert {tuesday.reason, wednesday.reason} == {"Inter-college practice"}


async def test_a_start_only_series_edit_keeps_each_rows_own_end(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, [court], admin, [TUESDAY, WEDNESDAY])
    tuesday, wednesday = await _blocks(db_session)
    client = client_as(admin)
    await client.patch(f"{PATH}/{wednesday.id}", json={"end_time": "19:00", "confirm": True})
    resp = await client.patch(
        f"{PATH}/{tuesday.id}", params={"scope": "series"},
        json={"start_time": "15:00", "confirm": True},
    )  # fmt: skip
    assert resp.status_code == 200, resp.text
    tuesday, wednesday = await _blocks(db_session)
    assert (tuesday.start_time, tuesday.end_time) == (at("15:00"), at("17:00"))
    assert (wednesday.start_time, wednesday.end_time) == (
        at("15:00", WEDNESDAY), at("19:00", WEDNESDAY)
    )  # fmt: skip
    bad = await client.patch(
        f"{PATH}/{tuesday.id}", params={"scope": "series"},
        json={"start_time": "18:00", "confirm": True},
    )  # fmt: skip
    assert _err(bad, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "end_time"
    assert [r.start_time for r in await _blocks(db_session)] == [
        at("15:00"), at("15:00", WEDNESDAY)
    ]  # fmt: skip


async def test_a_series_edit_after_deleting_one_occurrence_leaves_that_court_and_day_alone(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Courts A and B on Tue and Wed; B on Wednesday is removed. Moving the series to 18:00 must
    not cancel the booking on B on Wednesday at 18:00: no block row covers it any more."""
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court_a, court_b = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await _series(db_session, [court_a, court_b], admin, [TUESDAY, WEDNESDAY])
    rows = await _blocks(db_session)
    b_wednesday = next(r for r in rows if r.venue_id == court_b.id and r.block_date == WEDNESDAY)
    client = client_as(admin)
    assert (await client.delete(f"{PATH}/{b_wednesday.id}")).json() == {"deleted_count": 1}
    spared = await make_booking(
        db_session, await make_student(db_session), court_b, at("18:00", WEDNESDAY)
    )
    hit = await make_booking(
        db_session, await make_student(db_session), court_a, at("18:00", WEDNESDAY)
    )
    resp = await client.patch(
        f"{PATH}/{rows[0].id}",
        params={"scope": "series"},
        json={"start_time": "18:00", "end_time": "19:00", "confirm": True},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks_updated"] == 3
    assert resp.json()["affected_bookings_count"] == 1
    assert await _status(db_session, spared) == BookingStatus.CONFIRMED
    assert await _status(db_session, hit) == BookingStatus.CANCELLED_BY_ADMIN
    assert await _count(db_session, EmailOutbox) == 1


async def test_series_scope_on_a_one_off_block_edits_just_that_block(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    other = await make_block(db_session, court, at("16:00", WEDNESDAY), at("17:00", WEDNESDAY))
    client = client_as(admin)
    resp = await client.patch(
        f"{PATH}/{block.id}", params={"scope": "series"}, json={"reason": "Mats", "confirm": True}
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks_updated"] == 1
    assert resp.json()["recurrence_group_id"] is None
    await db_session.refresh(other)
    assert other.reason == "Practice"
    resp = await client.delete(f"{PATH}/{block.id}", params={"scope": "series"})
    assert resp.json() == {"deleted_count": 1}
    assert len(await _blocks(db_session)) == 1


async def test_an_unchanged_edit_writes_no_audit_and_reports_zero(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    resp = await client_as(admin).patch(
        f"{PATH}/{block.id}",
        json={"start_time": "16:00", "end_time": "17:00", "reason": " Practice ", "confirm": True},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["blocks_updated"] == 0
    assert await _count(db_session, AuditLog) == 0


async def test_courts_and_dates_cannot_be_changed_by_an_edit(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    other = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    client = client_as(admin)
    for extra in ({"venue_ids": [other.id]}, {"block_date": "2026-12-16"}, {"confirm": "true"}):
        resp = await client.patch(f"{PATH}/{block.id}", json={"confirm": True, **extra})
        _err(resp, 422, "VALIDATION_ERROR")
    await db_session.refresh(block)
    assert (block.venue_id, block.block_date) == (court.id, TUESDAY)


async def test_moving_an_ongoing_series_row_into_the_past_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    today = date(2026, 12, 14)
    await _series(db_session, [court], admin, [today, TUESDAY], start="06:00", end="08:00")
    target = (await _blocks(db_session))[1]
    resp = await client_as(admin).patch(
        f"{PATH}/{target.id}", params={"scope": "series"},
        json={"start_time": "05:00", "end_time": "06:00", "confirm": True},
    )  # fmt: skip
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "end_time"
    assert [r.start_time for r in await _blocks(db_session)] == [at("06:00", today), at("06:00")]


async def test_deleting_twice_is_404_the_second_time(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    client = client_as(admin)
    assert (await client.delete(f"{PATH}/{block.id}")).status_code == 200
    _err(await client.delete(f"{PATH}/{block.id}"), 404, "NOT_FOUND")
    _err(
        await client.patch(f"{PATH}/{block.id}", json={"reason": "Mats", "confirm": True}),
        404,
        "NOT_FOUND",
    )


# --- Overlaps ---------------------------------------------------------------------------------


async def test_a_clash_on_one_court_of_several_writes_nothing_anywhere(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    free, taken = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await make_block(db_session, taken, at("17:00"), at("18:00"), reason="WSP")
    booking = await make_booking(db_session, await make_student(db_session), free, at("16:00"))
    resp = await client_as(admin).post(PATH, json=_body([free.id, taken.id]))
    body = _err(resp, 409, "SLOT_UNAVAILABLE")
    assert taken.name in body["message"]
    assert "WSP" in body["message"]
    assert await _count(db_session, AdminBlock) == 1
    assert await _status(db_session, booking) == BookingStatus.CONFIRMED
    assert await _count(db_session, EmailOutbox) == 0


async def test_the_same_time_on_another_court_is_not_a_clash(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    one, two = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await make_block(db_session, one, at("16:00"), at("17:30"))
    assert (await client_as(admin).post(PATH, json=_body([two.id]))).status_code == 201


async def test_a_retired_court_and_a_closed_sport_can_still_be_blocked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    closed_sport = await make_sport(db_session, is_active=False)
    on_closed_sport = await make_venue(db_session, closed_sport)
    retired = await make_venue(db_session, is_active=False)
    client = client_as(admin)
    resp = await client.post(PATH, json=_body([on_closed_sport.id, retired.id]))
    assert resp.status_code == 201, resp.text
    listed = (await client.get(PATH)).json()["items"]
    assert {i["venue_id"] for i in listed} == {on_closed_sport.id, retired.id}


# --- What students see ------------------------------------------------------------------------


async def test_students_see_the_saved_block_as_blocked_with_its_reason(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    resp = await client_as(admin).post(
        PATH,
        json=_body([court.id], start_time="16:00", end_time="18:00", dates=["2026-12-14"],
                   reason="Net\nrepairs"),
    )  # fmt: skip
    assert resp.status_code == 201, resp.text
    student = client_as(await make_student(db_session))
    grid = (await student.get(SLOTS, params={"sport_id": court.sport_id})).json()
    slots = next(v for v in grid["venues"] if v["venue_id"] == court.id)["slots"]
    blocked = [s for s in slots if s["state"] == "blocked"]
    assert [s["start"][11:16] for s in blocked] == ["16:00", "17:00"]
    assert {s["block_reason"] for s in blocked} == {"Net repairs"}


# --- Roles, CSRF, signed out ------------------------------------------------------------------


async def test_signed_out_callers_get_401_on_every_route(
    db_session: AsyncSession, client: httpx.AsyncClient
) -> None:
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    for method, url, body in (
        ("GET", PATH, None),
        ("POST", PATH, _body([court.id])),
        ("PATCH", f"{PATH}/{block.id}", {"reason": "x", "confirm": True}),
        ("DELETE", f"{PATH}/{block.id}", None),
    ):
        resp = await client.request(method, url, json=body)
        assert resp.status_code in (401, 403), (method, resp.text)
    assert await _count(db_session, AdminBlock) == 1
    await db_session.refresh(block)
    assert block.reason == "Practice"


async def test_reception_admin_can_edit_and_delete_and_view_only_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    view_only = client_as(await make_staff(db_session, role=Role.VIEW_ONLY))
    _err(await view_only.delete(f"{PATH}/{block.id}"), 403, "FORBIDDEN_ROLE")
    reception_admin = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    reception = client_as(reception_admin)
    resp = await reception.patch(f"{PATH}/{block.id}", json={"reason": "Mats", "confirm": True})
    assert resp.status_code == 200, resp.text
    assert (await reception.delete(f"{PATH}/{block.id}")).status_code == 200
    actors = (await db_session.scalars(select(AuditLog.actor_id))).all()
    assert actors == [reception_admin.id, reception_admin.id]


async def test_a_staff_member_removed_to_student_loses_access_at_once(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)
    staff = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    client = client_as(staff)
    assert (await client.get(PATH)).status_code == 200
    staff.role = Role.STUDENT
    staff.verification_status = VerificationStatus.PENDING
    await db_session.flush()
    _err(await client.post(PATH, json=_body([court.id])), 403, "FORBIDDEN")
    assert await _count(db_session, AdminBlock) == 0


async def test_csrf_from_another_origin_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)
    client = client_as(await make_staff(db_session))
    client.headers["Origin"] = "https://evil.example"
    _err(await client.post(PATH, json=_body([court.id])), 403, "CSRF_FAILED")
    assert await _count(db_session, AdminBlock) == 0


async def test_a_block_cancels_only_confirmed_future_bookings(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    today = date(2026, 12, 14)
    student = await make_student(db_session)
    ended = await make_booking(db_session, student, court, at("05:00", today))
    no_show = await make_booking(
        db_session, await make_student(db_session), court, at("06:00", today),
        status=BookingStatus.NO_SHOW,
    )  # fmt: skip
    self_cancelled = await make_booking(
        db_session, await make_student(db_session), court, at("08:00", today),
        status=BookingStatus.CANCELLED_BY_USER,
    )  # fmt: skip
    resp = await client_as(admin).post(
        PATH, json=_body([court.id], start_time="05:00", end_time="09:00", dates=["2026-12-14"])
    )
    assert resp.status_code == 201, resp.text
    assert resp.json()["affected_bookings_count"] == 0
    assert await _status(db_session, ended) == BookingStatus.CONFIRMED
    assert await _status(db_session, no_show) == BookingStatus.NO_SHOW
    assert await _status(db_session, self_cancelled) == BookingStatus.CANCELLED_BY_USER
    assert await db_session.get(Sport, court.sport_id) is not None
