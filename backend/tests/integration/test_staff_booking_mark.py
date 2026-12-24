"""The "Staff" mark on staff members' own bookings (open items 35 and 36, 19 Dec 2026).

Product owner: staff bookings show a clear "Staff" mark wherever staff see bookings (Today, the
roster, History and its exports, the block and sport clash lists), and they stay in the Numbers
counts, shown as staff. Students never see who booked. The mark comes from the booking's own
``BOOKING_STAFF_SELF_CREATED`` audit row (``app.repositories.staff_bookings``), so it is the role
the booking was made with, not the person's role today. Attacks are kept as regression tests.

Clock: Monday 2026-12-14 07:00 IST; default settings (08:00-21:00, 60-minute slots, same-day
booking only, quota 1 per sport).
"""

import csv
import io
from datetime import date, datetime, timedelta

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import Booking, User, Venue
from app.models.enums import AuditAction, AuditTarget, BookingStatus, Role
from app.repositories.staff_bookings import staff_booking_ids
from app.services.audit import record_audit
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
DAY = "2026-12-14"
TODAY = "/api/v1/admin/bookings/today"
ROSTER = "/api/v1/admin/bookings/roster"
HISTORY = "/api/v1/admin/bookings/history"
RANGE: dict[str, str | int] = {"from_date": DAY, "to_date": DAY}


def at(h: int) -> datetime:
    return datetime(2026, 12, 14, h, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _clock_and_settings(frozen_time: FreezeTime, db_session: AsyncSession) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _staff_books(
    db: AsyncSession, client_as: ClientAs, court: Venue, hour: int, role: Role = Role.ADMIN
) -> tuple[User, httpx.AsyncClient, str]:
    """A staff member accepts the rules and books ``court`` at ``hour`` for themselves."""
    staff = await make_staff(db, role=role, full_name="Ravi Kumar", email="ravi.k@ahduni.edu.in")
    client = client_as(staff)
    version = (await load_current_terms(db)).version
    accepted = await client.post(
        "/api/v1/me/terms",
        json={"terms_accepted": True, "terms_version": version, "privacy_version": "built-in"},
    )
    assert accepted.status_code == 200, accepted.text
    resp = await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": court.id,
            "start_time": at(hour).isoformat(),
            "end_time": (at(hour) + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )
    assert resp.status_code == 201, resp.text
    return staff, client, resp.json()["id"]


async def _scene(
    db: AsyncSession, client_as: ClientAs
) -> tuple[Venue, User, httpx.AsyncClient, str, Booking]:
    """Badminton Court 1: Ravi (Admin) at 9 AM for himself, a student at 10 AM."""
    court = await make_venue(db, await make_sport(db, name="Badminton"), name="Court 1", capacity=1)
    ravi, client, staff_booking = await _staff_books(db, client_as, court, 9)
    student = await make_student(db, full_name="Aarav Patel")
    student_booking = await make_booking(db, student, court, at(10))
    return court, ravi, client, staff_booking, student_booking


def _players(board: dict[str, object]) -> dict[str, bool]:
    out: dict[str, bool] = {}
    for venue in board["venues"]:  # type: ignore[attr-defined]
        for slot in venue["slots"]:
            for player in slot["players"]:
                out[player["booking_id"]] = player["booked_by_staff"]
    return out


def _csv(response: httpx.Response) -> list[list[str]]:
    assert response.status_code == 200, response.text
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))


# --- Where staff see bookings (open item 35) ---------------------------------------------------


