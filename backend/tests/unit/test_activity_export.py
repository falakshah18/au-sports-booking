"""Activity log export helpers without a database: filename, columns, cells, guard, cap, log."""

import io
import json
import logging
import tempfile
import uuid
from datetime import UTC, date, datetime
from typing import Any, Literal

import pytest
from openpyxl import Workbook, load_workbook

from app.core.errors import ApiError
from app.models.enums import Role
from app.repositories import audit_logs as audit_repo
from app.repositories.audit_logs import AuditLogFilters
from app.schemas.audit_logs import AuditLogItem
from app.services import activity_export, spreadsheets
from app.services.activity_export import (
    COLUMNS,
    DELETED_WHO,
    SYSTEM_WHO,
    UNKNOWN_WHO,
    XLSX_CELL_MAX,
    csv_cells,
    details_text,
    export_filename,
    who,
    xlsx_values,
)

ACTOR = uuid.UUID("0b6f3c1e-9f2a-4c1d-8e7a-3b5d2c1a0f9e")
TOMBSTONE = "deleted-0123456789abcdef0123456789abcdef@deleted.invalid"
# 4:12 PM IST on 11 Dec 2026.
AT = datetime(2026, 12, 11, 10, 42, 30, tzinfo=UTC)


def _item(**over: Any) -> AuditLogItem:
    fields: dict[str, Any] = {
        "id": uuid.uuid4(),
        "actor_id": ACTOR,
        "actor_name": "Ravi Kumar",
        "actor_email": "ravi.k@ahduni.edu.in",
        "actor_role": Role.ADMIN,
        "action_type": "BOOKING_CANCELLED_BY_STAFF",
        "target_type": "booking",
        "target_id": "7d1c0b0e-0000-4000-8000-000000000001",
        "target_label": "Riya Shah · Badminton Court 1 · 11 Dec, 4:00 PM",
        "summary": "Ravi Kumar cancelled Riya Shah's booking (Badminton Court 1, 11 Dec, 4:00 PM)",
        "details": {"before": {"status": "CONFIRMED"}, "reason": "Court closed"},
        "created_at": AT,
    }
    fields.update(over)
    return AuditLogItem(**fields)


# --- Columns and filename ------------------------------------------------------------------------


def test_columns_are_plain_english_in_order() -> None:
    assert COLUMNS == (
        "When (IST)",
        "Who",
        "Role",
        "What happened",
        "Action",
        "Target type",
        "Target id",
        "Details",
    )


@pytest.mark.parametrize(
    ("from_date", "to_date", "extension", "name"),
    [
        (
            date(2026, 12, 1),
            date(2026, 12, 11),
            "csv",
            "ahmedabad-university-sports-activity_2026-12-01_2026-12-11.csv",
        ),
        (
            None,
            date(2026, 12, 11),
            "xlsx",
            "ahmedabad-university-sports-activity_until-2026-12-11.xlsx",
        ),
        (
            date(2026, 12, 1),
            None,
            "csv",
            "ahmedabad-university-sports-activity_from-2026-12-01.csv",
        ),
        (None, None, "xlsx", "ahmedabad-university-sports-activity_all-dates.xlsx"),
        (
            date.min,
            date.max,
            "csv",
            "ahmedabad-university-sports-activity_0001-01-01_9999-12-31.csv",
        ),
    ],
)
def test_filename_names_the_dates_never_au_alone_or_start_end(
    from_date: date | None, to_date: date | None, extension: str, name: str
) -> None:
    assert export_filename(from_date, to_date, extension) == name


# --- Cells ----------------------------------------------------------------------------------------


def test_a_row_reads_like_the_page() -> None:
    item = _item()

    cells = csv_cells(item)

    assert cells[:7] == [
        "2026-12-11 16:12",
        "Ravi Kumar",
        "Admin",
        "Ravi Kumar cancelled Riya Shah's booking (Badminton Court 1, 11 Dec, 4:00 PM)",
        "BOOKING_CANCELLED_BY_STAFF",
        "booking",
        "7d1c0b0e-0000-4000-8000-000000000001",
    ]
    assert json.loads(cells[7]) == item.details
    assert cells[7] == '{"before":{"status":"CONFIRMED"},"reason":"Court closed"}'
    assert len(cells) == len(COLUMNS)


