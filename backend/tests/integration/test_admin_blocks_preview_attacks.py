"""Attacks on the block clash preview (#65), kept as regression tests.

The preview must list exactly the bookings the save then cancels: for a create, a single edit, a
series edit, a series edit after one occurrence was deleted, and a series whose rows have
different times. Also: Reception admins see names (F21/H21), View only and students don't, the
same 400s as a save (H22 reasons, repeated scope), and no student name reaches the logs. The clock
is frozen at Monday 14 Dec 2026, 07:00 IST.
"""

import logging
import uuid
from datetime import date, datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AdminBlock, AuditLog, Booking, EmailOutbox, User, Venue
from app.models.enums import BookingStatus, Role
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
PREVIEW = f"{PATH}/preview"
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


async def _row_counts(db: AsyncSession) -> list[int]:
    return [await _count(db, m) for m in (AdminBlock, Booking, EmailOutbox, AuditLog)]


async def _blocks(db: AsyncSession) -> list[AdminBlock]:
    stmt = select(AdminBlock).order_by(AdminBlock.block_date, AdminBlock.venue_id)
    return list((await db.scalars(stmt.execution_options(populate_existing=True))).all())


async def _cancelled_ids(db: AsyncSession) -> set[str]:
    stmt = select(Booking.id).where(Booking.status == BookingStatus.CANCELLED_BY_ADMIN)
    return {str(i) for i in (await db.scalars(stmt.execution_options(populate_existing=True)))}


