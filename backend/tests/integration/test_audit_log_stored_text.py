"""Activity log search reads stored names and labels as the line does (review of #354, round 5).

The line reads a stored name or label only when it is a non-blank JSON string
(``audit_summaries._text``, ``activity_log._stored_label``: ``isinstance(value, str)`` and
``value.strip()``). Search read every JSON value as text, so ``->>`` turned 123 into "123": a row
with a number, object, array, ``true`` or JSON null, or only Unicode spaces (U+3000, a tab), left
the "today's name" match and was found by text its line never shows. Rows like these come only
from hand-written or migrated data (``record_audit`` always stores a cleaned string), the same
rows ``test_a_stored_label_that_is_not_text_is_ignored`` lists.
"""

from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, User
from app.models.enums import AuditAction, AuditTarget, Role
from tests.conftest import ClientAs
from tests.factories import make_settings, make_sport, make_staff

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/audit-logs"
BASE = datetime(2026, 12, 11, 10, 30, tzinfo=UTC)

# Stored values the line treats as no name at all.
NOT_A_NAME: list[Any] = [
    123,
    4.5,
    {"a": 1},
    ["x"],
    [],
    {},
    True,
    False,
    None,
    "",
    "   ",
    "\u3000",
    "\t\n",
]


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    # A name and email with none of the letters searched below, so only the rows' own text counts.
    return await make_staff(
        db_session, role=Role.SUPER_ADMIN, full_name="Rohini Iyer", email="r.iyer@ahduni.edu.in"
    )


async def _found(client: httpx.AsyncClient, q: str) -> list[dict[str, Any]]:
    response = await client.get(PATH, params={"q": q, "page_size": "100"})
    assert response.status_code == 200, response.text
    items: list[dict[str, Any]] = response.json()["items"]
    return items


async def _csv_count(client: httpx.AsyncClient, q: str) -> int:
    response = await client.get(PATH, params={"q": q, "format": "csv"})
    assert response.status_code == 200, response.text
    return len(response.content.decode("utf-8-sig").splitlines()) - 1


async def _row(
    db: AsyncSession,
    actor: User,
    target_id: object,
    details: dict[str, Any],
    minute: int,
    *,
    action: str = AuditAction.SPORT_UPDATED,
    target_type: str = AuditTarget.SPORT,
) -> AuditLog:
    """A hand-written row (tests only: app code uses ``record_audit``)."""
    row = AuditLog(
        actor_id=actor.id,
        action_type=str(action),
        target_type=str(target_type),
        target_id=str(target_id),
        details=details,
        created_at=BASE - timedelta(minutes=minute),
    )
    db.add(row)
    await db.flush()
    return row