def test_excel_gets_an_ist_wall_clock_datetime_and_the_same_text() -> None:
    item = _item()

    values = xlsx_values(item)

    # Naive IST wall-clock time (seconds kept): what an Excel date-time cell holds.
    assert values[0] == datetime(2026, 12, 11, 16, 12, 30, tzinfo=UTC).replace(tzinfo=None)
    assert values[1:] == csv_cells(item)[1:]  # nothing here needs the CSV's formula guard


@pytest.mark.parametrize(
    ("over", "expected"),
    [
        (
            {"actor_id": None, "actor_name": None, "actor_email": None, "actor_role": None},
            SYSTEM_WHO,
        ),
        ({"actor_name": "  Ravi  "}, "Ravi"),
        (
            {"actor_name": "  ", "actor_email": " new.staff@ahduni.edu.in "},
            "new.staff@ahduni.edu.in",
        ),
        ({"actor_name": None, "actor_email": TOMBSTONE}, DELETED_WHO),
        # A stale name left on an anonymised account is never shown either.
        ({"actor_name": "Stale", "actor_email": TOMBSTONE}, DELETED_WHO),
        ({"actor_name": None, "actor_email": None}, UNKNOWN_WHO),
    ],
)
def test_who_uses_the_page_wording(over: dict[str, Any], expected: str) -> None:
    assert who(_item(**over)) == expected


def test_page_wording_constants() -> None:
    assert (SYSTEM_WHO, DELETED_WHO, UNKNOWN_WHO) == (
        "System (automatic)",
        "Deleted user",
        "Someone no longer on file",
    )


@pytest.mark.parametrize(
    ("role", "words"),
    [
        (Role.SUPER_ADMIN, "Super admin"),
        (Role.ADMIN, "Admin"),
        (Role.STUDENT, "Student"),
        (None, ""),
    ],
)
def test_role_is_in_words(role: Role | None, words: str) -> None:
    assert csv_cells(_item(actor_role=role))[2] == words


def test_details_are_compact_json_with_names_kept_readable() -> None:
    assert details_text({}) == ""
    text = details_text({"after": {"full_name": "પટેલ રિયા"}, "reason": "Court flooded"})
    assert text == '{"after":{"full_name":"પટેલ રિયા"},"reason":"Court flooded"}'
    assert details_text({"session_token": "[REDACTED]"}) == '{"session_token":"[REDACTED]"}'


# --- Formula guard and control characters --------------------------------------------------------


FORMULA_STARTS = ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx", '=HYPERLINK("http://e.x","x")']


@pytest.mark.parametrize("start", FORMULA_STARTS)
def test_every_text_cell_is_guarded(start: str) -> None:
    item = _item(
        actor_name=start,
        summary=f"{start} did something",
        action_type=start,
        target_type=start,
        target_id=start,
    )
    cells = csv_cells(item)
    for column in (3, 4, 5, 6):
        cell = cells[column]
        assert isinstance(cell, str)
        assert cell.startswith("'" + start[0]), (column, cell)
    # "Who" is trimmed like the page ("\tx" reads "x"); what is left is guarded too.
    name = start.strip()
    assert cells[1] == ("'" + name if name[0] in "=+-@" else name)
    # Excel gets the text as written; xlsx_file stores it as quote-prefixed text (no apostrophe
    # on screen, never a formula; raters, 22 Dec 2026).
    values = xlsx_values(item)
    for column in (3, 4, 5, 6):
        assert values[column] == csv_cells(item)[column][1:], column
    assert values[1] == name


def test_details_never_start_a_formula() -> None:
    cell = csv_cells(_item(details={"reason": "=cmd|' /C calc'!A0"}))[7]
    assert cell.startswith("{")