def _err(resp: httpx.Response, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


async def _series(
    db: AsyncSession, courts: list[Venue], admin: User, days: list[date]
) -> uuid.UUID:
    group = uuid.uuid4()
    for day in days:
        for court in courts:
            await make_block(
                db, court, at("16:00", day), at("17:00", day),
                recurrence_group_id=group, created_by=admin,
            )  # fmt: skip
    return group


async def _book(db: AsyncSession, court: Venue, start: datetime, **fields: Any) -> Booking:
    return await make_booking(db, await make_student(db), court, start, **fields)


def _assert_agrees(preview: dict[str, Any], saved: dict[str, Any], cancelled: set[str]) -> None:
    """The preview listed exactly what the save cancelled, with the same counts."""
    assert {b["booking_id"] for b in preview["bookings"]} == cancelled
    assert preview["affected_bookings_count"] == saved["affected_bookings_count"] == len(cancelled)
    assert preview["affected_students_count"] == saved["affected_students_count"]
    assert preview["affected_dates"] == saved["affected_dates"]


# --- The preview equals what the save cancels -------------------------------------------------


async def test_create_preview_equals_what_the_create_cancels(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court_a, court_b = await make_venue(db_session, sport), await make_venue(db_session, sport)
    elsewhere = await make_venue(db_session, sport)
    await _book(db_session, court_a, at("16:00"))
    await _book(db_session, court_b, at("17:00", WEDNESDAY))
    await _book(db_session, court_a, at("17:30"))  # touches the end: not cancelled
    await _book(db_session, court_b, at("16:00"), status=BookingStatus.NO_SHOW)
    await _book(db_session, elsewhere, at("16:00"))
    rec = {"weekdays": [1, 2], "from_date": "2026-12-15", "to_date": "2026-12-16"}
    body = _body([court_a.id, court_b.id], dates=None, recurrence=rec)
    client = client_as(admin)
    preview = (await client.post(PREVIEW, json=body)).json()
    assert preview["affected_bookings_count"] == 2
    saved = await client.post(PATH, json=body)
    assert saved.status_code == 201, saved.text
    _assert_agrees(preview, saved.json(), await _cancelled_ids(db_session))


async def test_single_edit_preview_equals_what_the_edit_cancels(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, [court], admin, [TUESDAY, WEDNESDAY])
    tuesday = (await _blocks(db_session))[0]
    await _book(db_session, court, at("18:00"))
    await _book(db_session, court, at("18:00", WEDNESDAY))  # another occurrence: untouched
    client = client_as(admin)
    body = {"start_time": "18:00", "end_time": "19:00"}
    preview = (await client.patch(f"{PATH}/{tuesday.id}", json=body)).json()
    saved = await client.patch(f"{PATH}/{tuesday.id}", json={**body, "confirm": True})
    assert saved.status_code == 200, saved.text
    _assert_agrees(preview, saved.json(), await _cancelled_ids(db_session))
    assert preview["blocks_count"] == saved.json()["blocks_updated"] == 1


async def test_series_edit_preview_equals_what_the_edit_cancels(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court_a, court_b = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await _series(db_session, [court_a, court_b], admin, [TUESDAY, WEDNESDAY])
    first = (await _blocks(db_session))[0]
    for court in (court_a, court_b):
        await _book(db_session, court, at("18:00", WEDNESDAY))
    client = client_as(admin)
    body = {"start_time": "17:30", "end_time": "19:00"}
    url = f"{PATH}/{first.id}?scope=series"
    preview = (await client.patch(url, json=body)).json()
    saved = await client.patch(url, json={**body, "confirm": True})
    assert saved.status_code == 200, saved.text
    _assert_agrees(preview, saved.json(), await _cancelled_ids(db_session))
    assert preview["blocks_count"] == saved.json()["blocks_updated"] == 4


async def test_series_edit_preview_after_a_deleted_occurrence_leaves_that_court_and_day_out(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Courts A and B on Tue and Wed; B on Wednesday was removed. Moving the series to 18:00
    cancels A's Wednesday 18:00 booking but not B's, so the preview lists only A's."""
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court_a, court_b = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await _series(db_session, [court_a, court_b], admin, [TUESDAY, WEDNESDAY])
    rows = await _blocks(db_session)
    b_wednesday = next(r for r in rows if r.venue_id == court_b.id and r.block_date == WEDNESDAY)
    client = client_as(admin)
    assert (await client.delete(f"{PATH}/{b_wednesday.id}")).status_code == 200
    hit = await _book(db_session, court_a, at("18:00", WEDNESDAY))
    spared = await _book(db_session, court_b, at("18:00", WEDNESDAY))
    body = {"start_time": "18:00", "end_time": "19:00"}
    url = f"{PATH}/{rows[0].id}?scope=series"
    preview = (await client.patch(url, json=body)).json()
    assert [b["booking_id"] for b in preview["bookings"]] == [str(hit.id)]
    saved = await client.patch(url, json={**body, "confirm": True})
    assert saved.status_code == 200, saved.text
    _assert_agrees(preview, saved.json(), await _cancelled_ids(db_session))
    await db_session.refresh(spared)
    assert spared.status == BookingStatus.CONFIRMED


async def test_series_preview_with_rows_at_different_times_lists_only_covered_bookings(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Court B's Tuesday row was moved to 18:00 on its own. A series rename keeps it there, so
    court A's free 18:00 slot is not under any block and is not listed or cancelled."""
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court_a, court_b = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await _series(db_session, [court_a, court_b], admin, [TUESDAY])
    a_row, b_row = await _blocks(db_session)
    client = client_as(admin)
    moved = await client.patch(
        f"{PATH}/{b_row.id}", json={"start_time": "18:00", "end_time": "19:00", "confirm": True}
    )
    assert moved.status_code == 200, moved.text
    free = await _book(db_session, court_a, at("18:00"))
    url = f"{PATH}/{a_row.id}?scope=series"
    preview = (await client.patch(url, json={"reason": "Inter-college practice"})).json()
    assert preview["bookings"] == []
    assert preview["blocks_count"] == 2
    saved = await client.patch(url, json={"reason": "Inter-college practice", "confirm": True})
    _assert_agrees(preview, saved.json(), await _cancelled_ids(db_session))
    await db_session.refresh(free)
    assert free.status == BookingStatus.CONFIRMED


async def test_an_unchanged_edit_previews_nothing_and_saves_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    client = client_as(admin)
    body = {"start_time": "16:00", "reason": " Practice\n"}
    preview = (await client.patch(f"{PATH}/{block.id}", json=body)).json()
    assert (preview["blocks_count"], preview["dates"]) == (0, [])
    saved = (await client.patch(f"{PATH}/{block.id}", json={**body, "confirm": True})).json()
    assert saved["blocks_updated"] == 0
    assert await _count(db_session, AuditLog) == 0


# --- Validation like a save -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("override", "field"),
    [
        ({"reason": "\u200b\u202e"}, "reason"),
        ({"reason": "x" * 121}, "reason"),
        ({"start_time": "16:05"}, "start_time"),
        ({"dates": ["2026-12-13"]}, "dates"),
    ],
)
async def test_create_preview_refuses_what_create_refuses(
    db_session: AsyncSession, client_as: ClientAs, override: dict[str, Any], field: str
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    client = client_as(admin)
    body = _body([court.id], **override)
    preview = _err(await client.post(PREVIEW, json=body), 400, "INVALID_BLOCK_RANGE")
    saved = _err(await client.post(PATH, json=body), 400, "INVALID_BLOCK_RANGE")
    assert preview["details"] == saved["details"] == {"field": field}


async def test_the_edit_preview_refuses_a_repeated_scope_and_an_ended_block(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    ended = await make_block(
        db_session, court, at("05:00", date(2026, 12, 14)), at("06:00", date(2026, 12, 14))
    )
    client = client_as(admin)
    url = f"{PATH}/{block.id}?scope=single&scope=series"
    _err(await client.patch(url, json={"end_time": "18:00"}), 422, "VALIDATION_ERROR")
    _err(await client.patch(f"{PATH}/{ended.id}", json={}), 400, "INVALID_BLOCK_RANGE")
    bad = await client.patch(f"{PATH}/{block.id}", json={"reason": "\u200b"})
    assert _err(bad, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "reason"


async def test_wrong_types_on_the_preview_are_422(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    client = client_as(admin)
    bodies: list[object] = [
        {**_body([court.id]), "venue_ids": [True]},
        {**_body([court.id]), "x": 1},
        [],
    ]
    for body in bodies:
        _err(await client.post(PREVIEW, json=body), 422, "VALIDATION_ERROR")


# --- Roles, names, logs -----------------------------------------------------------------------


async def test_reception_admins_see_affected_students_names(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session, full_name="Aarav Patel")
    await make_booking(db_session, student, court, at("16:00"))
    reception = client_as(await make_staff(db_session, role=Role.RECEPTION_ADMIN))
    resp = await reception.post(PREVIEW, json=_body([court.id]))
    assert resp.status_code == 200, resp.text
    (booking,) = resp.json()["bookings"]
    assert (booking["student_name"], booking["student_short_name"]) == ("Aarav Patel", "Aarav P.")
    assert student.email not in resp.text
    block = await make_block(db_session, court, at("18:00"), at("19:00"))
    edit = await reception.patch(f"{PATH}/{block.id}", json={"start_time": "16:00"})
    assert edit.json()["bookings"][0]["student_name"] == "Aarav Patel"


async def test_view_only_students_and_signed_out_callers_get_no_preview(
    db_session: AsyncSession, client_as: ClientAs, client: httpx.AsyncClient
) -> None:
    court = await make_venue(db_session)
    await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    block = await make_block(db_session, court, at("18:00"), at("19:00"))
    view_only = client_as(await make_staff(db_session, role=Role.VIEW_ONLY))
    student = client_as(await make_student(db_session))
    for caller, code in ((view_only, "FORBIDDEN_ROLE"), (student, "FORBIDDEN")):
        _err(await caller.post(PREVIEW, json=_body([court.id])), 403, code)
        _err(await caller.patch(f"{PATH}/{block.id}", json={"start_time": "16:00"}), 403, code)
    anonymous = await client.post(PREVIEW, json=_body([court.id]))
    assert anonymous.status_code in (401, 403)
    assert "student" not in anonymous.text.lower()
    reception = client_as(await make_staff(db_session, role=Role.RECEPTION_ADMIN))
    del reception.headers["X-CSRF-Token"]
    _err(await reception.post(PREVIEW, json=_body([court.id])), 403, "CSRF_FAILED")


async def test_no_student_name_reaches_the_logs(
    db_session: AsyncSession, client_as: ClientAs, caplog: pytest.LogCaptureFixture
) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session, full_name="Zoravar Unlikelyname")
    await make_booking(db_session, student, court, at("16:00"))
    admin = client_as(await make_staff(db_session))
    with caplog.at_level(logging.DEBUG):
        resp = await admin.post(PREVIEW, json=_body([court.id]))
    assert resp.status_code == 200
    assert "Unlikelyname" not in caplog.text
    assert student.email not in caplog.text


@pytest.mark.parametrize(
    ("full_name", "short"),
    [
        ("Aarav Patel", "Aarav P."),
        ("Neha", "Neha"),
        ("  Kabir   Singh  Mehta ", "Kabir M."),
        (None, "Student"),
        ("   ", "Student"),
    ],
)
async def test_short_names(
    db_session: AsyncSession, client_as: ClientAs, full_name: str | None, short: str
) -> None:
    court = await make_venue(db_session)
    await make_booking(db_session, await make_student(db_session, full_name=full_name), court,
                       at("16:00"))  # fmt: skip
    admin = client_as(await make_staff(db_session))
    (booking,) = (await admin.post(PREVIEW, json=_body([court.id]))).json()["bookings"]
    assert booking["student_short_name"] == short
    assert booking["student_name"] == ((full_name or "").strip() or "Student")
