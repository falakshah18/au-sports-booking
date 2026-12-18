"""Attacks on ``/api/v1/admin/sports`` (ADR-014), kept as regressions.

Who may call it (Super admin only, with CSRF), bad types and sizes, names that are not plain text
or look like another sport's, a number of courts that is zero, huge or not a number, repeated
query parameters, and a retirement of every court of a busy sport. Clock: Monday 2026-12-14
07:00 IST.
"""

import json
from datetime import datetime
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, Sport, User, Venue
from app.models.enums import BookingStatus, Role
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
NOW = "2026-12-14T07:00:00+05:30"


def at(hour: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, hour, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _setup(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)


@pytest.fixture
async def super_admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN)


@pytest.fixture
async def admin(super_admin: User, client_as: ClientAs) -> httpx.AsyncClient:
    return client_as(super_admin)


async def _count(db: AsyncSession, model: type[Any]) -> int:
    return (await db.scalar(select(func.count()).select_from(model))) or 0


def _error(resp: Any, status: int, code: str) -> dict[str, Any]:
    assert resp.status_code == status, resp.text
    body: dict[str, Any] = resp.json()
    assert body["error_code"] == code, body
    return body


async def _untouched(db: AsyncSession, sports: int, venues: int) -> None:
    assert await _count(db, Sport) == sports
    assert await _count(db, Venue) == venues
    assert await _count(db, AuditLog) == 0
    assert await _count(db, EmailOutbox) == 0


async def _sport_with_courts(db: AsyncSession, count: int, name: str = "Badminton") -> Sport:
    sport = await make_sport(db, name=name)
    for n in range(1, count + 1):
        await make_venue(db, sport, name=f"Court {n}", capacity=1)
    return sport


# --- who may call it -----------------------------------------------------------------------------

CALLS: list[tuple[str, str, dict[str, Any] | None]] = [
    ("GET", SPORTS, None),
    ("POST", SPORTS, {"name": "Squash", "court_count": 2}),
    ("PATCH", f"{SPORTS}/{{id}}", {"court_count": 1}),
    ("PATCH", f"{SPORTS}/{{id}}?preview=true", {"is_active": False}),
]


@pytest.mark.parametrize(("method", "path", "body"), CALLS)
async def test_an_admin_is_refused_everything_and_nothing_changes(
    db_session: AsyncSession,
    client_as: ClientAs,
    method: str,
    path: str,
    body: dict[str, Any] | None,
) -> None:
    sport = await _sport_with_courts(db_session, 2)
    admin = client_as(await make_staff(db_session, role=Role.ADMIN))

    resp = await admin.request(method, path.format(id=sport.id), json=body)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    await _untouched(db_session, 1, 2)


@pytest.mark.parametrize(("method", "path", "body"), CALLS)
async def test_a_student_is_refused_everything_and_nothing_changes(
    db_session: AsyncSession,
    client_as: ClientAs,
    method: str,
    path: str,
    body: dict[str, Any] | None,
) -> None:
    sport = await _sport_with_courts(db_session, 2)
    student = client_as(await make_student(db_session))

    resp = await student.request(method, path.format(id=sport.id), json=body)

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")
    await _untouched(db_session, 1, 2)


@pytest.mark.parametrize(("method", "path", "body"), CALLS)
async def test_a_signed_out_caller_is_unauthenticated(
    db_session: AsyncSession,
    client: httpx.AsyncClient,
    test_config: AppConfig,
    method: str,
    path: str,
    body: dict[str, Any] | None,
) -> None:
    sport = await _sport_with_courts(db_session, 2)

    resp = await client.request(
        method,
        path.format(id=sport.id),
        json=body,
        headers={"Origin": test_config.CORS_ORIGINS[0]},
    )

    assert resp.status_code in {401, 403}
    assert resp.json()["error_code"] in {"UNAUTHENTICATED", "CSRF_FAILED"}
    await _untouched(db_session, 1, 2)


@pytest.mark.parametrize(
    ("method", "path", "body"), [c for c in CALLS if c[0] in {"POST", "PATCH"}]
)
async def test_a_write_without_the_csrf_token_or_with_a_foreign_origin_is_refused(
    db_session: AsyncSession,
    admin: httpx.AsyncClient,
    method: str,
    path: str,
    body: dict[str, Any] | None,
) -> None:
    sport = await _sport_with_courts(db_session, 2)
    url = path.format(id=sport.id)

    no_token = await admin.request(method, url, json=body, headers={"X-CSRF-Token": ""})
    foreign = await admin.request(
        method, url, json=body, headers={"Origin": "https://evil.example"}
    )

    for resp in (no_token, foreign):
        assert (resp.status_code, resp.json()["error_code"]) == (403, "CSRF_FAILED")
    await _untouched(db_session, 1, 2)


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
async def test_there_is_no_delete_and_no_replace(
    db_session: AsyncSession, admin: httpx.AsyncClient, method: str
) -> None:
    sport = await _sport_with_courts(db_session, 2)

    for url in (SPORTS, f"{SPORTS}/{sport.id}"):
        resp = await admin.request(method, url, json={"name": "x", "court_count": 1})
        assert resp.status_code == 405

    await _untouched(db_session, 1, 2)


