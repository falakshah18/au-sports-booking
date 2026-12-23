"""``/api/v1/admin/sports``: the Super admin adds sports and sets how many whole courts each has.

ADR-014 (decision of 18 Dec 2026). Clock: Monday 2026-12-14 07:00 IST (default hours 08:00-20:00,
60-minute slots). Attacks are in ``test_admin_sports_attacks.py``.
"""

from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Sport, Venue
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
BOOK = "/api/v1/bookings"
SLOTS = "/api/v1/slots"
NOW = "2026-12-14T07:00:00+05:30"


def at(hour: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, hour, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession, client_as: ClientAs) -> httpx.AsyncClient:
    return client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))


async def _courts(db: AsyncSession, sport_id: int) -> list[tuple[str, bool, int]]:
    """``(name, is_active, capacity)`` of every court of the sport, in name order."""
    stmt = select(Venue).where(Venue.sport_id == sport_id).order_by(Venue.id)
    rows = (await db.scalars(stmt.execution_options(populate_existing=True))).all()
    return [(v.name, v.is_active, v.capacity) for v in rows]


async def _audits(db: AsyncSession) -> list[AuditLog]:
    stmt = select(AuditLog).order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
    return list((await db.scalars(stmt)).all())


async def _emails(db: AsyncSession) -> list[EmailOutbox]:
    return list((await db.scalars(select(EmailOutbox).order_by(EmailOutbox.id))).all())


async def _count(db: AsyncSession, model: type[Any]) -> int:
    return (await db.scalar(select(func.count()).select_from(model))) or 0


