"""Activity log search finds a sport by the name its line shows (review of #354, round 4).

SAD-09 made each sport line keep the name it was written with (``details.after.name``, else
``details.sport_name``). Search still matched only today's name, so after renaming Squash to
Racquetball, searching "Squash" found none of the lines that say "Squash", and searching
"Racquetball" returned lines that don't contain it. Search now reads the same names as the line:
the stored name, the rename's old name, and today's name only for rows that stored none.
"""

import csv
import io
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, User
from app.models.enums import AuditAction, AuditTarget, Role
from tests.conftest import ClientAs
from tests.factories import make_settings, make_sport, make_staff, make_venue

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/audit-logs"
BASE = datetime(2026, 12, 11, 10, 30, tzinfo=UTC)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(
        db_session, role=Role.SUPER_ADMIN, full_name="Sonia Mehta", email="sonia.m@ahduni.edu.in"
    )


async def _search(client: httpx.AsyncClient, q: str) -> list[str]:
    response = await client.get(PATH, params={"q": q, "page_size": "100"})
    assert response.status_code == 200, response.text
    return [item["summary"] for item in response.json()["items"]]


async def _csv_search(client: httpx.AsyncClient, q: str) -> list[str]:
    response = await client.get(PATH, params={"q": q, "format": "csv"})
    assert response.status_code == 200, response.text
    rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))
    return [row[3] for row in rows[1:]]  # "What happened"


async def _squash_renamed(client: httpx.AsyncClient) -> None:
    """The real write path: add Squash with 4 courts, lower to 2, close it, rename it."""
    response = await client.post("/api/v1/admin/sports", json={"name": "Squash", "court_count": 4})
    assert response.status_code == 201, response.text
    sport_path = f"/api/v1/admin/sports/{response.json()['id']}"
    for body in ({"court_count": 2}, {"is_active": False}, {"name": "Racquetball"}):
        response = await client.patch(sport_path, json=body)
        assert response.status_code == 200, (body, response.text)


SQUASH_LINES = [
    "Sonia Mehta renamed Squash to Racquetball",
    "Sonia Mehta closed Squash (no bookings cancelled)",
    "Sonia Mehta changed Squash from 4 to 2 courts (no bookings cancelled)",
    "Sonia Mehta added the sport Squash with 4 courts",
]


async def test_the_old_name_finds_every_line_that_shows_it(
    client_as: ClientAs, admin: User
) -> None:
    client = client_as(admin)
    await _squash_renamed(client)

    assert await _search(client, "Squash") == SQUASH_LINES
    assert await _search(client, "squa") == SQUASH_LINES  # any case, part of the name
    assert await _csv_search(client, "Squash") == SQUASH_LINES


async def test_the_new_name_finds_only_the_lines_that_show_it(
    client_as: ClientAs, admin: User
) -> None:
    client = client_as(admin)
    await _squash_renamed(client)

    found = await _search(client, "Racquetball")

    assert found == ["Sonia Mehta renamed Squash to Racquetball"]
    assert await _csv_search(client, "Racquetball") == found
    # A later line about the sport shows (and is found by) the new name.
    sports = (await client.get("/api/v1/admin/sports")).json()
    racquetball = next(sport for sport in sports if sport["name"] == "Racquetball")
    response = await client.patch(
        f"/api/v1/admin/sports/{racquetball['id']}", json={"is_active": True}
    )
    assert response.status_code == 200, response.text
    assert await _search(client, "Racquetball") == [
        "Sonia Mehta reopened Racquetball",
        "Sonia Mehta renamed Squash to Racquetball",
    ]


async def test_every_result_shows_what_was_searched(client_as: ClientAs, admin: User) -> None:
    client = client_as(admin)
    await _squash_renamed(client)

    for q in ("Squash", "Racquetball", "quet", "SQUASH"):
        for line in await _search(client, q):
            assert q.lower() in line.lower(), (q, line)


async def _row(
    db: AsyncSession,
    actor: User,
    sport_id: int,
    details: dict[str, Any],
    at: datetime,
    action: str = AuditAction.SPORT_UPDATED,
) -> AuditLog:
    """A row on a sport with a chosen time (tests only: app code uses ``record_audit``)."""
    row = AuditLog(
        actor_id=actor.id,
        action_type=str(action),
        target_type=str(AuditTarget.SPORT),
        target_id=str(sport_id),
        details=details,
        created_at=at,
    )
    db.add(row)
    await db.flush()
    return row


async def test_rows_written_before_the_name_was_stored_are_found_by_todays_name(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session, name="Shuttle Badminton")  # today's name
    closed = {"before": {"is_active": True}, "after": {"is_active": False}}
    await _row(db_session, admin, sport.id, {**closed, "sport_name": "Badminton"}, BASE)
    # Written before the name was stored: its line shows today's name.
    await _row(db_session, admin, sport.id, closed, BASE + timedelta(minutes=1))
    client = client_as(admin)

    assert await _search(client, "Shuttle") == ["Sonia Mehta closed Shuttle Badminton"]
    assert await _search(client, "Badminton") == [
        "Sonia Mehta closed Shuttle Badminton",
        "Sonia Mehta closed Badminton",
    ]


async def test_stored_names_are_matched_as_shown_blank_and_spaced_names_and_wildcards(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session, name="Pickleball")
    closed = {"before": {"is_active": True}, "after": {"is_active": False}}
    # A blank stored name is no name: the line falls back to today's name, and so does search.
    await _row(db_session, admin, sport.id, {**closed, "sport_name": "  "}, BASE)
    # Spaces around a stored name are not shown, so they don't stop a match either.
    courts = {"before": {"court_count": 4}, "after": {"court_count": 2}, "sport_name": " 100% Fit "}
    await _row(db_session, admin, sport.id, courts, BASE + timedelta(minutes=1))
    client = client_as(admin)

    assert await _search(client, "Pickleball") == ["Sonia Mehta closed Pickleball"]
    assert await _search(client, "100% Fit") == ["Sonia Mehta changed 100% Fit from 4 to 2 courts"]
    # % and _ are matched literally, never as wildcards.
    assert await _search(client, "0%") == ["Sonia Mehta changed 100% Fit from 4 to 2 courts"]
    assert await _search(client, "1_0") == []


async def test_a_stored_label_is_matched_as_it_shows(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session, name="Racquetball")
    # A stored label wins over the live row on screen ("closed Old squash"), and in search.
    await _row(
        db_session,
        admin,
        sport.id,
        {"target_label": "Old squash", "after": {"is_active": False}},
        BASE,
    )
    client = client_as(admin)

    assert await _search(client, "Old squash") == ["Sonia Mehta closed Old squash"]
    assert await _search(client, "Racquetball") == []


async def test_an_action_this_code_does_not_name_still_matches_todays_name(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """Rows from newer code (an unknown action) keep matching the live sport, as before."""
    sport = await make_sport(db_session, name="Squash")
    await _row(db_session, admin, sport.id, {}, BASE, action="SOMETHING_NEW")

    assert len(await _search(client_as(admin), "Squash")) == 1


async def test_courts_and_people_are_found_as_before(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    client = client_as(admin)
    await _squash_renamed(client)
    squash = (await client.get("/api/v1/admin/sports")).json()
    assert any(sport["name"] == "Racquetball" for sport in squash)
    tennis = await make_sport(db_session, name="Lawn Tennis")
    await make_venue(db_session, tennis, name="Court 1")

    # The actor's name finds every line they wrote.
    assert await _search(client, "Sonia") == SQUASH_LINES
