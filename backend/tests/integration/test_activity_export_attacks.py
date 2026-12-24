"""Adversarial inputs for the Activity log download (``GET /admin/audit-logs?format=csv|xlsx``).

The documented behaviour is in ``test_admin_audit_logs_export.py``. This file pins what happens to
hostile cell text (formula starts in names, labels, details, action and target values; control
characters, including one hidden before ``=``; text XML cannot hold; huge and deeply nested
details), to hostile query strings (bad, odd-case or repeated ``format``, huge ``q``, SQL and
wildcards, NUL, header injection through the dates), to the row cap at its exact boundary, and to
what an Admin can download compared with what the page shows them.
"""

import csv
import io
import json
import re
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
from openpyxl import load_workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, User
from app.models.enums import AuditAction, AuditTarget, Role
from app.services import activity_export
from app.services.activity_export import XLSX_CELL_MAX
from tests.conftest import ClientAs
from tests.factories import make_settings, make_sport, make_staff, make_student

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/audit-logs"
BASE = datetime(2026, 12, 11, 10, 30, tzinfo=UTC)
PHOTO_PATH = "3f/3f9c0a1b2c3d4e5f60718293a4b5c6d7.webp"
JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"
SAFE_FILENAME = re.compile(
    r'^attachment; filename="ahmedabad-university-sports-activity_'
    r"(\d{4}-\d{2}-\d{2}_\d{4}-\d{2}-\d{2}|from-\d{4}-\d{2}-\d{2}|until-\d{4}-\d{2}-\d{2}|all-dates)"
    r'\.(csv|xlsx)"$'
)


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
    """An audit row written directly (an old or hand-written row; app code uses record_audit)."""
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


async def _get(client: httpx.AsyncClient, params: Any) -> httpx.Response:
    return await client.get(PATH, params=params)


def _csv_rows(response: httpx.Response) -> list[list[str]]:
    assert response.status_code == 200, response.text
    csv.field_size_limit(16 * 1024 * 1024)  # a huge details cell is longer than the default
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"), newline="")))


def _sheet(response: httpx.Response) -> Any:
    assert response.status_code == 200, response.text
    sheet = load_workbook(io.BytesIO(response.content)).active
    assert sheet is not None
    return sheet


def _assert_422(response: httpx.Response) -> None:
    assert response.status_code == 422, response.text
    assert response.json()["error_code"] == "VALIDATION_ERROR"
    assert "content-disposition" not in response.headers


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(
        db_session, role=Role.SUPER_ADMIN, full_name="Sonia Mehta", email="sonia.m@ahduni.edu.in"
    )


# --- Formula injection ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "start",
    [
        '=HYPERLINK("http://evil.example","x")',
        "+SUM(1,1)",
        "-2+3",
        "@SUM(A1)",
        "\t=1+1",
        "\r=1+1",
        "=cmd|' /C calc'!A0",
    ],
)
async def test_formula_starts_in_every_text_cell_are_guarded(
    db_session: AsyncSession, client_as: ClientAs, admin: User, start: str
) -> None:
    villain = await make_staff(db_session, role=Role.ADMIN, full_name=start)
    sport = await make_sport(db_session, name=start)
    await _log(
        db_session,
        actor=villain,
        action=start,  # an action this version does not know: the generic sentence
        target_type=start[:32],  # VARCHAR(32)
        target_id=start,
        details={"reason": start, "after": {"name": start}},
        at=BASE,
    )
    await _log(db_session, actor=villain, target_id=sport.id, at=BASE - timedelta(minutes=1))
    client = client_as(admin)

    rows = _csv_rows(await _get(client, {"format": "csv"}))[1:]
    sheet = _sheet(await _get(client, {"format": "xlsx"}))
    cells = list(sheet.iter_rows(min_row=2))

    assert len(rows) == len(cells) == 2
    hostile, sport_row = rows
    # Who, what happened, action, target type and target id of the hostile row; who and what
    # happened of the sport row (its action and target are ordinary).
    for row, xrow, columns in (
        (hostile, cells[0], (1, 3, 4, 5, 6)),
        (sport_row, cells[1], (1, 3)),
    ):
        for column in columns:
            assert row[column].startswith("'"), (column, row[column])
            # Excel: the text as written, stored as quote-prefixed text (never a formula).
            assert not str(xrow[column].value).startswith("'"), (column, xrow[column].value)
            assert xrow[column].data_type == "s"
            assert xrow[column].quotePrefix, column
    # Details are JSON: they start with "{", never a formula, and keep the text as written.
    assert hostile[7].startswith("{")
    assert json.loads(hostile[7])["reason"] == start
    # The sport's own name sits inside the sentence, after the actor's name.
    assert start.strip() in sport_row[3]
    assert all(cell.data_type != "f" for row in cells for cell in row)