async def test_a_label_that_is_not_text_still_finds_the_row_by_todays_name(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """The rows of test_a_stored_label_that_is_not_text_is_ignored, and more, searched."""
    squash = await make_sport(db_session, name="Squash")
    for minute, label in enumerate(NOT_A_NAME):
        await _row(db_session, admin, squash.id, {"target_label": label}, minute)
    client = client_as(admin)

    found = await _found(client, "Squash")

    assert len(found) == len(NOT_A_NAME)
    assert {item["summary"] for item in found} == {"Rohini Iyer changed the sport Squash"}
    assert {item["target_label"] for item in found} == {"Squash"}
    assert await _csv_count(client, "Squash") == len(NOT_A_NAME)
    # Nor is a row found by the text of a value its line never shows.
    for q in ("123", "4.5", "true", "false", "null", '"a"'):
        assert await _found(client, q) == [], q


async def test_a_sport_name_or_new_name_that_is_not_text_falls_back_as_the_line_does(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    squash = await make_sport(db_session, name="Squash")
    closed = {"before": {"is_active": True}, "after": {"is_active": False}}
    minute = 0
    for value in NOT_A_NAME:
        await _row(db_session, admin, squash.id, {**closed, "sport_name": value}, minute)
        minute += 1
        after = {"is_active": False, "name": value}
        await _row(db_session, admin, squash.id, {"before": {}, "after": after}, minute)
        minute += 1
    client = client_as(admin)

    found = await _found(client, "Squash")

    assert len(found) == 2 * len(NOT_A_NAME)
    assert {item["summary"] for item in found} == {"Rohini Iyer closed Squash"}
    for q in ("123", "4.5", "true", "false", "null"):
        assert await _found(client, q) == [], q


async def test_a_new_name_that_is_not_text_leaves_the_stored_sport_name(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    squash = await make_sport(db_session, name="Squash")
    for minute, value in enumerate([5, {"a": 1}, None, "\u3000"]):
        details = {"after": {"is_active": False, "name": value}, "sport_name": "Old squash"}
        await _row(db_session, admin, squash.id, details, minute)
    client = client_as(admin)

    found = await _found(client, "Old squash")

    assert len(found) == 4
    assert {item["summary"] for item in found} == {"Rohini Iyer closed Old squash"}
    # The stored name is shown, so today's name alone doesn't find these lines.
    assert await _found(client, "Squash") == found


async def test_an_old_name_is_matched_only_when_the_line_shows_a_rename(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    sport = await make_sport(db_session, name="Racquetball")
    # A new name that is not text: no rename clause, so the old name is not on the line.
    await _row(db_session, admin, sport.id, {"before": {"name": "Squash"}, "after": {"name": 5}}, 0)
    # An old name that is not text: "renamed it to Racquetball".
    await _row(
        db_session,
        admin,
        sport.id,
        {"before": {"name": 77}, "after": {"name": "Racquetball"}},
        1,
    )
    # A rename on an added sport's row is not shown either ("added the sport ...").
    await _row(
        db_session,
        admin,
        sport.id,
        {"before": {"name": "Squash"}, "after": {"name": "Racquetball"}},
        2,
        action=AuditAction.SPORT_CREATED,
    )
    client = client_as(admin)

    assert await _found(client, "Squash") == []
    assert await _found(client, "77") == []
    assert [item["summary"] for item in await _found(client, "Racquetball")] == [
        "Rohini Iyer changed the sport Racquetball",
        "Rohini Iyer renamed it to Racquetball",
        "Rohini Iyer added the sport Racquetball",
    ]


async def test_before_or_after_that_is_not_an_object_holds_no_name(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """The line reads before/after only as objects (audit_summaries._mapping)."""
    squash = await make_sport(db_session, name="Squash")
    for minute, value in enumerate(["Racquetball", ["Racquetball"], None, 5]):
        details = {"before": value, "after": value}
        await _row(db_session, admin, squash.id, details, minute)
    client = client_as(admin)

    found = await _found(client, "Squash")

    assert len(found) == 4
    assert {item["summary"] for item in found} == {"Rohini Iyer changed the sport Squash"}
    assert await _found(client, "Racquetball") == []


async def test_spaces_python_strips_around_a_stored_name_count_as_blank_or_trimmed(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    squash = await make_sport(db_session, name="Squash")
    closed = {"before": {"is_active": True}, "after": {"is_active": False}}
    await _row(db_session, admin, squash.id, {**closed, "sport_name": "\u3000Badminton\t"}, 0)
    client = client_as(admin)

    assert [item["summary"] for item in await _found(client, "Badminton")] == [
        "Rohini Iyer closed Badminton"
    ]
    assert await _found(client, "Squash") == []


async def test_a_label_that_is_not_text_never_matches_on_any_target(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """The label arms for every target type (a deleted court here): text the line never shows."""
    await _row(
        db_session,
        admin,
        99999,
        {"target_label": 456},
        0,
        action=AuditAction.VENUE_UPDATED,
        target_type=AuditTarget.VENUE,
    )
    await _row(
        db_session,
        admin,
        99999,
        {"target_label": {"name": "Court 9"}},
        1,
        action=AuditAction.VENUE_UPDATED,
        target_type=AuditTarget.VENUE,
    )
    client = client_as(admin)

    assert await _found(client, "456") == []
    assert await _found(client, "Court 9") == []


async def test_a_label_of_unicode_spaces_is_no_label_for_a_deleted_target(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """The newest label another row stored for a gone target: a blank one is skipped."""
    venue_rows = {"action": AuditAction.VENUE_UPDATED, "target_type": AuditTarget.VENUE}
    await _row(db_session, admin, 99999, {"target_label": "\u3000"}, 0, **venue_rows)
    await _row(db_session, admin, 99999, {}, 1, **venue_rows)
    await _row(db_session, admin, 99999, {"target_label": "Court 9"}, 2, **venue_rows)
    client = client_as(admin)

    response = await client.get(PATH, params={"target_type": "venue"})
    assert response.status_code == 200, response.text
    assert [item["target_label"] for item in response.json()["items"]] == ["Court 9"] * 3
    assert len(await _found(client, "Court 9")) == 3