def _error(resp: Any, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


async def _sport_with_courts(db: AsyncSession, name: str, count: int) -> tuple[Sport, list[Venue]]:
    sport = await make_sport(db, name=name)
    courts = [
        await make_venue(db, sport, name=f"Court {n}", capacity=1) for n in range(1, count + 1)
    ]
    return sport, courts


async def _book(client: httpx.AsyncClient, venue: Venue, hour: int) -> httpx.Response:
    start = at(hour)
    return await client.post(
        BOOK,
        json={
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )


# --- GET /admin/sports ---------------------------------------------------------------------------


async def test_the_list_has_every_sport_with_its_open_courts_and_upcoming_bookings(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    badminton, (court1, court2, court3) = await _sport_with_courts(db_session, "Badminton", 3)
    court3.is_active = False
    chess = await make_sport(db_session, name="Chess", is_active=False)
    student, other = await make_student(db_session), await make_student(db_session)
    await make_booking(db_session, student, court1, at(10))
    await make_booking(db_session, other, court2, at(11))
    await make_booking(db_session, other, court1, at(12), status=BookingStatus.CANCELLED_BY_USER)
    await make_booking(db_session, student, court1, at(5))  # ended two hours ago

    resp = await admin.get(SPORTS)

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json() == [
        {
            "id": badminton.id,
            "name": "Badminton",
            "is_active": True,
            "court_count": 2,
            "upcoming_bookings_count": 2,
        },
        {
            "id": chess.id,
            "name": "Chess",
            "is_active": False,
            "court_count": 0,
            "upcoming_bookings_count": 0,
        },
    ]


async def test_the_list_is_empty_when_there_are_no_sports(admin: httpx.AsyncClient) -> None:
    resp = await admin.get(SPORTS)

    assert (resp.status_code, resp.json()) == (200, [])


async def test_the_list_runs_the_same_queries_for_one_sport_or_many(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    from sqlalchemy import event

    counted: list[str] = []

    def count(conn: Any, cursor: Any, statement: str, *args: Any) -> None:
        counted.append(statement)

    async def queries() -> int:
        counted.clear()
        sync_engine = db_session.sync_session.get_bind().engine
        event.listen(sync_engine, "before_cursor_execute", count)
        try:
            assert (await admin.get(SPORTS)).status_code == 200
        finally:
            event.remove(sync_engine, "before_cursor_execute", count)
        return len([s for s in counted if "FROM sports" in s or "FROM bookings" in s])

    await _sport_with_courts(db_session, "Badminton", 2)
    one = await queries()
    for n in range(10):
        await _sport_with_courts(db_session, f"Sport {n}", 3)
    assert await queries() == one


# --- POST /admin/sports --------------------------------------------------------------------------


async def test_adding_a_sport_makes_its_whole_courts_in_one_call(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    resp = await admin.post(SPORTS, json={"name": "  Table Tennis ", "court_count": 3})

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert body == {
        "id": body["id"],
        "name": "Table Tennis",
        "is_active": True,
        "court_count": 3,
        "upcoming_bookings_count": 0,
    }
    assert await _courts(db_session, body["id"]) == [
        ("Court 1", True, 1),
        ("Court 2", True, 1),
        ("Court 3", True, 1),
    ]
    sport = await db_session.get(Sport, body["id"])
    assert sport is not None
    assert (sport.daily_quota_override, sport.slot_duration_override) == (None, None)


async def test_adding_a_sport_writes_one_audit_row_with_the_actor_role(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    resp = await admin.post(SPORTS, json={"name": "Squash", "court_count": 2})

    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.SPORT_CREATED
    assert audit.target_id == str(resp.json()["id"])
    assert audit.actor_role == Role.SUPER_ADMIN
    assert audit.details["after"] == {"name": "Squash", "court_count": 2, "is_active": True}


async def test_the_new_courts_show_in_the_students_slot_list(
    db_session: AsyncSession, admin: httpx.AsyncClient, client_as: ClientAs
) -> None:
    sport_id = (await admin.post(SPORTS, json={"name": "Squash", "court_count": 2})).json()["id"]
    student = await make_student(db_session)

    resp = await client_as(student).get(SLOTS, params={"sport_id": sport_id, "date": "2026-12-14"})

    assert resp.status_code == 200, resp.text
    assert [v["name"] for v in resp.json()["venues"]] == ["Court 1", "Court 2"]
    assert {v["capacity"] for v in resp.json()["venues"]} == {1}


async def test_a_name_in_use_in_any_case_is_a_409_and_adds_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    await make_sport(db_session, name="Badminton")

    for name in ("badminton", "BADMINTON ", "Bad\u200bminton", "\uff22adminton"):
        resp = await admin.post(SPORTS, json={"name": name, "court_count": 2})
        _error(resp, 409, "DUPLICATE_RESOURCE")

    assert await _count(db_session, Sport) == 1
    assert await _count(db_session, Venue) == 0
    assert await _audits(db_session) == []


async def test_a_closed_sports_name_is_still_taken(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    await make_sport(db_session, name="Chess", is_active=False)

    _error(
        await admin.post(SPORTS, json={"name": "chess", "court_count": 1}),
        409,
        "DUPLICATE_RESOURCE",
    )


# --- PATCH: rename -------------------------------------------------------------------------------


async def test_renaming_a_sport_changes_only_its_name(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, _courts = await _sport_with_courts(db_session, "Badmintn", 2)

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"name": " Badminton "})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["sport"]["name"] == "Badminton"
    assert (body["cancelled_bookings_count"], body["cancelled_students_count"]) == (0, 0)
    [audit] = await _audits(db_session)
    assert audit.action_type == AuditAction.SPORT_UPDATED
    assert audit.details["before"] == {"name": "Badmintn"}
    assert audit.details["after"] == {"name": "Badminton"}


async def test_a_sport_can_change_only_the_case_of_its_own_name(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport = await make_sport(db_session, name="squash")

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"name": "Squash"})

    assert resp.status_code == 200, resp.text
    assert resp.json()["sport"]["name"] == "Squash"


async def test_renaming_to_another_sports_name_is_a_409(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    await make_sport(db_session, name="Badminton")
    squash = await make_sport(db_session, name="Squash")

    resp = await admin.patch(f"{SPORTS}/{squash.id}", json={"name": "BADMINTON"})

    _error(resp, 409, "DUPLICATE_RESOURCE")
    await db_session.refresh(squash)
    assert squash.name == "Squash"


# --- PATCH: the number of courts -----------------------------------------------------------------


async def test_raising_the_number_makes_the_next_courts(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, _ = await _sport_with_courts(db_session, "Badminton", 2)

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 4})

    assert resp.status_code == 200, resp.text
    assert resp.json()["sport"]["court_count"] == 4
    assert await _courts(db_session, sport.id) == [
        ("Court 1", True, 1),
        ("Court 2", True, 1),
        ("Court 3", True, 1),
        ("Court 4", True, 1),
    ]
    [audit] = await _audits(db_session)
    assert audit.details["before"] == {"court_count": 2}
    assert audit.details["after"] == {"court_count": 4}
    assert audit.details["created_courts"] == ["Court 3", "Court 4"]
    assert await _emails(db_session) == []


async def test_lowering_the_number_retires_the_highest_courts_and_keeps_them(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (_c1, _c2, _c3, c4) = await _sport_with_courts(db_session, "Badminton", 4)
    student = await make_student(db_session)
    past = await make_booking(
        db_session, student, c4, at(5, day=13), status=BookingStatus.CONFIRMED
    )

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 2})

    assert resp.status_code == 200, resp.text
    assert resp.json()["sport"]["court_count"] == 2
    assert await _courts(db_session, sport.id) == [
        ("Court 1", True, 1),
        ("Court 2", True, 1),
        ("Court 3", False, 1),
        ("Court 4", False, 1),
    ]
    await db_session.refresh(past)
    assert past.status == BookingStatus.CONFIRMED  # history is left alone


async def test_raising_again_reopens_the_retired_courts_before_making_new_ones(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, _ = await _sport_with_courts(db_session, "Badminton", 4)
    await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 1})

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 3})

    assert resp.json()["sport"]["court_count"] == 3
    assert await _courts(db_session, sport.id) == [
        ("Court 1", True, 1),
        ("Court 2", True, 1),
        ("Court 3", True, 1),
        ("Court 4", False, 1),
    ]
    [raising] = [a for a in await _audits(db_session) if a.details["before"] == {"court_count": 1}]
    assert raising.details["reopened_courts"] == ["Court 2", "Court 3"]
    assert raising.details["created_courts"] == []

    await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 5})
    assert [name for name, *_ in await _courts(db_session, sport.id)] == [
        "Court 1",
        "Court 2",
        "Court 3",
        "Court 4",
        "Court 5",
    ]
    assert all(active for _, active, _ in await _courts(db_session, sport.id))


