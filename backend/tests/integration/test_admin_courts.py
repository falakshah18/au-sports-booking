"""``/api/v1/admin/sports`` and ``/api/v1/admin/venues`` (#66): sports and courts CRUD.

Clock: Monday 2026-12-14 07:00 IST (default hours 08:00-20:00, 60-minute slots).
"""

from datetime import datetime
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import AuditAction, BookingStatus, EmailTemplate, Role
from app.services.quota import load_day_usage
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
VENUES = "/api/v1/admin/venues"
SLOTS = "/api/v1/slots"
NOW = "2026-12-14T07:00:00+05:30"
SPORT_INACTIVE_MESSAGE = (
    "This sport is closed. Open the sport first, then add or reopen its courts."
)


def at(hour: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, hour, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _audits(db: AsyncSession) -> list[AuditLog]:
    stmt = select(AuditLog).order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
    return list((await db.scalars(stmt)).all())


async def _count(db: AsyncSession, model: type[Any]) -> int:
    return (await db.scalar(select(func.count()).select_from(model))) or 0


def _error(resp: Any, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


async def _slot(client: Any, venue: Venue, hour: int) -> dict[str, Any] | None:
    """The 1-hour slot at ``hour`` of the court in ``GET /slots``, or ``None`` if not listed."""
    resp = await client.get(SLOTS, params={"sport_id": venue.sport_id, "date": "2026-12-14"})
    if resp.status_code != 200:
        return None
    court = next((v for v in resp.json()["venues"] if v["venue_id"] == venue.id), None)
    if court is None:
        return None
    prefix = f"2026-12-14T{hour:02d}:00:00"
    return next(dict(s) for s in court["slots"] if s["start"].startswith(prefix))


# --- GET /admin/sports ---------------------------------------------------------------------------


async def test_lists_every_sport_with_every_court_and_upcoming_counts(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    tennis = await make_sport(db_session, name="Tennis", slot_duration_override=45)
    badminton = await make_sport(db_session, name="Badminton", daily_quota_override=2)
    chess = await make_sport(db_session, name="Chess", is_active=False)
    court1 = await make_venue(db_session, badminton, name="Court 1", capacity=4)
    court2 = await make_venue(db_session, badminton, name="Court 2", capacity=1, is_active=False)
    student = await make_student(db_session)
    other = await make_student(db_session)
    await make_booking(db_session, student, court1, at(10))
    await make_booking(db_session, other, court1, at(11))
    await make_booking(db_session, other, court1, at(12), status=BookingStatus.CANCELLED_BY_USER)
    await make_booking(db_session, student, court1, at(5))  # ended two hours ago
    await make_booking(db_session, student, court1, at(9), status=BookingStatus.NO_SHOW)

    resp = await client_as(admin).get(SPORTS)

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json() == [
        {
            "id": badminton.id,
            "name": "Badminton",
            "is_active": True,
            "daily_quota_override": 2,
            "slot_duration_override": None,
            "venues": [
                {
                    "id": court1.id,
                    "sport_id": badminton.id,
                    "name": "Court 1",
                    "capacity": 4,
                    "is_active": True,
                    "upcoming_bookings_count": 2,
                },
                {
                    "id": court2.id,
                    "sport_id": badminton.id,
                    "name": "Court 2",
                    "capacity": 1,
                    "is_active": False,
                    "upcoming_bookings_count": 0,
                },
            ],
        },
        {
            "id": chess.id,
            "name": "Chess",
            "is_active": False,
            "daily_quota_override": None,
            "slot_duration_override": None,
            "venues": [],
        },
        {
            "id": tennis.id,
            "name": "Tennis",
            "is_active": True,
            "daily_quota_override": None,
            "slot_duration_override": 45,
            "venues": [],
        },
    ]


# --- POST /admin/sports --------------------------------------------------------------------------


async def test_add_sport_trims_the_name_and_audits(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(
        SPORTS, json={"name": "  Squash  ", "daily_quota_override": 3, "slot_duration_override": 45}
    )

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body == {
        "id": body["id"],
        "name": "Squash",
        "is_active": True,
        "daily_quota_override": 3,
        "slot_duration_override": 45,
        "venues": [],
    }
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.SPORT_CREATED
    assert audit.target_type == "sport"
    assert audit.target_id == str(body["id"])
    assert audit.actor_id == admin.id
    assert audit.details["after"] == {
        "name": "Squash",
        "daily_quota_override": 3,
        "slot_duration_override": 45,
        "is_active": True,
    }


async def test_add_sport_with_a_name_in_another_case_is_a_duplicate(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    await make_sport(db_session, name="Badminton")

    resp = await client_as(admin).post(SPORTS, json={"name": " BADMINTON "})

    _error(resp, 409, "DUPLICATE_RESOURCE")
    assert await _count(db_session, Sport) == 1
    assert await _audits(db_session) == []


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 51},
        {"name": "Squash", "daily_quota_override": 0},
        {"name": "Squash", "daily_quota_override": 21},
        {"name": "Squash", "daily_quota_override": True},
        {"name": "Squash", "slot_duration_override": 10},
        {"name": "Squash", "slot_duration_override": 245},
        {"name": "Squash", "slot_duration_override": 17},
        {"name": "Squash", "is_active": "yes"},
        {"name": "Squash", "capacity": 2},
        {"name": 5},
        {},
    ],
)
async def test_add_sport_rejects_bad_input(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(SPORTS, json=body)

    _error(resp, 422, "VALIDATION_ERROR")
    assert await _count(db_session, Sport) == 0


async def test_add_sport_accepts_the_range_edges(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    client = client_as(await make_staff(db_session))

    low = await client.post(
        SPORTS, json={"name": "A", "daily_quota_override": 1, "slot_duration_override": 15}
    )
    high = await client.post(
        SPORTS,
        json={
            "name": "B" * 50,
            "daily_quota_override": 20,
            "slot_duration_override": 240,
            "is_active": False,
        },
    )

    assert (low.status_code, high.status_code) == (201, 201)
    assert high.json()["is_active"] is False


# --- PATCH /admin/sports/{id} --------------------------------------------------------------------


async def test_patch_sport_changes_fields_and_audits_before_and_after(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session, name="Badmintn", daily_quota_override=2)
    await make_venue(db_session, sport, name="Court 1")

    resp = await client_as(admin).patch(
        f"{SPORTS}/{sport.id}",
        json={"name": "Badminton", "daily_quota_override": None, "slot_duration_override": 90},
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["warnings"] == []
    assert body["sport"]["name"] == "Badminton"
    assert body["sport"]["daily_quota_override"] is None
    assert body["sport"]["slot_duration_override"] == 90
    assert [v["name"] for v in body["sport"]["venues"]] == ["Court 1"]
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.SPORT_UPDATED
    assert audit.details["before"] == {
        "name": "Badmintn",
        "daily_quota_override": 2,
        "slot_duration_override": None,
    }
    assert audit.details["after"] == {
        "name": "Badminton",
        "daily_quota_override": None,
        "slot_duration_override": 90,
    }
    assert "cancelled_booking_ids" not in audit.details


async def test_patch_sport_that_changes_nothing_writes_no_audit_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, name="Squash")
    client = client_as(await make_staff(db_session))

    empty = await client.patch(f"{SPORTS}/{sport.id}", json={})
    same = await client.patch(f"{SPORTS}/{sport.id}", json={"name": "Squash", "is_active": True})

    assert (empty.status_code, same.status_code) == (200, 200)
    assert same.json()["warnings"] == []
    assert await _audits(db_session) == []


async def test_patch_sport_may_change_only_the_case_of_its_own_name(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, name="squash")

    resp = await client_as(await make_staff(db_session)).patch(
        f"{SPORTS}/{sport.id}", json={"name": "Squash"}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["sport"]["name"] == "Squash"


async def test_patch_sport_to_another_sports_name_is_a_duplicate(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_sport(db_session, name="Squash")
    sport = await make_sport(db_session, name="Tennis")

    resp = await client_as(await make_staff(db_session)).patch(
        f"{SPORTS}/{sport.id}", json={"name": "squash"}
    )

    _error(resp, 409, "DUPLICATE_RESOURCE")
    assert await _audits(db_session) == []


@pytest.mark.parametrize(
    "body",
    [
        {"name": None},
        {"is_active": None},
        {"daily_quota_override": 0},
        {"slot_duration_override": 14},
        {"slot_duration_override": 62},
        {"id": 5},
    ],
)
async def test_patch_sport_rejects_bad_input(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    sport = await make_sport(db_session)

    resp = await client_as(await make_staff(db_session)).patch(f"{SPORTS}/{sport.id}", json=body)

    _error(resp, 422, "VALIDATION_ERROR")


async def test_patch_unknown_sport_is_404_and_a_huge_id_is_422(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    client = client_as(await make_staff(db_session))

    _error(await client.patch(f"{SPORTS}/987654", json={"name": "X"}), 404, "NOT_FOUND")
    _error(await client.patch(f"{SPORTS}/{2**40}", json={"name": "X"}), 422, "VALIDATION_ERROR")


async def test_changing_the_slot_length_warns_when_bookings_keep_their_times(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    await make_booking(db_session, await make_student(db_session), court, at(10))
    await make_booking(db_session, await make_student(db_session), court, at(12))
    client = client_as(await make_staff(db_session))

    changed = await client.patch(f"{SPORTS}/{sport.id}", json={"slot_duration_override": 45})
    quota = await client.patch(f"{SPORTS}/{sport.id}", json={"daily_quota_override": 3})

    assert changed.json()["warnings"] == ["2 bookings later today keep their original times."]
    assert quota.json()["warnings"] == []
    assert await _count(db_session, Booking) == 2


# --- POST /admin/venues --------------------------------------------------------------------------


async def test_add_court_defaults_to_a_whole_court_and_audits(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)

    resp = await client_as(admin).post(VENUES, json={"sport_id": sport.id, "name": " Court 1 "})

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body == {
        "id": body["id"],
        "sport_id": sport.id,
        "name": "Court 1",
        "capacity": 1,
        "is_active": True,
        "upcoming_bookings_count": 0,
    }
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.VENUE_CREATED
    assert audit.target_type == "venue"
    assert audit.target_id == str(body["id"])
    assert audit.details["after"]["capacity"] == 1
    assert audit.details["after"]["name"] == "Court 1"


async def test_add_court_with_shared_spots(db_session: AsyncSession, client_as: ClientAs) -> None:
    sport = await make_sport(db_session)

    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": sport.id, "name": "Court 2", "capacity": 4}
    )

    assert resp.status_code == 201, resp.text
    assert resp.json()["capacity"] == 4


@pytest.mark.parametrize("capacity", [0, -1, 51, 2.5, "4", True])
async def test_add_court_rejects_a_bad_capacity(
    db_session: AsyncSession, client_as: ClientAs, capacity: Any
) -> None:
    sport = await make_sport(db_session)

    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": sport.id, "name": "Court 1", "capacity": capacity}
    )

    _error(resp, 422, "VALIDATION_ERROR")
    assert await _count(db_session, Venue) == 0


async def test_add_court_capacity_edges_are_accepted(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    client = client_as(await make_staff(db_session))

    one = await client.post(VENUES, json={"sport_id": sport.id, "name": "A", "capacity": 1})
    fifty = await client.post(VENUES, json={"sport_id": sport.id, "name": "B", "capacity": 50})

    assert (one.status_code, fifty.status_code) == (201, 201)


async def test_court_names_are_unique_within_a_sport_only(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    other_sport = await make_sport(db_session)
    await make_venue(db_session, sport, name="Court 1")
    client = client_as(await make_staff(db_session))

    same = await client.post(VENUES, json={"sport_id": sport.id, "name": "court 1"})
    elsewhere = await client.post(VENUES, json={"sport_id": other_sport.id, "name": "Court 1"})

    _error(same, 409, "DUPLICATE_RESOURCE")
    assert elsewhere.status_code == 201
    assert await _count(db_session, Venue) == 2


async def test_add_court_to_an_unknown_sport_is_404(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": 987654, "name": "Court 1"}
    )

    _error(resp, 404, "NOT_FOUND")


async def test_add_court_under_an_inactive_sport_is_refused_and_nothing_changes(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, is_active=False)

    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": sport.id, "name": "Court 1"}
    )

    body = _error(resp, 409, "SPORT_INACTIVE")
    assert body["message"] == SPORT_INACTIVE_MESSAGE
    assert await _count(db_session, Venue) == 0
    assert await _audits(db_session) == []


# --- PATCH /admin/venues/{id}: rename, capacity --------------------------------------------------


async def test_rename_a_court_audits_the_name_only(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport, name="Court 1", capacity=2)
    await make_venue(db_session, sport, name="Court 2")
    client = client_as(await make_staff(db_session))

    clash = await client.patch(f"{VENUES}/{court.id}", json={"name": " court 2 "})
    ok = await client.patch(f"{VENUES}/{court.id}", json={"name": "Centre Court"})

    _error(clash, 409, "DUPLICATE_RESOURCE")
    assert ok.status_code == 200, ok.text
    assert ok.json()["venue"]["name"] == "Centre Court"
    assert ok.json()["warnings"] == []
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.VENUE_UPDATED
    assert audit.details["before"] == {"name": "Court 1"}
    assert audit.details["after"] == {"name": "Centre Court"}


async def test_patch_court_cannot_move_it_to_another_sport(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"sport_id": 1}
    )

    _error(resp, 422, "VALIDATION_ERROR")


@pytest.mark.parametrize(
    "body", [{"name": None}, {"capacity": None}, {"is_active": None}, {"capacity": 0}]
)
async def test_patch_court_rejects_bad_input(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    court = await make_venue(db_session)

    resp = await client_as(await make_staff(db_session)).patch(f"{VENUES}/{court.id}", json=body)

    _error(resp, 422, "VALIDATION_ERROR")


async def test_patch_unknown_court_is_404(db_session: AsyncSession, client_as: ClientAs) -> None:
    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/987654", json={"name": "X"}
    )

    _error(resp, 404, "NOT_FOUND")


async def test_lowering_the_capacity_warns_and_keeps_every_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    court = await make_venue(db_session, capacity=4)
    students = [await make_student(db_session) for _ in range(3)]
    for student in students:
        await make_booking(db_session, student, court, at(10))
    await make_booking(db_session, students[0], court, at(12))

    resp = await client_as(admin).patch(f"{VENUES}/{court.id}", json={"capacity": 2})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["venue"]["capacity"] == 2
    assert body["venue"]["upcoming_bookings_count"] == 4
    assert body["warnings"] == [
        "1 upcoming game already has more players than the new limit. "
        "It keeps its spots and shows Full."
    ]
    confirmed = await db_session.scalar(
        select(func.count()).select_from(Booking).where(Booking.status == BookingStatus.CONFIRMED)
    )
    assert confirmed == 4
    viewer = await make_student(db_session)
    slot = await _slot(client_as(viewer), court, 10)
    assert slot is not None
    assert (slot["state"], slot["spots_left"], slot["booked_count"]) == ("full", 0, 3)
    [audit] = await _audits(db_session)
    assert audit.details["before"] == {"capacity": 4}
    assert audit.details["after"] == {"capacity": 2}


async def test_lowering_the_capacity_pluralises_the_warning(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, capacity=3)
    for hour in (10, 11):
        for _ in range(2):
            await make_booking(db_session, await make_student(db_session), court, at(hour))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"capacity": 1}
    )

    assert resp.json()["warnings"] == [
        "2 upcoming games already have more players than the new limit. "
        "They keep their spots and show Full."
    ]


async def test_lowering_the_capacity_without_overfull_games_has_no_warning(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, capacity=4)
    await make_booking(db_session, await make_student(db_session), court, at(10))
    for _ in range(2):  # a crowded game that already ended
        await make_booking(db_session, await make_student(db_session), court, at(5))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"capacity": 1}
    )

    assert resp.json()["warnings"] == []


async def test_raising_the_capacity_adds_spots_at_once(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, capacity=2)
    student = await make_student(db_session)
    for _ in range(2):
        await make_booking(db_session, await make_student(db_session), court, at(10))
    before = await _slot(client_as(student), court, 10)
    assert before is not None
    assert before["spots_left"] == 0

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"capacity": 4}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["warnings"] == []
    slot = await _slot(client_as(student), court, 10)
    assert slot is not None
    assert (slot["capacity"], slot["spots_left"], slot["state"]) == (4, 2, "open")
    [audit] = await _audits(db_session)
    assert audit.details["before"] == {"capacity": 2}
    assert audit.details["after"] == {"capacity": 4}


async def test_a_court_patch_that_changes_nothing_writes_no_audit_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, name="Court 1", capacity=2)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"name": "Court 1", "capacity": 2, "is_active": True}
    )

    assert resp.status_code == 200
    assert await _audits(db_session) == []