@pytest.mark.parametrize("control", ["\x00", "\x01", "\x07", "\x0b", "\x0c", "\x1f"])
def test_a_control_character_before_a_formula_is_dropped_then_guarded(control: str) -> None:
    item = _item(actor_name=f"{control}=1+1", summary=f"{control}=1+1 did it")
    cells = csv_cells(item)
    assert cells[1] == "'=1+1"
    assert cells[3] == "'=1+1 did it"
    values = xlsx_values(item)
    assert values[1] == "=1+1"
    assert values[3] == "=1+1 did it"


def test_control_characters_are_dropped_from_details() -> None:
    cell = csv_cells(_item(details={"reason": "a\x01b\x1fc"}))[7]
    # JSON escapes them first ("\u0001"), so nothing illegal reaches a cell either way.
    assert "\x01" not in cell and "\x1f" not in cell
    assert json.loads(cell) == {"reason": "a\x01b\x1fc"}


def test_excel_cells_are_cut_to_the_excel_limit() -> None:
    item = _item(details={"reason": "x" * 50_000}, summary="y" * 40_000)

    values = xlsx_values(item)

    for column in (3, 7):
        value = values[column]
        assert isinstance(value, str)
        assert len(value) == XLSX_CELL_MAX
        assert value.endswith("…")
    assert XLSX_CELL_MAX == 32_767
    # The CSV keeps the whole text.
    assert len(csv_cells(item)[7]) > 50_000


# --- Cap and log ---------------------------------------------------------------------------------


@pytest.mark.parametrize(("rows", "ok"), [(0, True), (3, True), (4, False)])
async def test_count_for_export_caps_the_rows(
    monkeypatch: pytest.MonkeyPatch, rows: int, ok: bool
) -> None:
    async def count(session: object, filters: AuditLogFilters) -> int:
        return rows

    monkeypatch.setattr(audit_repo, "count_audit_logs", count)
    monkeypatch.setattr(activity_export, "MAX_EXPORT_ROWS", 3)

    if ok:
        assert await activity_export.count_for_export(object(), AuditLogFilters()) == rows  # type: ignore[arg-type]
        return
    with pytest.raises(ApiError) as exc_info:
        await activity_export.count_for_export(object(), AuditLogFilters())  # type: ignore[arg-type]
    assert (exc_info.value.status_code, exc_info.value.error_code) == (422, "VALIDATION_ERROR")
    assert exc_info.value.message == (
        "That is more than 3 changes. Choose a shorter date range or add a filter."
    )


def test_the_default_cap_matches_history() -> None:
    assert activity_export.MAX_EXPORT_ROWS == 100_000


def test_the_log_line_has_ids_and_counts_never_text(caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.INFO)
    filters = AuditLogFilters(
        actor_id=ACTOR,
        action_types=("SPORT_CREATED", "SPORT_UPDATED"),
        target_type="user",
        target_id="riya.s@ahduni.edu.in",
        q="Riya Shah",
    )

    activity_export.log_export(
        actor_id=ACTOR,
        fmt="csv",
        filters=filters,
        from_date=date(2026, 12, 1),
        to_date=None,
        row_count=12,
    )

    [record] = [r for r in caplog.records if r.getMessage() == "activity.exported"]
    assert record.actor_id == str(ACTOR)  # type: ignore[attr-defined]
    assert record.format == "csv"  # type: ignore[attr-defined]
    assert record.row_count == 12  # type: ignore[attr-defined]
    assert record.filters == {  # type: ignore[attr-defined]
        "actor_id": str(ACTOR),
        "action_types": ["SPORT_CREATED", "SPORT_UPDATED"],
        "target_type": "user",
        "has_target_id": True,
        "from_date": "2026-12-01",
        "to_date": None,
        "has_q": True,
    }
    everything = " ".join(str(v) for v in vars(record).values())
    assert "Riya" not in everything and "ahduni" not in everything


# --- The shared spreadsheet helpers (History uses them too) --------------------------------------


