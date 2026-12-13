"""Attacks on ``/api/v1/admin/sports`` and ``/api/v1/admin/venues`` (#66), kept as regressions.

Bad types and sizes, Unicode name tricks, repeated query parameters, time edges, signed-out and
CSRF-less callers, and the product decisions: every new court is a whole court (A4, #61, #152),
capacity at most 50 (G31), no delete (closing a court permanently retires it, H23, F23), "Add new
sport" / "Add new court" (R2).

Clock: Monday 2026-12-14 07:00 IST.
"""

import json
from datetime import datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Sport, Venue
from app.models.enums import AuditAction, BookingStatus, Role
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
NOW = "2026-12-14T07:00:00+05:30"


def at(hour: int, day: int = 14, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


async def _count(db: AsyncSession, model: type[Any]) -> int:
    return (await db.scalar(select(func.count()).select_from(model))) or 0


async def _audits(db: AsyncSession) -> list[AuditLog]:
    stmt = select(AuditLog).order_by(AuditLog.created_at.asc(), AuditLog.id.asc())
    return list((await db.scalars(stmt)).all())


def _error(resp: Any, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


# --- names ---------------------------------------------------------------------------------------


def _json_name(name: str, **fields: object) -> bytes:
    """A JSON body with ``name``; a ``\\ud800``-style escape in it stays a JSON escape.

    httpx cannot encode a lone surrogate, but a client can send one as ``"\\ud800"`` in JSON.
    """
    body = json.dumps({**fields, "name": name}, ensure_ascii=True)
    return body.replace("\\\\u", "\\u").encode()


@pytest.mark.parametrize(
    "name",
    [
        "\u200b\u200b",  # only invisible characters
        "\u00a0\u3000",  # only no-break and ideographic spaces
        "Bad\u0000minton",  # NUL: PostgreSQL TEXT cannot hold it
        "Bad\nminton",  # a control character inside the name
        "Bad\u202eminton",  # a direction override
        "Bad\u2066minton",  # a direction isolate
        "\\ud800Squash",  # a lone surrogate (sent as a JSON escape): asyncpg cannot encode it
        "\u0958" * 26,  # 26 characters typed, 52 once composed (NFC): over the 50 limit
    ],
)
async def test_a_sport_name_that_is_not_plain_text_is_a_422_never_a_500(
    db_session: AsyncSession, client_as: ClientAs, name: str
) -> None:
    resp = await client_as(await make_staff(db_session)).post(SPORTS, content=_json_name(name))

    _error(resp, 422, "VALIDATION_ERROR")
    assert await _count(db_session, Sport) == 0


@pytest.mark.parametrize(
    "name", ["\u200b", "Court\u00001", "Court\u202e1", "\udfffCourt", "x" * 61, "\u0958" * 31]
)
async def test_a_court_name_that_is_not_plain_text_is_a_422_never_a_500(
    db_session: AsyncSession, client_as: ClientAs, name: str
) -> None:
    sport = await make_sport(db_session)

    resp = await client_as(await make_staff(db_session)).post(
        VENUES, content=_json_name(name, sport_id=sport.id)
    )

    _error(resp, 422, "VALIDATION_ERROR")
    assert await _count(db_session, Venue) == 0


async def test_name_edges_are_kept_as_typed_after_trimming(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    client = client_as(await make_staff(db_session))

    sport = await client.post(SPORTS, json={"name": "\u200b Table  Tennis \u00a0\n"})
    court = await client.post(VENUES, json={"sport_id": sport.json()["id"], "name": "y" * 60})

    assert sport.status_code == 201, sport.text
    assert sport.json()["name"] == "Table  Tennis"  # inner spaces as typed
    assert court.status_code == 201, court.text
    assert court.json()["name"] == "y" * 60


@pytest.mark.parametrize(
    ("existing", "typed"),
    [
        ("Badminton", "\uff22\uff41\uff44\uff4d\uff49\uff4e\uff54\uff4f\uff4e"),  # fullwidth
        ("Badminton", "BADMINTON"),
        ("Table Tennis", "table   tennis"),  # repeated spaces
        ("Table Tennis", "Table\u00a0Tennis"),  # a no-break space
        ("Badminton", "Bad\u200bminton"),  # an invisible character inside
        ("Stra\u00dfe", "STRASSE"),  # full case folding
        ("Caf\u00e9", "Cafe\u0301"),  # composed and decomposed
    ],
)
async def test_sport_names_that_look_the_same_are_duplicates(
    db_session: AsyncSession, client_as: ClientAs, existing: str, typed: str
) -> None:
    await make_sport(db_session, name=existing, is_active=False)  # a closed sport counts too

    resp = await client_as(await make_staff(db_session)).post(SPORTS, json={"name": typed})

    body = _error(resp, 409, "DUPLICATE_RESOURCE")
    assert existing in body["message"]
    assert await _count(db_session, Sport) == 1


async def test_court_names_that_look_the_same_are_duplicates_within_the_sport(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    await make_venue(db_session, sport, name="Court 1", is_active=False)  # a retired court counts
    client = client_as(await make_staff(db_session))

    circled = await client.post(VENUES, json={"sport_id": sport.id, "name": "court \u2460"})
    spaced = await client.post(VENUES, json={"sport_id": sport.id, "name": "COURT  1"})

    _error(circled, 409, "DUPLICATE_RESOURCE")
    _error(spaced, 409, "DUPLICATE_RESOURCE")
    assert await _count(db_session, Venue) == 1


async def test_renaming_into_another_courts_name_is_a_duplicate_but_own_name_is_fine(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court1 = await make_venue(db_session, sport, name="Court 1")
    await make_venue(db_session, sport, name="Court 2")
    client = client_as(await make_staff(db_session))

    clash = await client.patch(f"{VENUES}/{court1.id}", json={"name": "court 2"})
    own = await client.patch(f"{VENUES}/{court1.id}", json={"name": "COURT 1"})

    _error(clash, 409, "DUPLICATE_RESOURCE")
    assert own.status_code == 200, own.text
    assert own.json()["venue"]["name"] == "COURT 1"


# --- bad types and sizes -------------------------------------------------------------------------


@pytest.mark.parametrize("sport_id", [True, "1", 1.0, 2**31, -(2**31) - 1, None, [1], {"id": 1}])
async def test_add_court_with_a_bad_sport_id_is_a_422(
    db_session: AsyncSession, client_as: ClientAs, sport_id: object
) -> None:
    await make_sport(db_session)

    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": sport_id, "name": "Court 1"}
    )

    _error(resp, 422, "VALIDATION_ERROR")


@pytest.mark.parametrize("sport_id", [0, -1, -(2**31), 2**31 - 1])
async def test_add_court_with_an_int4_sport_id_nobody_has_is_a_404(
    db_session: AsyncSession, client_as: ClientAs, sport_id: int
) -> None:
    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": sport_id, "name": "Court 1"}
    )

    _error(resp, 404, "NOT_FOUND")


@pytest.mark.parametrize("capacity", [10**20, 1.0, None, "1", [2], 50.5])
async def test_add_court_with_a_bad_capacity_type_is_a_422(
    db_session: AsyncSession, client_as: ClientAs, capacity: object
) -> None:
    sport = await make_sport(db_session)

    resp = await client_as(await make_staff(db_session)).post(
        VENUES, json={"sport_id": sport.id, "name": "Court 1", "capacity": capacity}
    )

    _error(resp, 422, "VALIDATION_ERROR")


@pytest.mark.parametrize(("capacity", "status"), [(50, 200), (51, 422), (0, 422), (-5, 422)])
async def test_capacity_edits_keep_the_typo_guard_of_50(
    db_session: AsyncSession, client_as: ClientAs, capacity: int, status: int
) -> None:
    """G31: capacity 1-50; the API keeps capacity editing even though the V1 UI hides it (G30)."""
    court = await make_venue(db_session, capacity=1)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"capacity": capacity}
    )

    assert resp.status_code == status, resp.text
    await db_session.refresh(court)
    assert court.capacity == (capacity if status == 200 else 1)


@pytest.mark.parametrize("body", [[], "x", 5, None, [{"name": "X"}]])
async def test_a_body_that_is_not_an_object_is_a_422(
    db_session: AsyncSession, client_as: ClientAs, body: object
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    client = client_as(await make_staff(db_session))

    for resp in (
        await client.post(SPORTS, json=body),
        await client.patch(f"{SPORTS}/{sport.id}", json=body),
        await client.post(VENUES, json=body),
        await client.patch(f"{VENUES}/{court.id}", json=body),
    ):
        _error(resp, 422, "VALIDATION_ERROR")
    assert await _audits(db_session) == []


async def test_a_body_that_is_not_json_is_a_422(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}",
        content=b'{"is_active": false',
        headers={"Content-Type": "application/json"},
    )

    _error(resp, 422, "VALIDATION_ERROR")
    await db_session.refresh(court)
    assert court.is_active is True


@pytest.mark.parametrize("value", [0, 1, "false", "true"])
async def test_is_active_must_be_a_real_boolean(
    db_session: AsyncSession, client_as: ClientAs, value: object
) -> None:
    court = await make_venue(db_session)
    sport = court.sport_id

    on_court = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": value}
    )
    on_sport = await client_as(await make_staff(db_session)).patch(
        f"{SPORTS}/{sport}", json={"is_active": value}
    )

    _error(on_court, 422, "VALIDATION_ERROR")
    _error(on_sport, 422, "VALIDATION_ERROR")


