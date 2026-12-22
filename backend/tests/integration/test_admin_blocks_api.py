"""``/api/v1/admin/blocks`` (#64): create (weekly), list, edit, delete.

The clock is frozen at Monday 14 Dec 2026, 07:00 IST.
"""

import uuid
from datetime import date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AdminBlock, AuditLog, Booking, EmailOutbox
from app.models.enums import AuditAction, BookingStatus, Role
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


def _err(resp: Any, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


# --- Create ----------------------------------------------------------------------------------


async def test_weekly_series_makes_one_row_per_matching_date_in_one_group(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    recurrence = {"weekdays": [0, 2, 4], "from_date": "2026-12-15", "to_date": "2027-04-30"}
    resp = await client_as(admin).post(
        PATH, json=_body([court.id], dates=None, recurrence=recurrence)
    )
    assert resp.status_code == 201, resp.text
    out = resp.json()
    expected = [
        TUESDAY + timedelta(days=n)
        for n in range((date(2027, 4, 30) - TUESDAY).days + 1)
        if (TUESDAY + timedelta(days=n)).weekday() in (0, 2, 4)
    ]
    rows = await _blocks(db_session)
    assert [r.block_date for r in rows] == expected
    assert out["blocks_created"] == len(expected)
    assert len({r.recurrence_group_id for r in rows}) == 1
    assert str(rows[0].recurrence_group_id) == out["recurrence_group_id"]
    assert rows[0].start_time == at("16:00", expected[0])
    assert rows[0].end_time == at("17:30", expected[0])
    audit = (await db_session.scalars(select(AuditLog))).one()
    assert audit.action_type == AuditAction.BLOCK_CREATED
    assert audit.target_type == "block_series"
    assert audit.details["blocks_created"] == len(expected)
    assert audit.details["after"]["recurrence"]["weekdays"] == [0, 2, 4]
    # The label names the sport: several sports have a "Court 1", so the court name alone is not
    # enough to say which court was blocked.
    assert audit.details["target_label"].startswith(f"{sport.name} · {court.name},")


async def test_a_184_day_span_is_refused_and_183_is_allowed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    client = client_as(admin)
    too_long = {"weekdays": [0], "from_date": "2026-12-15", "to_date": "2027-06-17"}
    body = _err(
        await client.post(PATH, json=_body([court.id], dates=None, recurrence=too_long)),
        400,
        "INVALID_BLOCK_RANGE",
    )
    assert body["details"]["field"] == "recurrence.to_date"
    ok = {"weekdays": [0], "from_date": "2026-12-15", "to_date": "2027-06-16"}
    assert (
        await client.post(PATH, json=_body([court.id], dates=None, recurrence=ok))
    ).status_code == 201


async def test_weekdays_matching_no_date_are_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    rec = {"weekdays": [0], "from_date": "2026-12-15", "to_date": "2026-12-15"}
    resp = await client_as(admin).post(PATH, json=_body([court.id], dates=None, recurrence=rec))
    _err(resp, 400, "INVALID_BLOCK_RANGE")
    assert await _count(db_session, AdminBlock) == 0


@pytest.mark.parametrize(
    ("override", "field"),
    [
        ({"start_time": "16:05"}, "start_time"),
        ({"start_time": "4pm"}, "start_time"),
        ({"start_time": "18:00"}, "end_time"),
        ({"end_time": "16:00"}, "end_time"),
        ({"dates": ["2026-12-13"]}, "dates"),
        ({"dates": ["2026-12-14"], "end_time": "06:30", "start_time": "06:00"}, "dates"),
        ({"dates": []}, "dates"),
        ({"dates": ["2026-12-15", "2026-12-15"]}, "dates"),
        ({"reason": "   "}, "reason"),
        ({"reason": "x" * 121}, "reason"),
        ({"reason": "\u200b\n\u202e"}, "reason"),
        (
            {
                "dates": ["2026-12-15"],
                "recurrence": {"weekdays": [1], "from_date": "2026-12-15", "to_date": "2026-12-16"},
            },
            "dates",
        ),
        ({"dates": None}, "dates"),
    ],
)
async def test_invalid_input_is_400_with_the_field(
    db_session: AsyncSession, client_as: ClientAs, override: dict[str, Any], field: str
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    resp = await client_as(admin).post(PATH, json=_body([court.id], **override))
    assert _err(resp, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == field
    assert await _count(db_session, AdminBlock) == 0


async def test_venue_ids_are_checked(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    client = client_as(admin)
    _err(await client.post(PATH, json=_body([court.id + 999])), 404, "NOT_FOUND")
    _err(await client.post(PATH, json=_body([2**40])), 404, "NOT_FOUND")
    _err(await client.post(PATH, json=_body([])), 400, "INVALID_BLOCK_RANGE")
    _err(await client.post(PATH, json=_body([court.id, court.id])), 400, "INVALID_BLOCK_RANGE")
    rec = {"weekdays": [0, 1, 2, 3, 4, 5, 6], "from_date": "2026-12-15", "to_date": "2027-06-15"}
    many = _body([court.id + n for n in range(50)], dates=None, recurrence=rec)
    _err(await client.post(PATH, json=many), 400, "INVALID_BLOCK_RANGE")


async def test_an_inactive_court_can_be_blocked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, is_active=False)
    resp = await client_as(admin).post(PATH, json=_body([court.id]))
    assert resp.status_code == 201, resp.text
    assert resp.json()["recurrence_group_id"] is None


async def test_create_cancels_three_bookings_emails_each_student_and_audits_once(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, capacity=4)
    students = [await make_student(db_session) for _ in range(3)]
    bookings = [await make_booking(db_session, s, court, at("16:00")) for s in students]
    resp = await client_as(admin).post(PATH, json=_body([court.id]))
    assert resp.status_code == 201, resp.text
    out = resp.json()
    assert out["affected_bookings_count"] == 3
    assert out["affected_students_count"] == 3
    assert out["affected_dates"] == ["2026-12-15"]
    for booking in bookings:
        await db_session.refresh(booking)
        assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
        assert booking.cancellation_reason == "Team training"
    assert await _count(db_session, EmailOutbox) == 3
    audit = (await db_session.scalars(select(AuditLog))).one()
    assert audit.target_type == "admin_block"
    assert sorted(audit.details["cancelled_booking_ids"]) == sorted(str(b.id) for b in bookings)
    assert audit.details["affected_students_count"] == 3
    listing = (await client_as(admin).get(PATH)).json()["items"]
    assert listing[0]["students_notified"] == 3


async def test_a_block_overlapping_another_is_409_and_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await make_block(db_session, court, at("17:00"), at("18:00"))
    booking = await make_booking(db_session, await make_student(db_session), court, at("16:00"))
    resp = await client_as(admin).post(PATH, json=_body([court.id]))
    body = _err(resp, 409, "SLOT_UNAVAILABLE")
    assert "17:00" in body["message"]
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await _count(db_session, AdminBlock) == 1
    assert await _count(db_session, EmailOutbox) == 0
    assert await _count(db_session, AuditLog) == 0


async def test_touching_blocks_are_allowed(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await make_block(db_session, court, at("17:30"), at("18:30"))
    resp = await client_as(admin).post(PATH, json=_body([court.id]))
    assert resp.status_code == 201, resp.text


# --- List ------------------------------------------------------------------------------------


async def test_list_shows_series_and_hides_ended_blocks(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, full_name="Sonia Mehta")
    court = await make_venue(db_session)
    group = uuid.uuid4()
    old = date(2026, 12, 8)
    for day in (old, TUESDAY, date(2026, 12, 22)):
        await make_block(
            db_session, court, at("16:00", day), at("17:00", day),
            recurrence_group_id=group, created_by=admin,
        )  # fmt: skip
    client = client_as(admin)
    items = (await client.get(PATH)).json()["items"]
    assert [i["block_date"] for i in items] == ["2026-12-15", "2026-12-22"]
    first = items[0]
    assert first["series"] == {
        "weekdays": [1],
        "first_date": "2026-12-08",
        "last_date": "2026-12-22",
        "remaining": 2,
    }
    assert first["created_by_name"] == "Sonia Mehta"
    assert first["start_time"] == "2026-12-15T16:00:00+05:30"
    assert first["venue_name"] == court.name
    wide = (await client.get(PATH, params={"from_date": "2026-12-01"})).json()["items"]
    assert len(wide) == 3
    capped = (await client.get(PATH, params={"to_date": "2026-12-15"})).json()["items"]
    assert len(capped) == 1
    other = (await client.get(PATH, params={"venue_id": court.id + 1})).json()["items"]
    assert other == []


# --- Edit ------------------------------------------------------------------------------------


async def _series(db: AsyncSession, court: Any, admin: Any, days: list[date]) -> uuid.UUID:
    group = uuid.uuid4()
    for day in days:
        await make_block(
            db, court, at("16:00", day), at("17:00", day),
            recurrence_group_id=group, created_by=admin,
        )  # fmt: skip
    return group


async def test_series_edit_shifts_every_future_row_by_30_minutes(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    past = date(2026, 12, 8)
    days = [past, TUESDAY, date(2026, 12, 22), date(2026, 12, 29)]
    await _series(db_session, court, admin, days)
    victim = await make_booking(
        db_session, await make_student(db_session), court, at("17:00", days[2])
    )
    target = next(r for r in await _blocks(db_session) if r.block_date == TUESDAY)
    resp = await client_as(admin).patch(
        f"{PATH}/{target.id}",
        params={"scope": "series"},
        json={"start_time": "16:30", "end_time": "17:30", "confirm": True},
    )
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["blocks_updated"] == 3
    assert out["affected_bookings_count"] == 1
    rows = await _blocks(db_session)
    by_date = {r.block_date: r for r in rows}
    assert by_date[past].start_time == at("16:00", past)
    for day in days[1:]:
        assert by_date[day].start_time == at("16:30", day)
        assert by_date[day].end_time == at("17:30", day)
    await db_session.refresh(victim)
    assert victim.status == BookingStatus.CANCELLED_BY_ADMIN
    audit = (await db_session.scalars(select(AuditLog))).one()
    assert audit.action_type == AuditAction.BLOCK_UPDATED
    assert audit.details["before"] == {"start_time": "16:00", "end_time": "17:00"}
    assert audit.details["after"] == {"start_time": "16:30", "end_time": "17:30"}


async def test_single_edit_touches_one_row(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, court, admin, [TUESDAY, date(2026, 12, 22)])
    target = (await _blocks(db_session))[0]
    resp = await client_as(admin).patch(
        f"{PATH}/{target.id}", json={"reason": "Repairs", "confirm": True}
    )
    assert resp.status_code == 200, resp.text
    rows = await _blocks(db_session)
    assert [r.reason for r in rows] == ["Repairs", "Practice"]
    assert rows[0].recurrence_group_id == rows[1].recurrence_group_id


async def test_editing_into_another_block_is_409(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    first = await make_block(db_session, court, at("16:00"), at("17:00"))
    await make_block(db_session, court, at("17:00"), at("18:00"))
    resp = await client_as(admin).patch(
        f"{PATH}/{first.id}", json={"end_time": "17:30", "confirm": True}
    )
    _err(resp, 409, "SLOT_UNAVAILABLE")
    await db_session.refresh(first)
    assert first.end_time == at("17:00")
    assert await _count(db_session, AuditLog) == 0


async def test_series_edit_clashing_with_an_outside_block_is_409_and_atomic(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, court, admin, [TUESDAY, date(2026, 12, 22)])
    await make_block(
        db_session, court, at("17:00", date(2026, 12, 22)), at("18:00", date(2026, 12, 22))
    )
    target = (await _blocks(db_session))[0]
    resp = await client_as(admin).patch(
        f"{PATH}/{target.id}",
        params={"scope": "series"},
        json={"end_time": "17:30", "confirm": True},
    )
    _err(resp, 409, "SLOT_UNAVAILABLE")
    assert {r.end_time.astimezone(IST).hour for r in await _blocks(db_session)} == {17, 18}


async def test_edit_validation_and_ended_blocks(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    ended = await make_block(
        db_session, court, at("05:00", date(2026, 12, 14)), at("06:00", date(2026, 12, 14))
    )
    client = client_as(admin)
    bad = await client.patch(f"{PATH}/{block.id}", json={"start_time": "16:05", "confirm": True})
    assert _err(bad, 400, "INVALID_BLOCK_RANGE")["details"]["field"] == "start_time"
    _err(
        await client.patch(f"{PATH}/{block.id}", json={"start_time": "17:00", "confirm": True}),
        400,
        "INVALID_BLOCK_RANGE",
    )
    _err(
        await client.patch(f"{PATH}/{ended.id}", json={"reason": "x", "confirm": True}),
        400,
        "INVALID_BLOCK_RANGE",
    )
    _err(
        await client.patch(f"{PATH}/{uuid.uuid4()}", json={"reason": "x", "confirm": True}),
        404,
        "NOT_FOUND",
    )


# --- Delete ----------------------------------------------------------------------------------


async def test_series_delete_removes_only_future_rows_and_keeps_cancellations(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    past = date(2026, 12, 8)
    await _series(db_session, court, admin, [past, TUESDAY, date(2026, 12, 22)])
    cancelled = await make_booking(
        db_session, await make_student(db_session), court, at("16:00"),
        status=BookingStatus.CANCELLED_BY_ADMIN,
    )  # fmt: skip
    target = next(r for r in await _blocks(db_session) if r.block_date == TUESDAY)
    resp = await client_as(admin).delete(f"{PATH}/{target.id}", params={"scope": "series"})
    assert resp.status_code == 200, resp.text
    assert resp.json() == {"deleted_count": 2}
    assert [r.block_date for r in await _blocks(db_session)] == [past]
    await db_session.refresh(cancelled)
    assert cancelled.status == BookingStatus.CANCELLED_BY_ADMIN
    audit = (await db_session.scalars(select(AuditLog))).one()
    assert audit.action_type == AuditAction.BLOCK_DELETED
    assert len(audit.details["before"]["blocks"]) == 2
    assert audit.details["target_label"]


async def test_single_delete_and_refusals(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    await _series(db_session, court, admin, [TUESDAY, date(2026, 12, 22)])
    ended = await make_block(
        db_session, court, at("05:00", date(2026, 12, 14)), at("06:00", date(2026, 12, 14))
    )
    client = client_as(admin)
    _err(await client.delete(f"{PATH}/{ended.id}"), 400, "INVALID_BLOCK_RANGE")
    _err(await client.delete(f"{PATH}/{uuid.uuid4()}"), 404, "NOT_FOUND")
    target = next(r for r in await _blocks(db_session) if r.block_date == TUESDAY)
    resp = await client.delete(f"{PATH}/{target.id}")
    assert resp.json() == {"deleted_count": 1}
    assert len(await _blocks(db_session)) == 2


# --- Clash preview (#65) ---------------------------------------------------------------------


async def _row_counts(db: AsyncSession) -> list[int]:
    return [await _count(db, m) for m in (AdminBlock, Booking, EmailOutbox, AuditLog)]


async def test_preview_counts_students_dates_and_the_following_create_cancels_the_same(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, capacity=4)
    students = [await make_student(db_session, full_name=f"Kid{n} Patel") for n in range(5)]
    days = [TUESDAY, TUESDAY + timedelta(days=2), TUESDAY + timedelta(days=4)]
    ids = set()
    for i, student in enumerate(students):
        ids.add((await make_booking(db_session, student, court, at("16:00", days[i % 3]))).id)
    recurrence = {"weekdays": [1, 3, 5], "from_date": "2026-12-15", "to_date": "2026-12-19"}
    body = _body([court.id], dates=None, recurrence=recurrence)
    before = await _row_counts(db_session)
    resp = await client_as(admin).post(PREVIEW, json=body)
    assert resp.status_code == 200, resp.text
    out = resp.json()
    assert out["can_create"] is True and out["block_conflicts"] == []
    assert out["dates"] == ["2026-12-15", "2026-12-17", "2026-12-19"]
    assert out["blocks_count"] == 3
    assert out["affected_bookings_count"] == 5 and out["affected_students_count"] == 5
    assert out["affected_dates"] == out["dates"]
    assert out["bookings_truncated"] is False
    assert {b["booking_id"] for b in out["bookings"]} == {str(i) for i in ids}
    assert out["bookings"][0]["student_short_name"].endswith(" P.")
    assert out["bookings"][0]["start_time"].endswith("+05:30")
    assert "email" not in resp.text.lower()
    assert await _row_counts(db_session) == before
    created = await client_as(admin).post(PATH, json=body)
    assert created.json()["affected_bookings_count"] == 5


async def test_preview_without_clashes_is_zeros_and_skips_ended_and_cancelled_but_not_in_progress(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, capacity=4)
    resp = await client_as(admin).post(PREVIEW, json=_body([court.id]))
    out = resp.json()
    assert out["affected_bookings_count"] == 0 and out["bookings"] == []
    assert out["affected_dates"] == []
    student = await make_student(db_session)
    await make_booking(
        db_session, student, court, at("16:00"), status=BookingStatus.CANCELLED_BY_ADMIN
    )
    await make_booking(db_session, student, court, at("16:00", date(2026, 12, 14)))
    frozen_time("2026-12-15T16:30:00+05:30")
    live = await make_booking(db_session, student, court, at("16:00"))
    body = _body([court.id], start_time="16:00", end_time="17:00")
    out = (await client_as(admin).post(PREVIEW, json=body)).json()
    assert [b["booking_id"] for b in out["bookings"]] == [str(live.id)]
    assert out["affected_students_count"] == 1


async def test_preview_reports_an_overlapping_block_as_200_and_validates_like_create(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, name="Court 9")
    await make_block(db_session, court, at("17:00"), at("18:00"))
    client = client_as(admin)
    out = (await client.post(PREVIEW, json=_body([court.id]))).json()
    assert out["can_create"] is False
    (clash,) = out["block_conflicts"]
    assert clash["venue_name"] == "Court 9" and clash["block_date"] == "2026-12-15"
    assert clash["start_time"].startswith("2026-12-15T17:00")
    assert await _count(db_session, AdminBlock) == 1
    _err(
        await client.post(PREVIEW, json=_body([court.id], start_time="bad")),
        400,
        "INVALID_BLOCK_RANGE",
    )
    _err(await client.post(PREVIEW, json=_body([court.id + 99])), 404, "NOT_FOUND")


async def test_preview_caps_the_list_but_keeps_exact_counts(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, capacity=201)
    for n in range(201):
        student = await make_student(db_session)
        await make_booking(db_session, student, court, at("16:00"), spot_no=n + 1)
    out = (await client_as(admin).post(PREVIEW, json=_body([court.id]))).json()
    assert out["affected_bookings_count"] == 201 and out["affected_students_count"] == 201
    assert len(out["bookings"]) == 200 and out["bookings_truncated"] is True


async def test_edit_preview_shows_new_intervals_ignores_own_rows_and_writes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, capacity=4)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    booking = await make_booking(db_session, await make_student(db_session), court, at("17:00"))
    before = await _row_counts(db_session)
    for body in ({"end_time": "18:00"}, {"end_time": "18:00", "confirm": False}):
        resp = await client_as(admin).patch(f"{PATH}/{block.id}", json=body)
        assert resp.status_code == 200, resp.text
        out = resp.json()
        assert out["can_update"] is True and out["block_conflicts"] == []
        assert out["blocks_count"] == 1 and out["dates"] == ["2026-12-15"]
        assert out["affected_bookings_count"] == 1 and out["affected_students_count"] == 1
        assert out["bookings"][0]["booking_id"] == str(booking.id)
    unchanged = (await client_as(admin).patch(f"{PATH}/{block.id}", json={})).json()
    assert unchanged["blocks_count"] == 0 and unchanged["affected_bookings_count"] == 0
    assert await _row_counts(db_session) == before
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    applied = await client_as(admin).patch(
        f"{PATH}/{block.id}", json={"end_time": "18:00", "confirm": True}
    )
    assert applied.json()["affected_bookings_count"] == 1


async def test_edit_preview_reports_clashes_and_series_scope(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    group = uuid.uuid4()
    first = await make_block(db_session, court, at("16:00"), at("17:00"), recurrence_group_id=group)
    second_day = TUESDAY + timedelta(days=1)
    await make_block(
        db_session,
        court,
        at("16:00", second_day),
        at("17:00", second_day),
        recurrence_group_id=group,
    )
    await make_block(db_session, court, at("17:30", second_day), at("18:30", second_day))
    client = client_as(admin)
    single = (await client.patch(f"{PATH}/{first.id}", json={"end_time": "18:00"})).json()
    assert single["can_update"] is True and single["blocks_count"] == 1
    series = (
        await client.patch(f"{PATH}/{first.id}?scope=series", json={"end_time": "18:00"})
    ).json()
    assert series["can_update"] is False and series["blocks_count"] == 2
    assert [c["block_date"] for c in series["block_conflicts"]] == [second_day.isoformat()]
    assert await _count(db_session, AdminBlock) == 3
    _err(
        await client.patch(f"{PATH}/{first.id}", json={"end_time": "x"}), 400, "INVALID_BLOCK_RANGE"
    )
    _err(await client.patch(f"{PATH}/{uuid.uuid4()}", json={}), 404, "NOT_FOUND")


# --- Roles and CSRF --------------------------------------------------------------------------


async def test_role_matrix_and_csrf(db_session: AsyncSession, client_as: ClientAs) -> None:
    court = await make_venue(db_session)
    block = await make_block(db_session, court, at("16:00"), at("17:00"))
    calls = [
        ("GET", PATH, None),
        ("POST", PATH, _body([court.id])),
        ("POST", PREVIEW, _body([court.id])),
        ("PATCH", f"{PATH}/{block.id}", {"reason": "x", "confirm": True}),
        ("DELETE", f"{PATH}/{block.id}", None),
    ]
    student = client_as(await make_student(db_session))
    for method, url, body in calls:
        _err(await student.request(method, url, json=body), 403, "FORBIDDEN")
    # Both staff roles manage blocks (BLOCK_COURTS).
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))
    assert (await admin.get(PATH)).status_code == 200
    assert (
        await admin.post(PATH, json=_body([court.id], start_time="18:00", end_time="19:00"))
    ).status_code == 201
    super_admin = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    assert (await super_admin.get(PATH)).status_code == 200
    audit = (await db_session.scalars(select(AuditLog))).one()
    assert audit.actor_id is not None
    del admin.headers["X-CSRF-Token"]
    for method, url, body in calls[1:]:
        _err(await admin.request(method, url, json=body), 403, "CSRF_FAILED")