# --- closing a court -----------------------------------------------------------------------------


async def test_closing_a_court_previews_then_cancels_every_future_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport, name="Court 2", capacity=2)
    keep = await make_venue(db_session, sport, name="Court 3", capacity=2)
    students = [await make_student(db_session) for _ in range(3)]
    # 5 future bookings held by 3 students.
    future = [
        await make_booking(db_session, students[i % 3], court, at(hour))
        for i, hour in enumerate([9, 10, 11, 12, 13])
    ]
    ended = await make_booking(db_session, students[0], court, at(5))
    elsewhere = await make_booking(db_session, students[0], keep, at(10))
    client = client_as(admin)

    preview = await client.patch(f"{VENUES}/{court.id}?preview=true", json={"is_active": False})

    assert preview.status_code == 200, preview.text
    body = preview.json()
    assert (body["affected_bookings_count"], body["affected_students_count"]) == (5, 3)
    assert len(body["bookings"]) == 5
    assert {b["venue_name"] for b in body["bookings"]} == {"Court 2"}
    assert set(body["bookings"][0]) == {
        "booking_id",
        "student_name",
        "sport_name",
        "venue_name",
        "spot_no",
        "start_time",
        "end_time",
    }
    assert await _audits(db_session) == []
    assert await _count(db_session, EmailOutbox) == 0
    await db_session.refresh(court)
    assert court.is_active is True

    resp = await client.patch(f"{VENUES}/{court.id}", json={"is_active": False})

    assert resp.status_code == 200, resp.text
    assert resp.json()["venue"]["is_active"] is False
    assert resp.json()["venue"]["upcoming_bookings_count"] == 0
    reason = "The sports office has closed Court 2 for bookings."
    for booking in future:
        await db_session.refresh(booking)
        assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
        assert booking.cancellation_reason == reason
    for untouched in (ended, elsewhere):
        await db_session.refresh(untouched)
        assert untouched.status == BookingStatus.CONFIRMED
    # Quota is restored: only the game that ended and the one on the other court still count.
    for student in students:
        usage = await load_day_usage(db_session, student, at(10).date())
        assert {b.venue_id for b in usage} <= {keep.id, court.id}
        assert all(b.id in {ended.id, elsewhere.id} for b in usage)
    outbox = list((await db_session.scalars(select(EmailOutbox))).all())
    assert len(outbox) == 3  # one per affected student
    assert {row.template for row in outbox} == {EmailTemplate.BOOKING_CANCELLED_BY_ADMIN}
    assert {row.payload["reason"] for row in outbox} == {reason}
    assert {row.payload["cause"] for row in outbox} == {"COURT_CLOSED"}
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.VENUE_UPDATED
    assert audit.details["before"] == {"is_active": True}
    assert audit.details["after"] == {"is_active": False}
    assert sorted(audit.details["cancelled_booking_ids"]) == sorted(str(b.id) for b in future)
    assert await _slot(client_as(students[1]), court, 10) is None  # gone from GET /slots
    assert await _slot(client_as(students[1]), keep, 10) is not None