@pytest.mark.parametrize("path_id", ["abc", "1.5", "-0x1", str(2**31), str(-(2**31) - 1)])
async def test_a_bad_path_id_is_a_422(
    db_session: AsyncSession, client_as: ClientAs, path_id: str
) -> None:
    client = client_as(await make_staff(db_session))

    _error(await client.patch(f"{SPORTS}/{path_id}", json={}), 422, "VALIDATION_ERROR")
    _error(await client.patch(f"{VENUES}/{path_id}", json={}), 422, "VALIDATION_ERROR")


# --- preview -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "query", ["preview=true&preview=false", "preview=false&preview=true", "preview=1&preview=0"]
)
async def test_a_repeated_preview_parameter_never_closes_anything(
    db_session: AsyncSession, client_as: ClientAs, query: str
) -> None:
    """FastAPI reads the last value only, so a repeated ``preview`` is a 422, never a closure."""
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    booking = await make_booking(db_session, await make_student(db_session), court, at(10))
    client = client_as(await make_staff(db_session))

    on_court = await client.patch(f"{VENUES}/{court.id}?{query}", json={"is_active": False})
    on_sport = await client.patch(f"{SPORTS}/{sport.id}?{query}", json={"is_active": False})

    for resp in (on_court, on_sport):
        assert _error(resp, 422, "VALIDATION_ERROR")["message"] == "Send preview only once."
    await db_session.refresh(court)
    await db_session.refresh(booking)
    assert court.is_active is True
    assert booking.status == BookingStatus.CONFIRMED
    assert await _audits(db_session) == []
    assert await _count(db_session, EmailOutbox) == 0