async def test_retiring_courts_cancels_only_their_future_bookings_with_one_email_per_student(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (c1, c2, c3, c4) = await _sport_with_courts(db_session, "Badminton", 4)
    ann = await make_student(db_session)
    ben = await make_student(db_session)
    cy = await make_student(db_session)
    kept = await make_booking(db_session, ann, c2, at(9))
    ann_c3 = await make_booking(db_session, ann, c3, at(10))
    ann_c4 = await make_booking(db_session, ann, c4, at(11))
    ben_c4 = await make_booking(db_session, ben, c4, at(9))
    in_progress = await make_booking(db_session, cy, c3, at(7), end=at(8))
    ended = await make_booking(db_session, cy, c4, at(5), end=at(6))
    cancelled_before = await make_booking(
        db_session, cy, c4, at(12), status=BookingStatus.CANCELLED_BY_USER
    )
    # a booking on a court that stays open, in the same hour
    await make_booking(db_session, cy, c1, at(10))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 2})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["cancelled_bookings_count"], body["cancelled_students_count"]) == (4, 3)
    for row in (kept, ended, cancelled_before):
        await db_session.refresh(row)
    assert kept.status == BookingStatus.CONFIRMED
    assert ended.status == BookingStatus.CONFIRMED
    assert cancelled_before.status == BookingStatus.CANCELLED_BY_USER
    for row in (ann_c3, ann_c4, ben_c4, in_progress):
        await db_session.refresh(row)
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN
    assert (
        ann_c3.cancellation_reason
        == "The sports office has closed Court 3 and Court 4 for bookings."
    )
    assert ann_c4.cancellation_reason == ann_c3.cancellation_reason
    assert ben_c4.cancellation_reason == "The sports office has closed Court 4 for bookings."
    assert in_progress.cancellation_reason == "The sports office has closed Court 3 for bookings."

    emails = await _emails(db_session)
    assert len(emails) == 3
    assert {e.template for e in emails} == {EmailTemplate.BOOKING_CANCELLED_BY_ADMIN}
    by_recipient = {e.to_email: e.payload for e in emails}
    assert set(by_recipient) == {ann.email, ben.email, cy.email}
    assert {p["cause"] for p in by_recipient.values()} == {"COURT_CLOSED"}
    assert len(by_recipient[ann.email]["bookings"]) == 2
    assert by_recipient[ann.email]["reason"] == ann_c3.cancellation_reason

    [audit] = await _audits(db_session)
    assert audit.details["before"] == {"court_count": 4}
    assert audit.details["after"] == {"court_count": 2}
    assert audit.details["retired_courts"] == ["Court 4", "Court 3"]
    assert audit.details["affected_bookings_count"] == 4
    assert audit.details["affected_students_count"] == 3
    assert audit.actor_role == Role.SUPER_ADMIN