@pytest.mark.parametrize("viewer_role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_today_and_the_roster_mark_the_staff_booking_only(
    db_session: AsyncSession, client_as: ClientAs, viewer_role: Role
) -> None:
    court, _, _, staff_booking, student_booking = await _scene(db_session, client_as)
    viewer = client_as(await make_staff(db_session, role=viewer_role))

    board = await viewer.get(TODAY, params={"date": DAY})
    assert board.status_code == 200, board.text
    assert _players(board.json()) == {staff_booking: True, str(student_booking.id): False}

    for hour, expected in ((9, True), (10, False)):
        roster = await viewer.get(
            ROSTER, params={"venue_id": court.id, "start": at(hour).isoformat()}
        )
        assert roster.status_code == 200, roster.text
        (player,) = roster.json()["players"]
        assert player["booked_by_staff"] is expected


async def test_history_and_both_exports_say_who_booked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    _, _, ravi_client, staff_booking, student_booking = await _scene(db_session, client_as)
    viewer = client_as(await make_staff(db_session, role=Role.ADMIN))

    page = (await viewer.get(HISTORY, params=RANGE)).json()
    assert {i["booking_id"]: i["booked_by_staff"] for i in page["items"]} == {
        staff_booking: True,
        str(student_booking.id): False,
    }

    # Ravi cancels his own booking: not "Cancelled by student".
    cancelled = await ravi_client.post(f"/api/v1/bookings/{staff_booking}/cancel")
    assert cancelled.status_code == 200, cancelled.text

    rows = _csv(await viewer.get(HISTORY, params={**RANGE, "format": "csv"}))
    header = rows[0]
    assert header[7:10] == ["Student email", "Booked by", "Status"]
    by_id = {row[0]: row for row in rows[1:]}
    assert by_id[staff_booking][8] == "Staff"
    # Status in words (raters, 22 Dec 2026); a staff member's own cancel is never "by student".
    assert by_id[staff_booking][9] == "Cancelled by staff member"
    assert by_id[staff_booking][10] == "Cancelled by staff member"
    assert by_id[str(student_booking.id)][8] == "Student"
    assert by_id[str(student_booking.id)][10] == "Upcoming"

    xlsx = await viewer.get(HISTORY, params={**RANGE, "format": "xlsx"})
    assert xlsx.status_code == 200, xlsx.text
    sheet = load_workbook(io.BytesIO(xlsx.content)).active
    assert sheet is not None
    cells = [[c.value for c in row] for row in sheet.iter_rows()]
    assert cells[0][8] == "Booked by"
    xlsx_by_id = {row[0]: row for row in cells[1:]}
    assert (
        xlsx_by_id[staff_booking][8],
        xlsx_by_id[staff_booking][9],
        xlsx_by_id[staff_booking][10],
    ) == ("Staff", "Cancelled by staff member", "Cancelled by staff member")
    assert xlsx_by_id[str(student_booking.id)][8] == "Student"
    assert sheet.auto_filter.ref == f"A1:O{len(cells)}"


async def test_the_block_clash_preview_marks_the_staff_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court, _, _, staff_booking, student_booking = await _scene(db_session, client_as)
    viewer = client_as(await make_staff(db_session, role=Role.ADMIN))
    resp = await viewer.post(
        "/api/v1/admin/blocks/preview",
        json={
            "venue_ids": [court.id],
            "start_time": "09:00",
            "end_time": "11:00",
            "reason": "Team training",
            "dates": [DAY],
        },
    )
    assert resp.status_code == 200, resp.text
    marks = {b["booking_id"]: b["booked_by_staff"] for b in resp.json()["bookings"]}
    assert marks == {staff_booking: True, str(student_booking.id): False}
    assert "ravi.k@" not in resp.text  # names only, never an email


async def test_the_sport_closure_preview_marks_the_staff_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court, _, _, staff_booking, student_booking = await _scene(db_session, client_as)
    boss = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    resp = await boss.patch(
        f"/api/v1/admin/sports/{court.sport_id}",
        params={"preview": "true"},
        json={"is_active": False},
    )
    assert resp.status_code == 200, resp.text
    marks = {b["booking_id"]: b["booked_by_staff"] for b in resp.json()["bookings"]}
    assert marks == {staff_booking: True, str(student_booking.id): False}