@pytest.mark.parametrize("value", ["maybe", "", "2"])
async def test_a_preview_value_that_is_not_a_boolean_is_a_422(
    db_session: AsyncSession, client_as: ClientAs, value: str
) -> None:
    court = await make_venue(db_session)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}?preview={value}", json={"is_active": False}
    )

    _error(resp, 422, "VALIDATION_ERROR")
    await db_session.refresh(court)
    assert court.is_active is True


async def test_the_preview_lists_exactly_what_closing_then_cancels(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """H23: the "Permanently retire court" popup shows the preview; saving cancels those rows."""
    court = await make_venue(db_session, capacity=2)
    students = [await make_student(db_session, full_name=f"Student {i}") for i in range(2)]
    ids = {
        str((await make_booking(db_session, s, court, at(h, day=d))).id)
        for s in students
        for h, d in ((9, 14), (23, 14), (0, 15), (8, 20))
    }
    client = client_as(await make_staff(db_session))

    preview = await client.patch(f"{VENUES}/{court.id}?preview=true", json={"is_active": False})
    saved = await client.patch(f"{VENUES}/{court.id}", json={"is_active": False})

    assert preview.status_code == 200, preview.text
    listed = preview.json()["bookings"]
    assert {b["booking_id"] for b in listed} == ids
    assert [b["start_time"] for b in listed] == sorted(b["start_time"] for b in listed)
    assert all(b["start_time"].endswith("+05:30") for b in listed)
    assert {b["student_name"] for b in listed} == {"Student 0", "Student 1"}
    assert saved.status_code == 200, saved.text
    [audit] = await _audits(db_session)
    assert set(audit.details["cancelled_booking_ids"]) == ids


# --- time edges ----------------------------------------------------------------------------------


async def test_closing_keeps_a_game_that_ended_exactly_now_and_cancels_one_still_running(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, capacity=2)
    student = await make_student(db_session)
    ended_now = await make_booking(db_session, student, court, at(6))  # 06:00-07:00, now 07:00
    running = await make_booking(
        db_session, student, court, at(6, minute=1), end=at(7, minute=0) + timedelta(seconds=1)
    )

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": False}
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(ended_now)
    await db_session.refresh(running)
    assert ended_now.status == BookingStatus.CONFIRMED
    assert running.status == BookingStatus.CANCELLED_BY_ADMIN


async def test_closing_cancels_bookings_across_ist_midnight_and_far_ahead(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Staff may book beyond the student window (F18); closing still cancels those games."""
    court = await make_venue(db_session)
    student = await make_student(db_session)
    late = await make_booking(db_session, student, court, at(23), end=at(0, day=15))
    far = await make_booking(db_session, student, court, at(10) + timedelta(days=90))
    yesterday = await make_booking(db_session, student, court, at(23, day=13), end=at(0))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": False}
    )

    assert resp.status_code == 200, resp.text
    for booking, status in (
        (late, BookingStatus.CANCELLED_BY_ADMIN),
        (far, BookingStatus.CANCELLED_BY_ADMIN),
        (yesterday, BookingStatus.CONFIRMED),
    ):
        await db_session.refresh(booking)
        assert booking.status == status


async def test_the_capacity_warning_counts_staff_bookings_beyond_the_window(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """F18: staff manual bookings can sit past ``advance_booking_days``; they are upcoming games."""
    await make_settings(db_session, advance_booking_days=7)
    court = await make_venue(db_session, capacity=3)
    far = at(10) + timedelta(days=40)
    for _ in range(3):
        await make_booking(db_session, await make_student(db_session), court, far)

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"capacity": 2}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["warnings"] == [
        "1 upcoming game already has more players than the new limit. "
        "It keeps its spots and shows Full."
    ]


async def test_the_slot_length_warning_counts_a_game_running_over_ist_midnight_as_today(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-14T23:30:00+05:30")
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    await make_booking(db_session, await make_student(db_session), court, at(23), end=at(0, 15))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{SPORTS}/{sport.id}", json={"slot_duration_override": 45}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["warnings"] == ["1 booking later today keeps its original times."]


# --- closing and reopening -----------------------------------------------------------------------


async def test_closing_twice_is_a_quiet_no_op(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    client = client_as(await make_staff(db_session))

    for _ in range(2):
        assert (await client.patch(f"{VENUES}/{court.id}", json={"is_active": False})).is_success
        assert (await client.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})).is_success

    # One row per real change (the clock is frozen, so compare without order).
    assert sorted(a.action_type for a in await _audits(db_session)) == [
        AuditAction.SPORT_UPDATED,
        AuditAction.VENUE_UPDATED,
    ]


async def test_a_retired_court_and_a_closed_sport_leave_the_student_sports_list(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    squash = await make_sport(db_session, name="Squash")
    tennis = await make_sport(db_session, name="Tennis")
    court1 = await make_venue(db_session, squash, name="Court 1")
    court2 = await make_venue(db_session, squash, name="Court 2")
    await make_venue(db_session, tennis, name="Court A")
    admin = client_as(await make_staff(db_session))
    student = client_as(await make_student(db_session))

    await admin.patch(f"{VENUES}/{court1.id}", json={"is_active": False})
    await admin.patch(f"{SPORTS}/{tennis.id}", json={"is_active": False})
    resp = await student.get("/api/v1/sports")

    assert resp.status_code == 200, resp.text
    listed = {s["name"]: [v["id"] for v in s["venues"]] for s in resp.json()}
    assert listed == {"Squash": [court2.id]}


async def test_closing_and_renaming_at_once_names_the_court_students_knew(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, name="Court 2")
    booking = await make_booking(db_session, await make_student(db_session), court, at(10))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": False, "name": "Court 2 (old)"}
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(booking)
    assert booking.cancellation_reason == "The sports office has closed Court 2 for bookings."
    [audit] = await _audits(db_session)
    assert audit.details["before"] == {"name": "Court 2", "is_active": True}
    assert audit.details["after"] == {"name": "Court 2 (old)", "is_active": False}


async def test_closing_with_a_capacity_change_cancels_and_warns_about_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    court = await make_venue(db_session, capacity=3)
    for _ in range(3):
        await make_booking(db_session, await make_student(db_session), court, at(10))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{VENUES}/{court.id}", json={"is_active": False, "capacity": 1}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["warnings"] == []
    assert await _count(db_session, EmailOutbox) == 3


async def test_a_student_with_bookings_on_two_courts_of_a_closed_sport_gets_one_email(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, name="Squash")
    court_a = await make_venue(db_session, sport)
    court_b = await make_venue(db_session, sport)
    student = await make_student(db_session)
    await make_booking(db_session, student, court_a, at(10))
    await make_booking(db_session, student, court_b, at(12))

    resp = await client_as(await make_staff(db_session)).patch(
        f"{SPORTS}/{sport.id}", json={"is_active": False}
    )

    assert resp.status_code == 200, resp.text
    [email] = (await db_session.scalars(select(EmailOutbox))).all()
    assert email.payload["reason"] == "The sports office has closed Squash for bookings."
    assert len(email.payload["bookings"]) == 2


async def test_a_court_under_a_closed_sport_may_be_closed_but_not_reopened(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session, is_active=False)
    court = await make_venue(db_session, sport)
    client = client_as(await make_staff(db_session))

    closed = await client.patch(f"{VENUES}/{court.id}", json={"is_active": False})
    reopened = await client.patch(f"{VENUES}/{court.id}", json={"is_active": True})

    assert closed.status_code == 200, closed.text
    _error(reopened, 409, "SPORT_INACTIVE")
    await db_session.refresh(court)
    assert court.is_active is False


async def test_a_new_closed_sport_takes_no_courts_until_opened(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """R2: "Add new sport" then "Add new court"; a sport added closed refuses courts."""
    client = client_as(await make_staff(db_session))

    sport = await client.post(SPORTS, json={"name": "Pickleball", "is_active": False})
    refused = await client.post(VENUES, json={"sport_id": sport.json()["id"], "name": "Court 1"})
    await client.patch(f"{SPORTS}/{sport.json()['id']}", json={"is_active": True})
    added = await client.post(VENUES, json={"sport_id": sport.json()["id"], "name": "Court 1"})

    assert sport.status_code == 201, sport.text
    _error(refused, 409, "SPORT_INACTIVE")
    assert added.status_code == 201, added.text
    assert added.json()["capacity"] == 1  # A4: a whole court unless told otherwise


async def test_a_court_added_closed_has_no_bookings_and_can_be_opened(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    client = client_as(await make_staff(db_session))

    added = await client.post(
        VENUES, json={"sport_id": sport.id, "name": "Court 9", "is_active": False}
    )
    opened = await client.patch(f"{VENUES}/{added.json()['id']}", json={"is_active": True})

    assert added.status_code == 201, added.text
    assert added.json()["is_active"] is False
    assert opened.status_code == 200, opened.text
    assert opened.json()["venue"]["is_active"] is True


# --- callers -------------------------------------------------------------------------------------


async def _every_mutation(client: Any, sport: Sport, court: Venue) -> list[Any]:
    return [
        await client.post(SPORTS, json={"name": "Squash"}),
        await client.patch(f"{SPORTS}/{sport.id}", json={"is_active": False}),
        await client.post(VENUES, json={"sport_id": sport.id, "name": "Court 9"}),
        await client.patch(f"{VENUES}/{court.id}", json={"is_active": False}),
    ]


async def test_a_signed_out_caller_is_refused_everywhere(
    db_session: AsyncSession, client: Any
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)

    assert (await client.get(SPORTS)).status_code in (401, 403)
    for resp in await _every_mutation(client, sport, court):
        assert resp.status_code in (401, 403), resp.text
    assert await _count(db_session, Sport) == 1
    await db_session.refresh(court)
    assert court.is_active is True


async def test_a_super_admin_without_the_csrf_header_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    court = await make_venue(db_session, sport)
    booking = await make_booking(db_session, await make_student(db_session), court, at(10))
    client = client_as(await make_staff(db_session))
    del client.headers["X-CSRF-Token"]

    for resp in await _every_mutation(client, sport, court):
        assert resp.status_code == 403, resp.text
        assert resp.json()["error_code"].startswith("CSRF"), resp.text
    assert (await client.get(SPORTS)).status_code == 200  # reads need no CSRF token
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await _audits(db_session) == []


@pytest.mark.parametrize("role", [Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_other_staff_cannot_preview_a_closure_either(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    court = await make_venue(db_session)
    await make_booking(db_session, await make_student(db_session), court, at(10))

    resp = await client_as(await make_staff(db_session, role=role)).patch(
        f"{VENUES}/{court.id}?preview=true", json={"is_active": False}
    )

    body = _error(resp, 403, "FORBIDDEN_ROLE")
    assert "student" not in str(body).lower()


async def test_a_demoted_super_admin_is_refused_on_the_next_request(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Role is read from the database on every request (G35)."""
    admin = await make_staff(db_session)
    client = client_as(admin)
    assert (await client.get(SPORTS)).status_code == 200
    admin.role = Role.RECEPTION_ADMIN
    await db_session.flush()

    _error(await client.post(SPORTS, json={"name": "Squash"}), 403, "FORBIDDEN_ROLE")


async def test_the_audit_row_records_the_actor_and_role(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).post(SPORTS, json={"name": "Squash"})

    assert resp.status_code == 201, resp.text
    [audit] = await _audits(db_session)
    assert audit.actor_id == admin.id
    assert audit.target_id == str(resp.json()["id"])
    assert audit.details["after"]["name"] == "Squash"


async def test_no_booking_is_left_confirmed_on_a_closed_court(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    courts = [await make_venue(db_session, sport) for _ in range(3)]
    for court in courts:
        for hour in (9, 10, 11):
            await make_booking(db_session, await make_student(db_session), court, at(hour))
    client = client_as(await make_staff(db_session))

    await client.patch(f"{VENUES}/{courts[0].id}", json={"is_active": False})
    await client.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})

    left = await db_session.scalar(
        select(func.count())
        .select_from(Booking)
        .where(Booking.status == BookingStatus.CONFIRMED, Booking.end_time > at(7))
    )
    assert left == 0
    by_action = {a.action_type: a for a in await _audits(db_session)}
    court_ids = set(by_action[AuditAction.VENUE_UPDATED].details["cancelled_booking_ids"])
    sport_ids = set(by_action[AuditAction.SPORT_UPDATED].details["cancelled_booking_ids"])
    assert len(court_ids) == 3
    assert len(sport_ids) == 6
    assert not court_ids & sport_ids  # each booking cancelled (and emailed) once