@pytest.mark.parametrize(
    "path", ["/api/v1/admin/venues", "/api/v1/admin/courts", "/api/v1/admin/programs"]
)
async def test_there_is_no_per_court_or_programme_endpoint(
    admin: httpx.AsyncClient, path: str
) -> None:
    assert (await admin.get(path)).status_code == 404
    assert (await admin.post(path, json={})).status_code in {404, 405}


# --- names ---------------------------------------------------------------------------------------


def _json_name(name: str, **fields: object) -> bytes:
    """A JSON body with ``name``; ``\\ud800`` stays a JSON escape (httpx cannot encode one)."""
    body = json.dumps({**fields, "name": name}, ensure_ascii=True)
    return body.replace("\\\\u", "\\u").encode()


BAD_NAMES = [
    "",
    "   ",
    "\u200b\u200b",  # only invisible characters
    "\u00a0\u3000",  # only no-break and ideographic spaces
    "\u3164",  # Hangul filler
    "Bad\u0000minton",  # NUL: PostgreSQL TEXT cannot hold it
    "Bad\nminton",
    "Bad\u202eminton",  # direction override
    "Bad\u2066minton",  # direction isolate
    "\\ud800Squash",  # a lone surrogate (sent as a JSON escape)
    "x" * 51,
    "\u0958" * 26,  # 26 typed, 52 once composed (NFC)
    "B\u0430dminton",  # Latin with a Cyrillic a
    "Hockey\u03bf",  # Latin with a Greek omicron
]


@pytest.mark.parametrize("name", BAD_NAMES)
async def test_a_bad_name_is_a_422_never_a_500_on_add(
    db_session: AsyncSession, admin: httpx.AsyncClient, name: str
) -> None:
    resp = await admin.post(SPORTS, content=_json_name(name, court_count=2))

    _error(resp, 422, "VALIDATION_ERROR")
    await _untouched(db_session, 0, 0)


@pytest.mark.parametrize("name", BAD_NAMES)
async def test_a_bad_name_is_a_422_never_a_500_on_rename(
    db_session: AsyncSession, admin: httpx.AsyncClient, name: str
) -> None:
    sport = await _sport_with_courts(db_session, 1)

    resp = await admin.patch(f"{SPORTS}/{sport.id}", content=_json_name(name))

    _error(resp, 422, "VALIDATION_ERROR")
    await db_session.refresh(sport)
    assert sport.name == "Badminton"
    assert await _count(db_session, AuditLog) == 0


@pytest.mark.parametrize(
    "lookalike",
    [
        "BADMINTON",
        "badminton\u00a0",
        "Bad\u200bminton",
        "Bad\u00adminton",  # soft hyphen
        "\uff22\uff41dminton",  # fullwidth letters
        "Badminton\u200d",
        "bad\u2060minton",
    ],
)
async def test_a_name_that_looks_like_an_existing_sport_is_a_duplicate(
    db_session: AsyncSession, admin: httpx.AsyncClient, lookalike: str
) -> None:
    await _sport_with_courts(db_session, 1)

    resp = await admin.post(SPORTS, json={"name": lookalike, "court_count": 1})

    _error(resp, 409, "DUPLICATE_RESOURCE")
    assert await _count(db_session, Sport) == 1


async def test_odd_but_valid_names_are_stored_as_typed(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    names = ["Hockey \U0001f3d1", "બેડમિન્ટન", "Бадминтон", 'Squash <b>&</b> "x"', "a" * 50]
    for name in names:
        resp = await admin.post(SPORTS, json={"name": name, "court_count": 1})
        assert (resp.status_code, resp.json()["name"]) == (201, name)


# --- the number of courts ------------------------------------------------------------------------

BAD_COUNTS: list[Any] = [
    0,
    -1,
    21,
    10**9,
    2**31,
    2**63,
    1.5,
    2.0,
    "3",
    "",
    [],
    {},
    True,
    False,
    None,
]


@pytest.mark.parametrize("count", BAD_COUNTS)
async def test_a_bad_number_of_courts_is_a_422_on_add(
    db_session: AsyncSession, admin: httpx.AsyncClient, count: Any
) -> None:
    resp = await admin.post(SPORTS, json={"name": "Squash", "court_count": count})

    _error(resp, 422, "VALIDATION_ERROR")
    await _untouched(db_session, 0, 0)


@pytest.mark.parametrize("count", BAD_COUNTS)
async def test_a_bad_number_of_courts_is_a_422_on_change_and_changes_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient, count: Any
) -> None:
    sport = await _sport_with_courts(db_session, 3)
    student = await make_student(db_session)
    court = (await db_session.scalars(select(Venue))).first()
    assert court is not None
    booking = await make_booking(db_session, student, court, at(9))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": count})

    _error(resp, 422, "VALIDATION_ERROR")
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await _count(db_session, Venue) == 3
    assert await _count(db_session, AuditLog) == 0
    assert await _count(db_session, EmailOutbox) == 0