async def test_closing_a_court_with_no_bookings_audits_an_empty_list_and_sends_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": False}
    )

    assert resp.status_code == 200
    [audit] = await _audits(db_session)
    assert audit.details["cancelled_booking_ids"] == []
    assert await _count(db_session, EmailOutbox) == 0


async def test_closing_a_court_cancels_a_game_in_progress(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)
    running = await make_booking(
        db_session,
        await make_student(db_session),
        court,
        datetime(2026, 12, 14, 6, 30, tzinfo=IST),
        end=datetime(2026, 12, 14, 7, 30, tzinfo=IST),
    )

    await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": False}
    )

    await db_session.refresh(running)
    assert running.status == BookingStatus.CANCELLED_BY_ADMIN


async def test_reopening_a_court_shows_it_again_and_restores_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, court, at(10))
    client = client_as(await make_staff(db_session))
    await client.patch(f"{VENUES}/{court.id}", json={"is_active": False})

    resp = await client.patch(f"{VENUES}/{court.id}", json={"is_active": True})

    assert resp.status_code == 200, resp.text
    assert resp.json()["venue"]["is_active"] is True
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
    assert await _slot(client_as(student), court, 10) is not None
    assert len(await _audits(db_session)) == 2


async def test_reopening_a_court_under_a_closed_sport_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, is_active=False)
    court = await make_venue(db_session, sport, is_active=False)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": True}
    )

    body = _error(resp, 409, "SPORT_INACTIVE")
    assert body["message"] == SPORT_INACTIVE_MESSAGE
    await db_session.refresh(court)
    assert court.is_active is False
    assert await _audits(db_session) == []


