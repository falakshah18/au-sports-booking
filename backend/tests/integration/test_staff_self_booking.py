"""Staff book courts for themselves (ADR-017, owner decision 19 Dec 2026).

"Super admin can access admin as well as user, and the admin can access user of their own, but
user only locked to his own." Super admins and Admins with an @ahduni.edu.in account book on the
student Book page under the same rules as students: the current rules accepted first, the same
per-person quota, the same window; no ID check. Students stay locked to their own data. Each
attack is kept as a regression test.

Clock: Monday 2026-12-14 07:00 IST; default settings (08:00-21:00, 60-minute slots, same-day
booking only, quota 1 per sport).
"""

from datetime import datetime, timedelta

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Venue
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.services.terms import load_current_terms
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

NOW = "2026-12-14T07:00:00+05:30"
BOOK = "/api/v1/bookings"
STAFF_ROLES = [Role.SUPER_ADMIN, Role.ADMIN]


def at(h: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _court(db: AsyncSession, capacity: int = 1) -> Venue:
    return await make_venue(db, await make_sport(db), capacity=capacity)


async def _book(client: httpx.AsyncClient, venue: Venue, start: datetime) -> httpx.Response:
    return await client.post(
        BOOK,
        json={
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )


async def _accept_rules(db: AsyncSession, client: httpx.AsyncClient) -> None:
    version = (await load_current_terms(db)).version
    resp = await client.post(
        "/api/v1/me/terms",
        json={"terms_accepted": True, "terms_version": version, "privacy_version": "built-in"},
    )
    assert resp.status_code == 200, resp.text


async def _player(db: AsyncSession, client_as: ClientAs, role: Role) -> httpx.AsyncClient:
    """A staff member who has accepted the current rules, signed in."""
    staff = await make_staff(db, role=role)
    client = client_as(staff)
    await _accept_rules(db, client)
    return client


async def _audits(db: AsyncSession, action: str) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.action_type == action)
    return list((await db.scalars(stmt)).all())


# --- Booking and cancelling for themselves ------------------------------------------------------


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_book_their_own_court_with_an_audit_row_and_no_email(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    venue = await _court(db_session)
    staff = await make_staff(db_session, role=role)
    client = client_as(staff)
    me = (await client.get("/api/v1/me")).json()
    assert (me["can_book"], me["terms"]["must_accept"]) == (True, True)
    await _accept_rules(db_session, client)

    resp = await _book(client, venue, at(9))

    assert resp.status_code == 201, resp.text
    body = resp.json()
    assert (body["user_id"], body["spot_no"], body["status"]) == (str(staff.id), 1, "CONFIRMED")
    (audit,) = await _audits(db_session, "BOOKING_STAFF_SELF_CREATED")
    assert audit.actor_id == staff.id
    assert audit.actor_role == role
    assert audit.target_type == "booking"
    assert audit.target_id == body["id"]
    assert await db_session.scalar(select(func.count()).select_from(EmailOutbox)) == 0
    listed = (await client.get("/api/v1/me/bookings")).json()
    assert [b["id"] for b in listed["upcoming"]] == [body["id"]]


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_cancel_their_own_booking_and_get_the_quota_back(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    venue = await _court(db_session)
    client = await _player(db_session, client_as, role)
    booked = (await _book(client, venue, at(10))).json()

    resp = await client.post(f"{BOOK}/{booked['id']}/cancel", json={"reason": "Meeting"})

    assert resp.status_code == 200, resp.text
    assert resp.json()["status"] == "CANCELLED_BY_USER"
    (audit,) = await _audits(db_session, "BOOKING_STAFF_SELF_CANCELLED")
    assert (audit.target_id, audit.actor_role) == (booked["id"], role)
    # The quota is restored: the same sport can be booked again today.
    assert (await _book(client, venue, at(11))).status_code == 201


async def test_a_student_booking_writes_no_audit_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    student = await make_student(db_session)
    assert (await _book(client_as(student), venue, at(9))).status_code == 201
    assert await db_session.scalar(select(func.count()).select_from(AuditLog)) == 0


# --- Same rules as students -------------------------------------------------------------------


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_must_accept_the_current_rules_first(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    venue = await _court(db_session)
    staff = await make_staff(db_session, role=role)

    resp = await _book(client_as(staff), venue, at(9))

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "TERMS_NOT_ACCEPTED"
    assert await db_session.scalar(select(func.count()).select_from(Booking)) == 0


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_exceeding_the_quota_are_refused(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    sport = await make_sport(db_session)
    court_a = await make_venue(db_session, sport)
    court_b = await make_venue(db_session, sport)
    client = await _player(db_session, client_as, role)
    assert (await _book(client, court_a, at(9))).status_code == 201

    for venue, start in ((court_a, at(10)), (court_b, at(9)), (court_b, at(12))):
        resp = await _book(client, venue, start)
        assert resp.status_code == 409, resp.text
        assert resp.json()["error_code"] == "QUOTA_EXCEEDED"
    quota = (await client.get("/api/v1/me/quota/today")).json()
    assert [(s["used"], s["remaining"]) for s in quota["sports"]] == [(1, 0)]


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_keep_the_advance_window_and_the_walk_in_cutoff(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, role: Role
) -> None:
    venue = await _court(db_session)
    client = await _player(db_session, client_as, role)

    tomorrow = await _book(client, venue, at(9, day=15))
    assert (tomorrow.status_code, tomorrow.json()["error_code"]) == (400, "INVALID_WINDOW")
    frozen_time("2026-12-14T09:50:00+05:30")
    late = await _book(client, venue, at(9))
    assert (late.status_code, late.json()["error_code"]) == (400, "INVALID_WINDOW")


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_cannot_take_a_full_or_blocked_court(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    venue = await _court(db_session, capacity=1)
    await make_booking(db_session, await make_student(db_session), venue, at(9))
    client = await _player(db_session, client_as, role)

    resp = await _book(client, venue, at(9))

    assert resp.status_code == 409
    assert resp.json()["error_code"] == "SLOT_FULL"


# --- Who sees what ------------------------------------------------------------------------------


async def test_students_never_see_which_staff_member_booked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session, capacity=2)
    staff = await make_staff(db_session, role=Role.ADMIN, full_name="Ravi Desk")
    client = client_as(staff)
    await _accept_rules(db_session, client)
    assert (await _book(client, venue, at(9))).status_code == 201
    student = client_as(await make_student(db_session))

    grid = await student.get("/api/v1/slots", params={"sport_id": venue.sport_id})
    booked = await _book(student, venue, at(9))

    assert grid.status_code == 200
    assert booked.status_code == 201
    for resp in (grid, booked):
        assert str(staff.id) not in resp.text
        assert "Ravi" not in resp.text
        assert staff.email not in resp.text


async def test_staff_bookings_show_on_the_today_board_with_their_name(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    staff = await make_staff(db_session, role=Role.ADMIN, full_name="Ravi Desk")
    client = client_as(staff)
    await _accept_rules(db_session, client)
    assert (await _book(client, venue, at(9))).status_code == 201

    board = await client.get("/api/v1/admin/bookings/today")

    assert board.status_code == 200
    assert "Ravi Desk" in board.text


@pytest.mark.parametrize("role", STAFF_ROLES)
async def test_staff_cannot_cancel_or_list_someone_elses_booking(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    venue = await _court(db_session, capacity=3)
    colleague = await make_staff(db_session, role=Role.SUPER_ADMIN)
    student = await make_student(db_session)
    theirs = await make_booking(db_session, colleague, venue, at(9))
    students = await make_booking(db_session, student, venue, at(9))
    client = await _player(db_session, client_as, role)

    for booking in (theirs, students):
        resp = await client.post(f"{BOOK}/{booking.id}/cancel")
        assert (resp.status_code, resp.json()["error_code"]) == (404, "NOT_FOUND")
        row = await db_session.get(Booking, booking.id, populate_existing=True)
        assert row is not None and row.status is BookingStatus.CONFIRMED
    listed = await client.get("/api/v1/me/bookings")
    assert str(theirs.id) not in listed.text and str(students.id) not in listed.text


async def test_a_student_cannot_cancel_or_see_a_staff_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    staff = await make_staff(db_session, role=Role.ADMIN)
    booking = await make_booking(db_session, staff, venue, at(9))
    student = client_as(await make_student(db_session))

    cancel = await student.post(f"{BOOK}/{booking.id}/cancel")
    mine = await student.get("/api/v1/me/bookings")

    assert (cancel.status_code, cancel.json()["error_code"]) == (404, "NOT_FOUND")
    assert str(booking.id) not in mine.text


# --- Students stay locked to their own side ----------------------------------------------------


@pytest.mark.parametrize(
    ("method", "url"),
    [
        ("GET", "/api/v1/admin/home"),
        ("GET", "/api/v1/admin/bookings/today"),
        ("GET", "/api/v1/admin/users"),
        ("GET", "/api/v1/admin/bookings/history"),
        ("POST", "/api/v1/admin/bookings/manual"),
        ("GET", "/api/v1/admin/settings"),
        ("GET", "/api/v1/admin/staff"),
    ],
)
async def test_an_approved_student_never_reaches_a_staff_page(
    db_session: AsyncSession, client_as: ClientAs, method: str, url: str
) -> None:
    student = client_as(await make_student(db_session))
    resp = await student.request(method, url, json={} if method == "POST" else None)
    assert resp.status_code == 403
    assert resp.json()["error_code"] == "FORBIDDEN"


async def test_a_student_cannot_read_another_students_id_photos(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    other = await make_student(db_session, status=VerificationStatus.PENDING)
    student = client_as(await make_student(db_session))
    for side in ("front", "back"):
        resp = await student.get(f"/api/v1/admin/users/{other.id}/id-card/{side}")
        assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")


@pytest.mark.parametrize("url", ["/api/v1/admin/settings", "/api/v1/admin/sports"])
async def test_an_admin_booking_for_themselves_still_cannot_open_super_admin_pages(
    db_session: AsyncSession, client_as: ClientAs, url: str
) -> None:
    client = await _player(db_session, client_as, Role.ADMIN)
    resp = await client.get(url)
    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")


# --- The desk booking and staff removal are unchanged ------------------------------------------


async def test_the_desk_booking_still_books_only_for_students(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    desk = client_as(await make_staff(db_session, role=Role.ADMIN))
    colleague = await make_staff(db_session, role=Role.ADMIN)

    resp = await desk.post(
        "/api/v1/admin/bookings/manual",
        json={
            "user_id": str(colleague.id),
            "venue_id": venue.id,
            "start_time": at(9).isoformat(),
            "end_time": at(10).isoformat(),
            "companions": 0,
        },
    )

    assert (resp.status_code, resp.json()["error_code"]) == (404, "NOT_FOUND")


async def test_removing_a_staff_member_cancels_the_courts_they_booked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    boss = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    staff = await make_staff(db_session, role=Role.ADMIN)
    client = client_as(staff)
    await _accept_rules(db_session, client)
    booked = (await _book(client, venue, at(9))).json()

    assert (await boss.delete(f"/api/v1/admin/staff/{staff.id}")).status_code == 204

    row = await db_session.get(Booking, booked["id"], populate_existing=True)
    assert row is not None and row.status is BookingStatus.CANCELLED_BY_ADMIN
    # Now a pending student: no more booking.
    again = await _book(client, venue, at(11))
    assert (again.status_code, again.json()["error_code"]) == (403, "ACCOUNT_UNVERIFIED")


async def test_a_role_change_between_staff_roles_keeps_the_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    venue = await _court(db_session)
    boss = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    staff = await make_staff(db_session, role=Role.ADMIN)
    booking = await make_booking(db_session, staff, venue, at(9))

    resp = await boss.patch(f"/api/v1/admin/staff/{staff.id}", json={"role": "super_admin"})

    assert resp.status_code == 200, resp.text
    row = await db_session.get(Booking, booking.id, populate_existing=True)
    assert row is not None and row.status is BookingStatus.CONFIRMED