async def test_the_most_courts_a_sport_can_have_is_20(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    resp = await admin.post(SPORTS, json={"name": "Squash", "court_count": 20})

    assert resp.status_code == 201
    assert resp.json()["court_count"] == 20
    assert await _count(db_session, Venue) == 20
    _error(
        await admin.patch(f"{SPORTS}/{resp.json()['id']}", json={"court_count": 21}),
        422,
        "VALIDATION_ERROR",
    )


async def test_going_to_no_courts_is_not_allowed_closing_the_sport_is_how(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport = await _sport_with_courts(db_session, 2)

    _error(
        await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 0}), 422, "VALIDATION_ERROR"
    )

    assert (await admin.patch(f"{SPORTS}/{sport.id}", json={"is_active": False})).status_code == 200


# --- bodies and parameters -----------------------------------------------------------------------


@pytest.mark.parametrize(
    "extra", [{"capacity": 4}, {"venues": []}, {"spots": 4}, {"programme": "BTech"}, {"id": 1}]
)
async def test_no_capacity_spots_or_other_field_is_accepted(
    db_session: AsyncSession, admin: httpx.AsyncClient, extra: dict[str, Any]
) -> None:
    sport = await _sport_with_courts(db_session, 1)

    add = await admin.post(SPORTS, json={"name": "Squash", "court_count": 1, **extra})
    change = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 2, **extra})

    _error(add, 422, "VALIDATION_ERROR")
    _error(change, 422, "VALIDATION_ERROR")
    await _untouched(db_session, 1, 1)


@pytest.mark.parametrize(
    "body", [{}, {"name": None}, {"is_active": None}, {"is_active": "false"}, {"is_active": 0}]
)
async def test_an_update_needs_a_real_change_and_never_takes_null(
    db_session: AsyncSession, admin: httpx.AsyncClient, body: dict[str, Any]
) -> None:
    sport = await _sport_with_courts(db_session, 2)

    _error(await admin.patch(f"{SPORTS}/{sport.id}", json=body), 422, "VALIDATION_ERROR")

    await _untouched(db_session, 1, 2)


@pytest.mark.parametrize("raw", ["not json", "[]", '"x"', "null", "{"])
async def test_a_body_that_is_not_an_object_is_a_422(
    db_session: AsyncSession, admin: httpx.AsyncClient, raw: str
) -> None:
    sport = await _sport_with_courts(db_session, 1)

    for method, url in (("POST", SPORTS), ("PATCH", f"{SPORTS}/{sport.id}")):
        resp = await admin.request(
            method, url, content=raw, headers={"Content-Type": "application/json"}
        )
        _error(resp, 422, "VALIDATION_ERROR")


@pytest.mark.parametrize("sport_id", ["0x1", "abc", "1.5", "-1", str(2**31), str(2**63), " 1"])
async def test_a_bad_id_is_a_422_or_404_never_a_500(
    admin: httpx.AsyncClient, sport_id: str
) -> None:
    resp = await admin.patch(f"{SPORTS}/{sport_id}", json={"court_count": 2})

    assert resp.status_code in {404, 422}


@pytest.mark.parametrize("query", ["preview=true&preview=false", "preview=false&preview=true"])
async def test_a_repeated_preview_parameter_is_a_422_and_saves_nothing(
    db_session: AsyncSession, admin: httpx.AsyncClient, query: str
) -> None:
    sport = await _sport_with_courts(db_session, 3)

    resp = await admin.patch(f"{SPORTS}/{sport.id}?{query}", json={"court_count": 1})

    _error(resp, 422, "VALIDATION_ERROR")
    await _untouched(db_session, 1, 3)


async def test_a_preview_value_that_is_not_a_boolean_is_a_422(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport = await _sport_with_courts(db_session, 3)

    resp = await admin.patch(f"{SPORTS}/{sport.id}?preview=maybe", json={"court_count": 1})

    _error(resp, 422, "VALIDATION_ERROR")
    await _untouched(db_session, 1, 3)


# --- many bookings -------------------------------------------------------------------------------


async def test_retiring_nineteen_courts_of_a_busy_sport_emails_each_student_once(
    db_session: AsyncSession, admin: httpx.AsyncClient
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    courts = [
        await make_venue(db_session, sport, name=f"Court {n}", capacity=1) for n in range(1, 21)
    ]
    students = [await make_student(db_session) for _ in range(3)]
    for court in courts:
        for hour, student in enumerate(students, start=8):
            await make_booking(db_session, student, court, at(hour, day=15))

    resp = await admin.patch(f"{SPORTS}/{sport.id}", json={"court_count": 1})

    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert (body["cancelled_bookings_count"], body["cancelled_students_count"]) == (57, 3)
    emails = list((await db_session.scalars(select(EmailOutbox))).all())
    assert len(emails) == 3
    for email in emails:
        assert "Court 1" not in email.payload["reason"]
        assert email.payload["reason"].startswith(
            "The sports office has closed Court 2, Court 3 and 17 other courts"
        )
        assert len(email.payload["bookings"]) == 19
    remaining = await db_session.scalar(
        select(func.count()).where(Booking.status == BookingStatus.CONFIRMED)
    )
    assert remaining == 3