async def test_a_cancelled_booking_gives_the_students_their_daily_limit_back(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (_c1, c2) = await _sport_with_courts(db_session, "Badminton", 2)
    student = await make_student(db_session)
    await make_booking(db_session, student, c2, at(10))
    assert len(await load_day_usage(db_session, student, at(10).date())) == 1

    await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 1})

    assert await load_day_usage(db_session, student, at(10).date()) == []


async def test_the_same_request_twice_changes_and_emails_nothing_the_second_time(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (_c1, c2) = await _sport_with_courts(db_session, "Badminton", 2)
    await make_booking(db_session, await make_student(db_session), c2, at(10))

    first = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 1})
    second = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 1})

    assert first.json()["cancelled_bookings_count"] == 1
    assert second.status_code == 200
    assert second.json()["cancelled_bookings_count"] == 0
    assert second.json()["sport"]["court_count"] == 1
    assert len(await _emails(db_session)) == 1
    assert len(await _audits(db_session)) == 1


async def test_a_retired_court_cannot_be_booked_and_is_not_listed(
    db_session: AsyncSession, admin: httpx.AsyncClient, client_as: ClientAs
) -> None:
    sport, (c1, c2) = await _sport_with_courts(db_session, "Badminton", 2)
    student = await make_student(db_session)
    await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 1})

    refused = await _book(client_as(student), c2, 10)
    accepted = await _book(client_as(student), c1, 10)
    slots = await client_as(student).get(SLOTS, params={"sport_id": sport.id, "date": "2026-12-14"})

    _error(refused, 409, "SLOT_UNAVAILABLE")
    assert accepted.status_code == 201, accepted.text
    assert [v["name"] for v in slots.json()["venues"]] == ["Court 1"]


# --- PATCH: closing and reopening a sport -------------------------------------------------------


