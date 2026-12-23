"""Integration tests for the Activity log download (``GET /admin/audit-logs?format=csv|xlsx``).

The same filters and permission as the JSON list (``VIEW_AUDIT_LOG``: Super admins and Admins),
every matching row newest first (no paging), the same plain-English summary the page shows.
"""

import csv
import io
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import permissions
from app.auth.permissions import Permission
from app.models import AuditLog, User
from app.models.enums import AuditAction, AuditTarget, Role
from app.models.user import tombstone_email
from app.repositories.audit_logs import AuditLogFilters
from app.services import activity_export
from app.services.activity_log import REDACTED
from tests.conftest import ClientAs
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/audit-logs"
# 4:00 PM IST on 11 Dec 2026.
BASE = datetime(2026, 12, 11, 10, 30, tzinfo=UTC)


def _naive(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    """An Excel cell value: IST wall-clock time without a zone."""
    return datetime(year, month, day, hour, minute, tzinfo=UTC).replace(tzinfo=None)


HEADER = [
    "When (IST)",
    "Who",
    "Role",
    "What happened",
    "Action",
    "Target type",
    "Target id",
    "Details",
]
CSV_TYPE = "text/csv; charset=utf-8"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


async def _log(
    db: AsyncSession,
    *,
    action: str = AuditAction.SPORT_CREATED,
    target_type: str = AuditTarget.SPORT,
    target_id: object = 1,
    actor: User | None = None,
    details: Any = None,
    at: datetime = BASE,
) -> AuditLog:
    """An audit row with a chosen ``created_at`` (tests only: app code uses ``record_audit``)."""
    row = AuditLog(
        actor_id=actor.id if actor is not None else None,
        action_type=str(action),
        target_type=str(target_type),
        target_id=str(target_id),
        details=details if details is not None else {},
        created_at=at,
    )
    db.add(row)
    await db.flush()
    return row


async def _get(client: httpx.AsyncClient, params: Any = None, **kw: object) -> httpx.Response:
    query: Any = params if params is not None else {k: str(v) for k, v in kw.items()}
    return await client.get(PATH, params=query)


def _csv_rows(response: httpx.Response) -> list[list[str]]:
    assert response.status_code == 200, response.text
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))


def _xlsx_rows(response: httpx.Response) -> list[tuple[Any, ...]]:
    assert response.status_code == 200, response.text
    sheet = load_workbook(io.BytesIO(response.content)).active
    assert sheet is not None
    return list(sheet.iter_rows(values_only=True))


async def _json_items(client: httpx.AsyncClient, **params: object) -> list[dict[str, Any]]:
    response = await _get(client, page_size=100, **params)
    assert response.status_code == 200, response.text
    items: list[dict[str, Any]] = response.json()["items"]
    return items


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(
        db_session, role=Role.SUPER_ADMIN, full_name="Sonia Mehta", email="sonia.m@ahduni.edu.in"
    )


async def _seed(db: AsyncSession, admin: User) -> dict[str, Any]:
    """Three rows: a Super admin's (oldest), an Admin's with details, a system action (newest)."""
    ravi = await make_staff(
        db, role=Role.ADMIN, full_name="Ravi Kumar", email="ravi.k@ahduni.edu.in"
    )
    riya = await make_student(db, full_name="Riya Shah", email="riya.s@ahduni.edu.in")
    badminton = await make_sport(db, name="Badminton")
    court = await make_venue(db, badminton, name="Badminton Court 1")
    booking = await make_booking(db, riya, court, BASE)
    sport_row = await _log(db, actor=admin, target_id=badminton.id, at=BASE - timedelta(hours=1))
    cancel_row = await _log(
        db,
        actor=ravi,
        action=AuditAction.BOOKING_CANCELLED_BY_STAFF,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        details={
            "before": {"status": "CONFIRMED"},
            "after": {"status": "CANCELLED_BY_ADMIN"},
            "reason": "Court closed for cleaning",
        },
        at=BASE + timedelta(minutes=12),
    )
    system_row = await _log(
        db,
        action=AuditAction.SUPER_ADMIN_GRANTED_CLI,
        target_type=AuditTarget.USER,
        target_id=admin.id,
        details={"after": {"role": "super_admin"}, "source": "cli"},
        at=BASE + timedelta(hours=2, minutes=5),
    )
    return {
        "ravi": ravi,
        "riya": riya,
        "sport": badminton,
        "booking": booking,
        "rows": (sport_row, cancel_row, system_row),
    }


