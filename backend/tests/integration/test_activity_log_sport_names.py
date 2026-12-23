"""SAD-09, second half: older Activity log lines keep a sport's name after a rename (#354).

Raters (22 Dec 2026): an activity log must not rewrite older lines. Renaming a sport rewrote its
"added the sport" line, which #354 fixed with the row's own ``after.name``. A close-only or
court-count-only row stores no name, so it still read "closed <today's name>", on the page and in
the CSV / Excel download (review of #354, 23 Dec 2026). Every ``SPORT_UPDATED`` row now stores the
name it was written with (``details.sport_name``), and the sentence uses it.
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


async def _summaries(client: httpx.AsyncClient) -> list[str]:
    response = await client.get(PATH, params={"target_type": "sport"})
    assert response.status_code == 200, response.text
    return [item["summary"] for item in response.json()["items"]]


async def _csv_summaries(client: httpx.AsyncClient) -> list[str]:
    response = await client.get(PATH, params={"target_type": "sport", "format": "csv"})
    assert response.status_code == 200, response.text
    rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))
    return [row[3] for row in rows[1:]]  # "What happened"


async def test_close_and_court_lines_written_before_a_rename_keep_the_old_name(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """The real write path: three PATCHes, then the log, on the page and in the download."""
    squash = await make_sport(db_session, name="Squash")
    for n in range(1, 5):
        await make_venue(db_session, squash, name=f"Squash Court {n}")
    client = client_as(admin)
    sport_path = f"/api/v1/admin/sports/{squash.id}"

    for body in ({"court_count": 2}, {"is_active": False}, {"name": "Shuttle Squash"}):
        response = await client.patch(sport_path, json=body)
        assert response.status_code == 200, (body, response.text)

    lines = await _summaries(client)
    expected = [
        "Sonia Mehta renamed Squash to Shuttle Squash",
        "Sonia Mehta closed Squash (no bookings cancelled)",
        "Sonia Mehta changed Squash from 4 to 2 courts (no bookings cancelled)",
    ]
    assert lines == expected
    assert await _csv_summaries(client) == expected


async def _row(
    db: AsyncSession, actor: User, sport_id: int, details: dict[str, Any], at: datetime
) -> AuditLog:
    """A SPORT_UPDATED row with a chosen time (tests only: app code uses ``record_audit``)."""
    row = AuditLog(
        actor_id=actor.id,
        action_type=str(AuditAction.SPORT_UPDATED),
        target_type=str(AuditTarget.SPORT),
        target_id=str(sport_id),
        details=details,
        created_at=at,
    )
    db.add(row)
    await db.flush()
    return row


async def test_the_log_reads_the_stored_name_and_only_older_rows_fall_back(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """The read path on its own, with rows as the service writes them now and as it did before."""
    sport = await make_sport(db_session, name="Shuttle Badminton")  # today's name
    closed = {"before": {"is_active": True}, "after": {"is_active": False}}
    await _row(db_session, admin, sport.id, {**closed, "sport_name": "Badminton"}, BASE)
    courts = {"before": {"court_count": 4}, "after": {"court_count": 2}, "sport_name": "Badminton"}
    await _row(db_session, admin, sport.id, courts, BASE + timedelta(minutes=1))
    # Written before the name was stored: the only line that shows today's name.
    await _row(db_session, admin, sport.id, closed, BASE + timedelta(minutes=2))

    assert await _summaries(client_as(admin)) == [
        "Sonia Mehta closed Shuttle Badminton",
        "Sonia Mehta changed Badminton from 4 to 2 courts",
        "Sonia Mehta closed Badminton",
    ]