async def test_closing_a_sport_cancels_every_future_booking_and_names_the_sport(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (c1, c2) = await _sport_with_courts(db_session, "Badminton", 2)
    ann, ben = await make_student(db_session), await make_student(db_session)
    a1 = await make_booking(db_session, ann, c1, at(9))
    a2 = await make_booking(db_session, ann, c2, at(10))
    b1 = await make_booking(db_session, ben, c1, at(11))
    other_sport, (other_court,) = await _sport_with_courts(db_session, "Squash", 1)
    untouched = await make_booking(db_session, ben, other_court, at(9))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["sport"]["is_active"] is False
    assert body["sport"]["court_count"] == 2  # the number is kept for when it reopens
    assert (body["cancelled_bookings_count"], body["cancelled_students_count"]) == (3, 2)
    for row in (a1, a2, b1):
        await db_session.refresh(row)
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN
        assert row.cancellation_reason == "The sports office has closed Badminton for bookings."
    await db_session.refresh(untouched)
    assert untouched.status == BookingStatus.CONFIRMED
    emails = await _emails(db_session)
    assert len(emails) == 2
    assert {e.payload["cause"] for e in emails} == {"SPORT_CLOSED"}
    assert {e.payload["reason"] for e in emails} == {a1.cancellation_reason}
    [audit] = await _audits(db_session)
    assert audit.details["before"] == {"is_active": True}
    assert audit.details["after"] == {"is_active": False}
    assert audit.details["affected_bookings_count"] == 3
    assert other_sport.is_active


async def test_a_closed_sport_cannot_be_booked_and_reopening_restores_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient, client_as: ClientAs
) -> None:
    sport, (c1,) = await _sport_with_courts(db_session, "Badminton", 1)
    student = await make_student(db_session)
    booking = await make_booking(db_session, student, c1, at(10))
    await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    closed = await _book(client_as(student), c1, 11)
    reopened = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": True})
    again = await _book(client_as(student), c1, 11)

    _error(closed, 409, "SLOT_UNAVAILABLE")
    assert reopened.status_code == 200
    assert reopened.json()["sport"]["is_active"] is True
    assert reopened.json()["cancelled_bookings_count"] == 0
    assert again.status_code == 201, again.text
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CANCELLED_BY_ADMIN  # reopening restores none of them


async def test_closing_and_lowering_in_one_request_cancels_everything_as_a_sport_closure(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (c1, _c2, c3) = await _sport_with_courts(db_session, "Badminton", 3)
    student = await make_student(db_session)
    await make_booking(db_session, student, c1, at(9))
    await make_booking(db_session, student, c3, at(10))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False, "court_count": 1})

    assert resp.json()["cancelled_bookings_count"] == 2
    assert resp.json()["sport"]["court_count"] == 1
    [email] = await _emails(db_session)
    assert email.payload["cause"] == "SPORT_CLOSED"
    assert [a.action_type for a in await _audits(db_session)] == [AuditAction.SPORT_UPDATED]