async def test_a_control_character_hidden_before_a_formula_is_dropped_then_guarded(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    villain = await make_staff(db_session, role=Role.ADMIN, full_name="\x0b=1+1")
    await _log(db_session, actor=villain, target_type="\x1f@x", target_id="\x01-1")
    client = client_as(admin)

    [row] = _csv_rows(await _get(client, {"format": "csv"}))[1:]
    sheet = _sheet(await _get(client, {"format": "xlsx"}))
    [xrow] = list(sheet.iter_rows(min_row=2))

    assert row[1] == "'=1+1"
    assert row[3].startswith("'=1+1 ")
    assert (row[5], row[6]) == ("'@x", "'-1")
    for column, value in ((1, "=1+1"), (5, "@x"), (6, "-1")):
        assert xrow[column].value == value
        assert xrow[column].data_type == "s"
        assert xrow[column].quotePrefix


async def test_text_xml_cannot_hold_never_breaks_the_workbook(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """XML can't hold most control characters and openpyxl raises on them: a 500 if not dropped."""
    villain = await make_staff(db_session, role=Role.ADMIN, full_name="Ri\x01ya\x07 Sh\x1fah")
    await _log(
        db_session,
        actor=villain,
        action="ODD\x02ACTION",
        target_type="sp\x03ort",
        target_id="1\x04",
        details={"reason": "bell\x07 and \x1b escape", "after": {"k\x05": "v\x06"}},
    )
    client = client_as(admin)

    response = await _get(client, {"format": "xlsx"})

    sheet = _sheet(response)
    [xrow] = list(sheet.iter_rows(min_row=2, values_only=True))
    assert xrow[1] == "Riya Shah"
    for value in xrow[1:]:
        assert value is None or not ILLEGAL_CHARACTERS_RE.search(str(value)), value
    [row] = _csv_rows(await _get(client, {"format": "csv"}))[1:]
    assert row[1] == "Riya Shah"
    assert not any(ILLEGAL_CHARACTERS_RE.search(cell) for cell in row)
    assert json.loads(row[7])["reason"] == "bell\x07 and \x1b escape"  # JSON-escaped, kept


async def test_huge_and_deeply_nested_details_still_download(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    nested: Any = {"password": "p", "leaf": PHOTO_PATH}
    for _ in range(900):
        nested = {"n": [nested]}
    await _log(db_session, actor=admin, details={"after": nested}, at=BASE)
    await _log(
        db_session,
        actor=admin,
        details={"note": "x" * 1_000_000, "token": JWT},
        at=BASE - timedelta(minutes=1),
    )
    client = client_as(admin)

    csv_response = await _get(client, {"format": "csv"})
    xlsx_response = await _get(client, {"format": "xlsx"})

    deep, huge = _csv_rows(csv_response)[1:]
    assert "[TRUNCATED]" in deep[7]
    assert PHOTO_PATH not in csv_response.content.decode("utf-8-sig")
    assert '"p"' not in deep[7]
    assert len(huge[7]) > 1_000_000  # the CSV keeps every character
    assert JWT not in huge[7]
    sheet = _sheet(xlsx_response)
    xdeep, xhuge = list(sheet.iter_rows(min_row=2, values_only=True))
    assert len(str(xhuge[7])) == XLSX_CELL_MAX  # Excel's cell limit: cut, marked
    assert str(xhuge[7]).endswith("…")
    assert "[TRUNCATED]" in str(xdeep[7])
    assert PHOTO_PATH.encode() not in xlsx_response.content


# --- Query strings -------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value", ["CSV", "Xlsx", "pdf", "../x", "", " csv", "csv ", "csv\x00", "json;csv", "xls", "ods"]
)
async def test_a_bad_format_is_422(client_as: ClientAs, admin: User, value: str) -> None:
    _assert_422(await _get(client_as(admin), {"format": value}))


async def test_a_repeated_format_uses_its_last_value_and_is_still_checked(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    await _log(db_session, actor=admin)
    client = client_as(admin)

    as_csv = await _get(client, [("format", "json"), ("format", "csv")])
    assert as_csv.headers["content-type"] == "text/csv; charset=utf-8"
    as_json = await _get(client, [("format", "csv"), ("format", "json")])
    assert as_json.json()["total"] == 1
    assert "content-disposition" not in as_json.headers
    _assert_422(await _get(client, [("format", "csv"), ("format", "pdf")]))


async def test_valid_paging_never_limits_an_export_and_invalid_paging_is_still_422(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    for n in range(4):
        await _log(db_session, actor=admin, target_id=n + 1, at=BASE - timedelta(minutes=n))
    client = client_as(admin)

    for paging in ({"page": "100000", "page_size": "1"}, {"page": "2", "page_size": "100"}):
        assert len(_csv_rows(await _get(client, {"format": "csv", **paging}))) == 5, paging
    for bad in ({"page": "0"}, {"page_size": "101"}, {"page": "x"}, {"page_size": "-1"}):
        _assert_422(await _get(client, {"format": "csv", **bad}))


@pytest.mark.parametrize(
    "params",
    [
        {"q": "x"},
        {"q": "x" * 101},
        {"q": "x" * 10_000},
        {"q": "  a  "},
        {"q": "ri\x00ya"},
        {"target_id": ""},
        {"target_id": "x" * 65},
        {"target_id": "1\x00"},
        {"actor_id": "not-a-uuid"},
        {"actor_id": "' OR 1=1 --"},
        {"action_type": "SPORT_CREATED' OR '1'='1"},
        {"action_type": ""},
        {"target_type": "sport; DROP TABLE audit_logs"},
        {"from_date": "2026-12-12", "to_date": "2026-12-11"},
        {"from_date": "2026-12-11T10:00:00"},
        {"to_date": "today"},
    ],
)
async def test_hostile_filters_are_422_for_every_format(
    client_as: ClientAs, admin: User, params: dict[str, str]
) -> None:
    for fmt in ("json", "csv", "xlsx"):
        response = await _get(client_as(admin), {"format": fmt, **params})
        assert response.status_code == 422, (params, fmt, response.text)
        assert response.json()["error_code"] == "VALIDATION_ERROR"


async def test_sql_and_wildcards_in_filters_are_matched_as_text(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    odd = await make_staff(db_session, role=Role.ADMIN, full_name="100%_back\\slash")
    await _log(db_session, actor=odd, at=BASE)
    await _log(db_session, actor=admin, at=BASE - timedelta(minutes=1))
    client = client_as(admin)

    for term in ("0%", "%_", "_b", "k\\", "\\s", "0%_b"):
        rows = _csv_rows(await _get(client, {"format": "csv", "q": term}))
        assert [row[1] for row in rows[1:]] == ["100%_back\\slash"], term
    injected = await _get(client, {"format": "csv", "q": "'; DROP TABLE audit_logs; --"})
    assert len(_csv_rows(injected)) == 1
    assert len(_csv_rows(await _get(client, {"format": "csv", "target_id": "1 OR 1=1"}))) == 1
    assert (await db_session.execute(select(func.count()).select_from(AuditLog))).scalar() == 2


async def test_a_100_character_search_is_allowed(client_as: ClientAs, admin: User) -> None:
    response = await _get(client_as(admin), {"format": "csv", "q": "x" * 100})

    assert len(_csv_rows(response)) == 1


@pytest.mark.parametrize(
    "value",
    [
        "2026-12-11\r\nSet-Cookie: session=evil",
        '2026-12-11"; filename="evil.exe',
        "2026-12-11/../../x",
        "2026-12-11%0d%0aX-Evil: 1",
        "2026-12-11 ",
    ],
)
async def test_dates_cannot_inject_headers_or_paths(
    client_as: ClientAs, admin: User, value: str
) -> None:
    for name in ("from_date", "to_date"):
        response = await _get(client_as(admin), {"format": "csv", name: value})
        _assert_422(response)
        assert "x-evil" not in response.headers
        assert all("evil" not in value.lower() for value in response.headers.values())


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"from_date": "0001-01-01", "to_date": "9999-12-31"},
        {"from_date": "2026-02-28"},
        {"to_date": "2024-02-29"},
        # Accepted as the date (a zero time is dropped): the name still holds only the date.
        {"from_date": "2026-12-11T00:00:00"},
    ],
)
async def test_every_accepted_date_gives_a_safe_filename(
    client_as: ClientAs, admin: User, params: dict[str, str]
) -> None:
    for fmt in ("csv", "xlsx"):
        response = await _get(client_as(admin), {"format": fmt, **params})
        assert response.status_code == 200, response.text
        disposition = response.headers["content-disposition"]
        assert SAFE_FILENAME.match(disposition), disposition
        for value in params.values():
            assert value[:10] in disposition


# --- The cap -------------------------------------------------------------------------------------


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
async def test_the_cap_allows_exactly_the_limit_and_refuses_one_more(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    monkeypatch: pytest.MonkeyPatch,
    fmt: str,
) -> None:
    monkeypatch.setattr(activity_export, "MAX_EXPORT_ROWS", 3)
    for n in range(3):
        await _log(db_session, actor=admin, target_id=n + 1, at=BASE - timedelta(minutes=n))
    client = client_as(admin)

    at_limit = await _get(client, {"format": fmt})
    assert at_limit.status_code == 200
    if fmt == "csv":
        assert len(_csv_rows(at_limit)) == 4
    else:
        assert _sheet(at_limit).max_row == 4

    await _log(db_session, actor=admin, target_id=4, at=BASE - timedelta(minutes=9))
    over = await _get(client, {"format": fmt})
    _assert_422(over)
    assert "more than 3 changes" in over.json()["message"]


# --- What an Admin can download ------------------------------------------------------------------


async def test_an_admin_downloads_exactly_what_the_page_shows_them(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    ravi = await make_staff(db_session, role=Role.ADMIN, full_name="Ravi Kumar")
    riya = await make_student(db_session, full_name="Riya Shah", email="riya.s@ahduni.edu.in")
    assert riya.id_card_front_path and riya.id_card_back_path
    await _log(
        db_session,
        actor=admin,
        action=AuditAction.ID_PHOTOS_DELETED,
        target_type=AuditTarget.USER,
        target_id=riya.id,
        details={"before": {"id_card_front_path": riya.id_card_front_path}, "jwt": JWT},
        at=BASE,
    )
    await _log(
        db_session,
        actor=ravi,
        action=AuditAction.ID_REJECTED,
        target_type=AuditTarget.USER,
        target_id=riya.id,
        details={"reason_code": "OTHER", "reason": "Wrong card"},
        at=BASE - timedelta(minutes=1),
    )
    await _log(db_session, at=BASE - timedelta(minutes=2))  # a system action
    client = client_as(ravi)

    listed = await _get(client, {"page_size": "100"})
    assert listed.status_code == 200
    items = listed.json()["items"]
    csv_response = await _get(client, {"format": "csv"})
    rows = _csv_rows(csv_response)[1:]
    xlsx_response = await _get(client, {"format": "xlsx"})
    xrows = list(_sheet(xlsx_response).iter_rows(min_row=2, values_only=True))

    assert len(rows) == len(xrows) == len(items) == 3
    for row, xrow, item in zip(rows, xrows, items, strict=True):
        assert row[3] == xrow[3] == item["summary"]
        assert (row[4], row[5], row[6]) == (
            item["action_type"],
            item["target_type"],
            item["target_id"],
        )
        assert json.loads(row[7] or "{}") == item["details"]
    body = csv_response.content.decode("utf-8-sig")
    for secret in (riya.id_card_front_path, riya.id_card_back_path, JWT, "riya.s@ahduni.edu.in"):
        assert secret not in body, secret
        assert secret.encode() not in xlsx_response.content, secret
    # Only the eight columns: no email, id or role column the page does not show.
    assert all(len(row) == 8 for row in _csv_rows(csv_response))


async def test_a_student_or_signed_out_caller_gets_no_file_whatever_the_query(
    db_session: AsyncSession, client_as: ClientAs, client: httpx.AsyncClient, admin: User
) -> None:
    await _log(db_session, actor=admin)
    student = await make_student(db_session)
    for params in ({"format": "csv"}, {"format": "xlsx", "q": "x" * 101}, {"format": "pdf"}):
        refused = await _get(client_as(student), params)
        assert (refused.status_code, refused.json()["error_code"]) == (403, "FORBIDDEN"), params
        anonymous = await _get(client, params)
        assert anonymous.status_code == 401, params
        for response in (refused, anonymous):
            assert "content-disposition" not in response.headers
            assert "Sonia" not in response.text


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_no_write_method_with_a_format(
    db_session: AsyncSession, client_as: ClientAs, admin: User, method: str
) -> None:
    await _log(db_session, actor=admin)

    response = await client_as(admin).request(method, PATH, params={"format": "csv"})

    assert response.status_code == 405, response.text
    assert (await db_session.execute(select(func.count()).select_from(AuditLog))).scalar() == 1