# --- CSV -----------------------------------------------------------------------------------------


async def test_csv_has_a_bom_the_header_ist_times_and_the_page_sentences_newest_first(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    seeded = await _seed(db_session, admin)
    client = client_as(admin)

    response = await _get(client, format="csv")

    assert response.headers["content-type"] == CSV_TYPE
    assert response.headers["content-disposition"] == (
        'attachment; filename="ahmedabad-university-sports-activity_all-dates.csv"'
    )
    assert response.headers["cache-control"] == "no-store"
    assert response.content.startswith(b"\xef\xbb\xbf")
    rows = _csv_rows(response)
    assert rows[0] == HEADER
    items = await _json_items(client)
    assert len(rows) - 1 == len(items) == 3
    # The same sentences as the page, in the same (newest first) order.
    assert [row[3] for row in rows[1:]] == [item["summary"] for item in items]
    system, cancel, sport = rows[1:]
    assert system[:7] == [
        "2026-12-11 18:05",
        "System (automatic)",
        "",
        "Sonia Mehta was made a Super admin from the command line",
        "SUPER_ADMIN_GRANTED_CLI",
        "user",
        str(admin.id),
    ]
    assert json.loads(system[7]) == {"after": {"role": "super_admin"}, "source": "cli"}
    assert cancel[:3] == ["2026-12-11 16:12", "Ravi Kumar", "Admin"]
    assert cancel[3] == items[1]["summary"]
    assert "Riya Shah" in cancel[3] and "Badminton Court 1" in cancel[3]
    assert cancel[4:7] == ["BOOKING_CANCELLED_BY_STAFF", "booking", str(seeded["booking"].id)]
    assert json.loads(cancel[7]) == {
        "before": {"status": "CONFIRMED"},
        "after": {"status": "CANCELLED_BY_ADMIN"},
        "reason": "Court closed for cleaning",
    }
    assert ", " not in cancel[7] and '": ' not in cancel[7]  # compact JSON
    assert sport == [
        "2026-12-11 15:00",
        "Sonia Mehta",
        "Super admin",
        "Sonia Mehta added the sport Badminton",
        "SPORT_CREATED",
        "sport",
        str(seeded["sport"].id),
        "",
    ]


async def test_csv_follows_every_filter_like_the_list(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    seeded = await _seed(db_session, admin)
    ravi = seeded["ravi"]
    await _log(db_session, actor=ravi, action=AuditAction.SPORT_UPDATED, target_id=99, at=BASE)
    await _log(
        db_session,
        actor=admin,
        action=AuditAction.VENUE_UPDATED,
        target_type=AuditTarget.VENUE,
        target_id=99,
        at=BASE - timedelta(days=3),
    )
    client = client_as(admin)

    cases: list[Any] = [
        {"actor_id": str(ravi.id)},
        [("action_type", "SPORT_CREATED"), ("action_type", "SPORT_UPDATED")],
        {"target_type": "venue"},
        {"target_id": "99"},
        {"target_type": "sport", "target_id": "99"},
        {"from_date": "2026-12-11", "to_date": "2026-12-11"},
        {"to_date": "2026-12-10"},
        {"q": "riya"},
        {"q": "RAVI", "action_type": "SPORT_UPDATED"},
    ]
    for case in cases:
        listed = await client.get(PATH, params=[*_pairs(case), ("page_size", "100")])
        assert listed.status_code == 200, (case, listed.text)
        expected = [item["summary"] for item in listed.json()["items"]]
        assert expected, case  # every case matches something
        exported = _csv_rows(await client.get(PATH, params=[*_pairs(case), ("format", "csv")]))
        assert [row[3] for row in exported[1:]] == expected, case
    assert listed.json()["total"] < 5  # the last case really filtered


def _pairs(case: Any) -> list[tuple[str, str]]:
    return list(case.items()) if isinstance(case, dict) else list(case)


async def test_a_dated_export_is_named_after_its_dates_and_empty_is_header_only(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await _seed(db_session, admin)
    client = client_as(admin)

    dated = await _get(client, format="csv", from_date="2026-12-11", to_date="2026-12-11")
    assert len(_csv_rows(dated)) == 4
    assert dated.headers["content-disposition"] == (
        'attachment; filename="ahmedabad-university-sports-activity_2026-12-11_2026-12-11.csv"'
    )
    empty = await _get(client, format="csv", to_date="2026-12-10")
    assert _csv_rows(empty) == [HEADER]
    assert (
        'filename="ahmedabad-university-sports-activity_until-2026-12-10.csv"'
        in (empty.headers["content-disposition"])
    )
    later = await _get(client, format="xlsx", from_date="2026-12-12")
    assert _xlsx_rows(later) == [tuple(HEADER)]
    assert (
        'filename="ahmedabad-university-sports-activity_from-2026-12-12.xlsx"'
        in (later.headers["content-disposition"])
    )


async def test_exports_ignore_page_and_page_size(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    for n in range(30):
        await _log(db_session, actor=admin, target_id=n + 1, at=BASE - timedelta(minutes=n))
    client = client_as(admin)

    for fmt in ("csv", "xlsx"):
        response = await _get(client, format=fmt, page=3, page_size=1)
        rows = _csv_rows(response) if fmt == "csv" else _xlsx_rows(response)
        assert len(rows) == 31, fmt
    assert len((await _get(client, page=3, page_size=1)).json()["items"]) == 1


# --- Excel ---------------------------------------------------------------------------------------


async def test_xlsx_has_a_frozen_filtered_activity_sheet_with_ist_date_cells(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    seeded = await _seed(db_session, admin)
    client = client_as(admin)

    response = await _get(client, format="xlsx")

    assert response.status_code == 200
    assert response.headers["content-type"] == XLSX_TYPE
    assert response.headers["content-disposition"] == (
        'attachment; filename="ahmedabad-university-sports-activity_all-dates.xlsx"'
    )
    assert response.headers["cache-control"] == "no-store"
    workbook = load_workbook(io.BytesIO(response.content))
    sheet = workbook.active
    assert sheet is not None
    assert sheet.title == "Activity"
    assert sheet.freeze_panes == "A2"
    assert sheet.auto_filter.ref == "A1:H4"
    rows = list(sheet.iter_rows(values_only=True))
    assert list(rows[0]) == HEADER
    csv_rows = _csv_rows(await _get(client, format="csv"))
    assert [row[3] for row in rows[1:]] == [row[3] for row in csv_rows[1:]]
    # IST wall-clock datetimes Excel can sort, shown to the minute.
    assert rows[1][0] == _naive(2026, 12, 11, 18, 5)
    assert rows[2][0] == _naive(2026, 12, 11, 16, 12)
    assert rows[3][0] == _naive(2026, 12, 11, 15, 0)
    assert next(sheet.iter_rows(min_row=2, max_row=2))[0].number_format == "yyyy-mm-dd hh:mm"
    # A bold header (raters, 22 Dec 2026) and, as on main (#344), columns wide enough for the
    # values: a date-time in a default-width column reads "########" in Excel.
    assert all(cell.font.b for cell in sheet[1])
    assert sheet.column_dimensions["A"].width >= 16
    assert sheet.column_dimensions["D"].width >= 40
    assert sheet.column_dimensions["G"].width >= 36
    assert rows[2][1:7] == (
        "Ravi Kumar",
        "Admin",
        csv_rows[2][3],
        "BOOKING_CANCELLED_BY_STAFF",
        "booking",
        str(seeded["booking"].id),
    )
    assert json.loads(str(rows[2][7]))["reason"] == "Court closed for cleaning"
    assert rows[1][2] is None and rows[3][7] is None  # empty cells stay empty


# --- Cap -----------------------------------------------------------------------------------------


async def test_an_export_over_the_row_limit_is_refused_before_anything_streams(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for n in range(3):
        await _log(db_session, actor=admin, target_id=n + 1, at=BASE - timedelta(minutes=n))
    monkeypatch.setattr(activity_export, "MAX_EXPORT_ROWS", 2)
    client = client_as(admin)

    for fmt in ("csv", "xlsx"):
        response = await _get(client, format=fmt)
        assert response.status_code == 422, fmt
        assert response.json()["error_code"] == "VALIDATION_ERROR"
        assert response.json()["message"] == (
            "That is more than 2 changes. Choose a shorter date range or add a filter."
        )
        assert "content-disposition" not in response.headers
    assert (await _get(client)).status_code == 200  # the JSON list is paged, not capped
    narrowed = await _get(client, format="csv", target_id="1")
    assert len(_csv_rows(narrowed)) == 2


# --- Access --------------------------------------------------------------------------------------


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
async def test_super_admins_and_admins_can_download(
    db_session: AsyncSession, client_as: ClientAs, role: Role, fmt: str
) -> None:
    staff = await make_staff(db_session, role=role)
    await _log(db_session, actor=staff)

    response = await _get(client_as(staff), format=fmt)

    assert response.status_code == 200
    rows = _csv_rows(response) if fmt == "csv" else _xlsx_rows(response)
    assert len(rows) == 2


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
async def test_students_get_403_forbidden(
    db_session: AsyncSession, client_as: ClientAs, fmt: str
) -> None:
    student = await make_student(db_session)
    await _log(db_session, actor=await make_staff(db_session))

    response = await _get(client_as(student), format=fmt)

    assert response.status_code == 403
    assert response.json()["error_code"] == "FORBIDDEN"
    assert "content-disposition" not in response.headers


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
async def test_signed_out_is_401(client: httpx.AsyncClient, fmt: str) -> None:
    response = await _get(client, format=fmt)

    assert response.status_code == 401
    assert response.json()["error_code"] == "UNAUTHENTICATED"


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
async def test_a_staff_role_without_view_audit_log_gets_403_forbidden_role(
    db_session: AsyncSession,
    client_as: ClientAs,
    monkeypatch: pytest.MonkeyPatch,
    fmt: str,
) -> None:
    """No role lacks ``VIEW_AUDIT_LOG`` today; if one ever does, it cannot download either."""
    without = {
        role: perms
        for role, perms in permissions.ROLE_PERMISSIONS.items()
        if role != Role.STUDENT and Permission.VIEW_AUDIT_LOG not in perms
    }
    assert without == {}
    staff = await make_staff(db_session, role=Role.ADMIN)
    await _log(db_session, actor=staff)
    monkeypatch.setattr(
        permissions,
        "ROLE_PERMISSIONS",
        {
            **permissions.ROLE_PERMISSIONS,
            Role.ADMIN: permissions.ALL_STAFF - {Permission.VIEW_AUDIT_LOG},
        },
    )

    response = await _get(client_as(staff), format=fmt)

    assert response.status_code == 403
    assert response.json()["error_code"] == "FORBIDDEN_ROLE"


# --- Content -------------------------------------------------------------------------------------


async def test_details_are_the_redacted_json_the_page_reads(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    path = "3f/3f9c0a1b2c3d4e5f60718293a4b5c6d7.webp"
    # Long and distinctive: the row also holds a random UUID, so a short value such as "abc" can
    # turn up inside it and make the check below fail for no reason.
    token = "session-token-3f9c0a1b2c3d4e5f"  # noqa: S105 — a made-up value
    await _log(
        db_session,
        actor=admin,
        action=AuditAction.ID_PHOTOS_DELETED,
        target_type="user",
        target_id=admin.id,
        details={
            "before": {"id_card_front_path": path, "photos": "present"},
            "after": {"photos": "deleted", "files": [path]},
            "session_token": token,
        },
    )
    client = client_as(admin)

    [item] = await _json_items(client)
    csv_body = await _get(client, format="csv")
    xlsx_body = await _get(client, format="xlsx")

    [row] = _csv_rows(csv_body)[1:]
    assert json.loads(row[7]) == item["details"]
    assert json.loads(row[7])["session_token"] == REDACTED
    assert path not in csv_body.content.decode("utf-8-sig")
    assert path.encode() not in xlsx_body.content
    assert token.encode() not in csv_body.content


async def test_a_deleted_actor_reads_deleted_user_and_an_unsigned_one_their_email(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    gone = await make_student(db_session, full_name="Riya Shah")
    # What the retention job leaves (#151): no name, a tombstone address.
    gone.full_name = None
    gone.email = tombstone_email(gone.id)
    await db_session.flush()
    invited = await make_staff(
        db_session, role=Role.ADMIN, signed_in=False, email="new.staff@ahduni.edu.in"
    )
    await _log(
        db_session,
        actor=gone,
        action=AuditAction.TERMS_ACCEPTED,
        target_type=AuditTarget.TERMS,
        target_id=1,
        at=BASE,
    )
    await _log(db_session, actor=invited, at=BASE - timedelta(minutes=1))

    rows = _csv_rows(await _get(client_as(admin), format="csv"))

    assert [row[1:3] for row in rows[1:]] == [
        ["Deleted user", "Student"],
        ["new.staff@ahduni.edu.in", "Admin"],
    ]
    assert "deleted.invalid" not in "".join("".join(row) for row in rows)


async def test_the_export_is_logged_without_personal_data(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await _seed(db_session, admin)
    caplog.set_level(logging.DEBUG)

    response = await _get(client_as(admin), format="xlsx", q="riya", from_date="2026-12-01")

    assert response.status_code == 200
    records = [r for r in caplog.records if r.getMessage() == "activity.exported"]
    assert len(records) == 1
    record = records[0]
    assert record.actor_id == str(admin.id)  # type: ignore[attr-defined]
    assert record.format == "xlsx"  # type: ignore[attr-defined]
    assert record.row_count == 1  # type: ignore[attr-defined]
    assert record.filters["has_q"] is True  # type: ignore[attr-defined]
    assert record.filters["from_date"] == "2026-12-01"  # type: ignore[attr-defined]
    app_records = [r for r in caplog.records if r.name.startswith("app")]
    logged = " ".join(f"{r.getMessage()} {r.__dict__}" for r in app_records)
    for private in ("riya", "Riya", "ahduni", "Court closed", "Sonia", "Ravi"):
        assert private not in logged, private


async def test_a_json_list_writes_no_export_log_line(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await _log(db_session, actor=admin)
    caplog.set_level(logging.INFO)

    assert (await _get(client_as(admin))).status_code == 200
    assert (await _get(client_as(admin), format="json")).status_code == 200

    assert not [r for r in caplog.records if r.getMessage() == "activity.exported"]


# --- Streaming -----------------------------------------------------------------------------------


async def test_a_long_log_streams_in_batches_and_labels_every_batch(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """1,234 rows: more than two 500-row batches, each with its own target lookups."""
    sports = [await make_sport(db_session, name=f"Sport {n:02d}") for n in range(12)]
    rows = 1_234
    db_session.add_all(
        AuditLog(
            actor_id=admin.id,
            action_type=AuditAction.SPORT_CREATED.value,
            target_type=AuditTarget.SPORT.value,
            target_id=str(sports[n % len(sports)].id),
            details={},
            created_at=BASE - timedelta(seconds=n),
        )
        for n in range(rows)
    )
    await db_session.flush()
    filters = AuditLogFilters()

    chunks = [chunk async for chunk in activity_export.csv_chunks(db_session, filters)]

    assert len(chunks) >= 3  # one per batch, header in the first
    text = b"".join(chunks).decode("utf-8-sig")
    parsed = list(csv.reader(io.StringIO(text, newline="")))
    assert parsed[0] == HEADER
    assert len(parsed) == rows + 1
    # Newest first, and a live sport name (not "sport 7") in rows of the last batch too.
    whens = [row[0] for row in parsed[1:]]
    assert whens == sorted(whens, reverse=True)
    for row in parsed[1:]:
        assert row[3].startswith("Sonia Mehta added the sport Sport "), row[3]
    response = await _get(client_as(admin), format="xlsx")
    assert len(_xlsx_rows(response)) == rows + 1


async def test_rows_written_at_the_same_moment_keep_the_list_order(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    for n in range(1, 6):
        await _log(db_session, actor=admin, target_id=n)
    client = client_as(admin)

    listed = [item["target_id"] for item in await _json_items(client)]
    exported = [row[6] for row in _csv_rows(await _get(client, format="csv"))[1:]]

    assert exported == listed


async def test_an_unknown_old_row_still_exports(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await _log(
        db_session,
        actor=admin,
        action="COURT_PAINTED",
        target_type="venue",
        target_id=7,
        details=["not", "an", "object"],
    )

    [row] = _csv_rows(await _get(client_as(admin), format="csv"))[1:]

    assert row[3] == "Sonia Mehta did COURT_PAINTED on venue 7"
    assert row[4:8] == ["COURT_PAINTED", "venue", "7", ""]