@pytest.mark.parametrize("start", ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"])
def test_shared_formula_starts_are_prefixed(start: str) -> None:
    assert spreadsheets.escape_cell(start) == "'" + start


@pytest.mark.parametrize("safe", ["Riya", "a=b", "'=x", "", " =1"])
def test_shared_other_text_is_left_alone(safe: str) -> None:
    assert spreadsheets.escape_cell(safe) == safe


def test_shared_xlsx_text_strips_but_never_shows_a_guard_apostrophe() -> None:
    assert spreadsheets.xlsx_text(None) is None
    assert spreadsheets.xlsx_text("") is None
    assert spreadsheets.xlsx_text("\x01\x02") is None
    assert spreadsheets.xlsx_text("\x0b=1+1 then \x07bell") == "=1+1 then bell"
    assert spreadsheets.xlsx_text("Riya\tShah\n") == "Riya\tShah\n"


@pytest.mark.parametrize("text", ["=1+1", "+91 98", "-1", "@SUM(1,1)", "\tx", "Riya", "a=b"])
def test_shared_text_cell_is_text_that_excel_never_runs(text: str) -> None:
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("S")

    cell = spreadsheets.text_cell(sheet, text)

    assert cell is not None
    assert cell.value == text
    assert cell.data_type == "s"
    # A formula-like start is kept as typed, marked "quote prefix" so an edit keeps it text.
    assert bool(cell.quotePrefix) == text.startswith(("=", "+", "-", "@", "\t", "\r"))


def test_shared_text_cell_of_nothing_is_an_empty_cell() -> None:
    sheet = Workbook(write_only=True).create_sheet("S")
    assert spreadsheets.text_cell(sheet, None) is None


@pytest.mark.parametrize(
    ("kind", "from_date", "to_date", "name"),
    [
        (
            "history",
            date(2026, 12, 1),
            date(2026, 12, 7),
            "ahmedabad-university-sports-history_2026-12-01_2026-12-07",
        ),
        ("history", None, None, "ahmedabad-university-sports-history_all-dates"),
        (
            "activity",
            date(2026, 12, 1),
            None,
            "ahmedabad-university-sports-activity_from-2026-12-01",
        ),
        (
            "activity",
            None,
            date(2026, 12, 7),
            "ahmedabad-university-sports-activity_until-2026-12-07",
        ),
    ],
)
def test_shared_export_filename(
    kind: Literal["history", "activity"],
    from_date: date | None,
    to_date: date | None,
    name: str,
) -> None:
    assert spreadsheets.export_filename(kind, from_date, to_date, "csv") == f"{name}.csv"


def test_shared_header_row_is_bold_and_columns_get_widths() -> None:
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("S")

    sheet.freeze_panes = "A2"
    spreadsheets.set_column_widths(sheet, (20, 30))  # main's helper (#344)
    sheet.append(spreadsheets.bold_header(sheet, ("Name", "Email")))
    sheet.append(["Riya", "riya@ahduni.edu.in"])
    out = io.BytesIO()
    workbook.save(out)
    out.seek(0)
    saved = load_workbook(out).active

    assert saved is not None
    assert saved.freeze_panes == "A2"
    assert [c.value for c in saved[1]] == ["Name", "Email"]
    assert all(c.font.b for c in saved[1])
    assert not saved["A2"].font.b
    assert (saved.column_dimensions["A"].width, saved.column_dimensions["B"].width) == (20, 30)


def test_shared_read_chunks_streams_then_closes() -> None:
    file = tempfile.SpooledTemporaryFile(max_size=10)  # noqa: SIM115
    file.write(b"x" * (64 * 1024 + 5))
    file.seek(0)

    chunks = list(spreadsheets.read_chunks(file))

    assert [len(c) for c in chunks] == [64 * 1024, 5]
    assert file.closed


def test_shared_content_types_and_bom() -> None:
    assert spreadsheets.CSV_TYPE == "text/csv; charset=utf-8"
    assert spreadsheets.XLSX_TYPE == (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert spreadsheets.UTF8_BOM == "\ufeff"
    assert io.BytesIO(spreadsheets.UTF8_BOM.encode()).read() == b"\xef\xbb\xbf"