# --- Numbers keep them (open item 36) ---------------------------------------------------------


async def test_analytics_count_staff_bookings_and_say_how_many(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await _scene(db_session, client_as)
    viewer = client_as(await make_staff(db_session, role=Role.ADMIN))
    resp = await viewer.get(
        "/api/v1/admin/analytics", params={"from_date": "2026-12-01", "to_date": "2026-12-31"}
    )
    assert resp.status_code == 200, resp.text
    totals = resp.json()["totals"]
    assert (totals["bookings"], totals["staff_bookings"]) == (2, 1)
    assert sum(m["bookings"] for m in resp.json()["monthly"]) == 2


# --- The mark is the role the booking was made with ----------------------------------------


async def test_the_mark_survives_a_later_role_change_and_is_not_given_by_one(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    _, ravi, _, staff_booking, student_booking = await _scene(db_session, client_as)
    student_id = student_booking.user_id
    # Ravi leaves the staff list; the student is made an Admin.
    await db_session.execute(
        update(User)
        .where(User.id == ravi.id)
        .values(role=Role.STUDENT, verified_until=date(2027, 6, 1))
    )
    await db_session.execute(
        update(User).where(User.id == student_id).values(role=Role.ADMIN, verified_until=None)
    )
    await db_session.flush()

    viewer = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    board = (await viewer.get(TODAY, params={"date": DAY})).json()
    assert _players(board) == {staff_booking: True, str(student_booking.id): False}


async def test_attack_only_the_holders_own_self_booking_row_marks_a_booking(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, await make_sport(db_session))
    student = await make_student(db_session)
    other_staff = await make_staff(db_session, role=Role.ADMIN)
    booking = await make_booking(db_session, student, court, at(11))
    # Another staff member's row naming the student's booking, and a desk booking's row: neither
    # is the holder's own BOOKING_STAFF_SELF_CREATED, so neither marks it.
    for action in (AuditAction.BOOKING_STAFF_SELF_CREATED, AuditAction.BOOKING_MANUAL_CREATED):
        await record_audit(
            db_session,
            actor=other_staff,
            action=action,
            target_type=AuditTarget.BOOKING,
            target_id=booking.id,
            after={"status": BookingStatus.CONFIRMED},
        )
    # The holder's own row under another target type does not either.
    await record_audit(
        db_session,
        actor=student,
        actor_role=Role.STUDENT,
        action=AuditAction.BOOKING_STAFF_SELF_CREATED,
        target_type=AuditTarget.USER,
        target_id=booking.id,
    )
    await db_session.flush()
    assert await staff_booking_ids(db_session, [booking.id]) == set()
    assert await staff_booking_ids(db_session, []) == set()


# --- Students never see it -------------------------------------------------------------------


async def test_attack_a_student_never_sees_the_mark_or_who_booked(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court, _, _, _, student_booking = await _scene(db_session, client_as)
    student = await db_session.get(User, student_booking.user_id)
    assert student is not None
    client = client_as(student)

    slots = await client.get("/api/v1/slots", params={"sport_id": court.sport_id, "date": DAY})
    mine = await client.get("/api/v1/me/bookings")
    for resp in (slots, mine):
        assert resp.status_code == 200, resp.text
        assert "booked_by_staff" not in resp.text
        assert "Ravi" not in resp.text and "ravi.k@" not in resp.text

    staff_urls: tuple[tuple[str, dict[str, str | int]], ...] = (
        (TODAY, {"date": DAY}),
        (ROSTER, {"venue_id": court.id, "start": at(9).isoformat()}),
        (HISTORY, RANGE),
        ("/api/v1/admin/analytics", {"from_date": DAY, "to_date": DAY}),
    )
    for url, params in staff_urls:
        resp = await client.get(url, params=params)
        assert resp.status_code == 403, (url, resp.text)
        assert "booked_by_staff" not in resp.text