async def test_closing_an_already_closed_sport_is_a_no_op(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport = await make_sport(db_session, name="Chess", is_active=False)

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    assert resp.status_code == 200
    assert await _audits(db_session) == []


async def test_a_sport_can_be_reopened_with_more_courts_in_one_request(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, _ = await _sport_with_courts(db_session, "Badminton", 2)
    await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": True, "court_count": 4})

    assert resp.json()["sport"] == {
        "id": sport.id,
        "name": "Badminton",
        "is_active": True,
        "court_count": 4,
        "upcoming_bookings_count": 0,
    }


# --- Preview -------------------------------------------------------------------------------------


async def test_a_preview_counts_what_the_same_body_would_cancel_and_saves_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (_c1, _c2, c3, c4) = await _sport_with_courts(db_session, "Badminton", 4)
    ann, ben = await make_student(db_session), await make_student(db_session)
    await make_booking(db_session, ann, c3, at(9))
    await make_booking(db_session, ann, c4, at(10))
    await make_booking(db_session, ben, c4, at(8))

    resp = await admin.patch(
        f"{SPORTS}/{sport.id}", params={"preview": "true"}, json={"court_count": 2}
    )

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["affected_bookings_count"] == 3
    assert body["affected_students_count"] == 2
    assert body["courts"] == [
        {"name": "Court 4", "bookings_count": 2},
        {"name": "Court 3", "bookings_count": 1},
    ]
    assert [b["venue_name"] for b in body["bookings"]] == ["Court 4", "Court 3", "Court 4"]
    assert body["bookings"][0]["student_name"] == ben.full_name
    assert body["bookings"][0]["start_time"] == "2026-12-14T08:00:00+05:30"
    assert await _count(db_session, AuditLog) == 0
    assert await _emails(db_session) == []
    assert all(active for _, active, _ in await _courts(db_session, sport.id))
    assert (
        await db_session.scalar(
            select(func.count()).where(Booking.status == BookingStatus.CONFIRMED)
        )
    ) == 3


async def test_a_preview_of_a_closure_covers_every_court_of_the_sport(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (c1, c2) = await _sport_with_courts(db_session, "Badminton", 2)
    await make_booking(db_session, await make_student(db_session), c1, at(9))
    await make_booking(db_session, await make_student(db_session), c2, at(9))

    resp = await admin.patch(
        f"{SPORTS}/{sport.id}", params={"preview": "true"}, json={"is_active": False}
    )

    assert resp.json()["affected_bookings_count"] == 2
    assert [c["name"] for c in resp.json()["courts"]] == ["Court 1", "Court 2"]


async def test_a_preview_of_a_closure_lists_only_the_courts_that_are_open_now(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    """A retired court is not part of what a closure takes away: it is not listed, and the real
    closure cancels exactly the bookings the preview counted."""
    sport, (c1, c2, _c3) = await _sport_with_courts(db_session, "Badminton", 3)
    first = await make_booking(db_session, await make_student(db_session), c1, at(9))
    second = await make_booking(db_session, await make_student(db_session), c2, at(9))
    assert (await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 2})).status_code == 200

    preview = await admin.patch(
        f"{SPORTS}/{sport.id}", params={"preview": "true"}, json={"is_active": False}
    )
    real = await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    assert preview.status_code == 200, preview.text
    assert [(c["name"], c["bookings_count"]) for c in preview.json()["courts"]] == [
        ("Court 1", 1),
        ("Court 2", 1),
    ]
    assert preview.json()["affected_bookings_count"] == 2
    assert real.json()["cancelled_bookings_count"] == 2
    for row in (first, second):
        await db_session.refresh(row)
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN


@pytest.mark.parametrize("body", [{"court_count": 5}, {"name": "Squash"}, {"is_active": True}])
async def test_a_preview_of_a_change_that_cancels_nothing_says_zero(
    db_session: AsyncSession, admin: httpx.AsyncClient, body: dict[str, Any]
) -> None:
    sport, (c1, _c2) = await _sport_with_courts(db_session, "Badminton", 2)
    await make_booking(db_session, await make_student(db_session), c1, at(9))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", params={"preview": "true"}, json=body)

    assert resp.status_code == 200, resp.text
    assert resp.json() == {
        "affected_bookings_count": 0,
        "affected_students_count": 0,
        "courts": [],
        "bookings": [],
    }


async def test_a_preview_lists_a_sample_but_counts_everything(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport, (_c1, c2) = await _sport_with_courts(db_session, "Badminton", 2)
    for day in range(15, 15 + 12):
        for hour in (9, 10):
            await make_booking(db_session, await make_student(db_session), c2, at(hour, day))

    resp = await admin.patch(
        f"{SPORTS}/{sport.id}", params={"preview": "true"}, json={"court_count": 1}
    )

    body = resp.json()
    assert body["affected_bookings_count"] == 24
    assert body["affected_students_count"] == 24
    assert len(body["bookings"]) == 20
    starts = [b["start_time"] for b in body["bookings"]]
    assert starts == sorted(starts)


async def test_a_preview_of_a_missing_sport_is_a_404(admin: httpx.AsyncClient) -> None:
    resp = await admin.patch(
        f"{SPORTS}/999999", params={"preview": "true"}, json={"court_count": 2}
    )

    _error(resp, 404, "NOT_FOUND")


async def test_a_preview_changes_nothing_even_when_the_real_change_would_be_refused(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    await make_sport(db_session, name="Badminton")
    squash = await make_sport(db_session, name="Squash")

    resp = await admin.patch(
        f"{SPORTS}/{squash.id}", params={"preview": "true"}, json={"name": "Badminton"}
    )

    assert resp.status_code == 200  # a preview only counts bookings; the rename itself is a 409
    _error(
        await admin.patch(f"{SPORTS}/{squash.id}", json={"name": "Badminton"}),
        409,
        "DUPLICATE_RESOURCE",
    )


# --- Not found -----------------------------------------------------------------------------------


async def test_changing_a_missing_sport_is_a_404(admin: httpx.AsyncClient) -> None:
    _error(await admin.patch(f"{SPORTS}/999999", json={"court_count": 2}), 404, "NOT_FOUND")