async def test_a_closed_court_under_a_closed_sport_may_still_be_renamed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, is_active=False)
    court = await make_venue(db_session, sport, is_active=False, name="Old")

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"name": "New", "capacity": 3}
    )

    assert resp.status_code == 200, resp.text


@pytest.mark.parametrize(
    "body", [{}, {"is_active": True}, {"name": "X"}, {"is_active": False, "capacity": 2}]
)
async def test_a_preview_needs_exactly_is_active_false(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    court = await make_venue(db_session)
    sport = await make_sport(db_session)
    client = client_as(await make_staff(db_session))

    on_court = await client.patch(f"{VENUES}/{court.id}?preview=true", json=body)
    on_sport = await client.patch(f"{SPORTS}/{sport.id}?preview=true", json=body)

    _error(on_court, 422, "VALIDATION_ERROR")
    _error(on_sport, 422, "VALIDATION_ERROR")


async def test_a_preview_of_an_unknown_court_or_sport_is_404(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    client = client_as(await make_staff(db_session))
    off = {"is_active": False}

    _error(await client.patch(f"{VENUES}/987654?preview=true", json=off), 404, "NOT_FOUND")
    _error(await client.patch(f"{SPORTS}/987654?preview=true", json=off), 404, "NOT_FOUND")


# --- closing a sport -----------------------------------------------------------------------------


async def test_closing_a_sport_cancels_its_bookings_on_every_court(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    other_sport = await make_sport(db_session)
    court_a = await make_venue(db_session, sport, name="Court 1")
    court_b = await make_venue(db_session, sport, name="Court 2", is_active=False)
    other_court = await make_venue(db_session, other_sport)
    s1, s2 = await make_student(db_session), await make_student(db_session)
    a = await make_booking(db_session, s1, court_a, at(10))
    b = await make_booking(db_session, s2, court_a, at(11))
    c = await make_booking(db_session, s1, court_b, at(12))
    safe = await make_booking(db_session, s1, other_court, at(10))
    client = client_as(await make_staff(db_session))

    preview = await client.patch(f"{SPORTS}/{sport.id}?preview=true", json={"is_active": False})
    assert preview.status_code == 200, preview.text
    assert preview.json()["affected_bookings_count"] == 3
    assert preview.json()["affected_students_count"] == 2
    assert await _audits(db_session) == []

    resp = await client.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    assert resp.status_code == 200, resp.text
    assert resp.json()["sport"]["is_active"] is False
    reason = "The sports office has closed Badminton for bookings."
    for booking in (a, b, c):
        await db_session.refresh(booking)
        assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
        assert booking.cancellation_reason == reason
    await db_session.refresh(safe)
    assert safe.status == BookingStatus.CONFIRMED
    outbox = list((await db_session.scalars(select(EmailOutbox))).all())
    assert len(outbox) == 2
    assert {row.payload["reason"] for row in outbox} == {reason}
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.SPORT_UPDATED
    assert audit.details["after"] == {"is_active": False}
    assert sorted(audit.details["cancelled_booking_ids"]) == sorted(str(x.id) for x in (a, b, c))
    assert await _slot(client_as(s1), court_a, 10) is None


async def test_reopening_a_sport_restores_nothing_and_courts_stay_as_they_were(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    client = client_as(await make_staff(db_session))
    await client.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    resp = await client.patch(f"{SPORTS}/{sport.id}", json={"is_active": True})

    assert resp.status_code == 200, resp.text
    assert resp.json()["sport"]["venues"][0]["is_active"] is True
    await db_session.refresh(court)
    assert court.is_active is True


# --- who may call --------------------------------------------------------------------------------


async def _every_route(client: Any, sport: Sport, court: Venue) -> list[Any]:
    return [
        await client.get(SPORTS),
        await client.post(SPORTS, json={"name": "Squash"}),
        await client.patch(f"{SPORTS}/{sport.id}", json={"name": "X"}),
        await client.patch(f"{SPORTS}/{sport.id}?preview=true", json={"is_active": False}),
        await client.post(VENUES, json={"sport_id": sport.id, "name": "Court 9"}),
        await client.patch(f"{VENUES}/{court.id}", json={"is_active": False}),
        await client.patch(f"{VENUES}/{court.id}?preview=true", json={"is_active": False}),
    ]


@pytest.mark.parametrize("role", [Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_other_staff_roles_are_refused_on_every_route(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    client = client_as(await make_staff(db_session, role=role))

    for resp in await _every_route(client, sport, court):
        _error(resp, 403, "FORBIDDEN_ROLE")

    assert await _audits(db_session) == []
    await db_session.refresh(court)
    assert court.is_active is True
    assert await _count(db_session, Sport) == 1


async def test_a_student_is_refused_on_every_route(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    student: User = await make_student(db_session)

    for resp in await _every_route(client_as(student), sport, court):
        _error(resp, 403, "FORBIDDEN")

    assert await _audits(db_session) == []


async def test_there_is_no_delete_route(db_session: AsyncSession, client_as: ClientAs) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    client = client_as(await make_staff(db_session))

    assert (await client.delete(f"{SPORTS}/{sport.id}")).status_code == 405
    assert (await client.delete(f"{VENUES}/{court.id}")).status_code == 405
