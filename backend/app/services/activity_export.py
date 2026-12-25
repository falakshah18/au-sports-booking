"""The Activity log as a spreadsheet: ``GET /admin/audit-logs?format=csv|xlsx`` (api-design.md).

Super admins and Admins (the router checks ``VIEW_AUDIT_LOG``, as for the page). The download has
every row the page would list for the same filters, newest first, with no paging, capped at
``MAX_EXPORT_ROWS`` (``422`` above it, before anything is sent). Rows are read in batches through
a server-side cursor (``stream_audit_logs``); each batch gets its labels
(``activity_log.resolve_rows``) and then, in a worker thread, its plain-English summaries
(``activity_log.items_from``), the code behind the page, so a row says exactly what the page says.
CSV streams batch by batch; Excel is written in openpyxl's write-only mode to a spooled temporary
file and zipped, both off the event loop.

Every text cell has the control characters XML cannot hold dropped (in CSV too, so both files
match), then a leading ``'`` when it would start a formula (``app/services/spreadsheets.py``).
Excel cells longer than Excel's limit are cut and end with ``…``.

Rows hold names, reasons and redacted ``details``, so nothing here logs them or the search text:
``log_export`` writes ids, counts and which filters were used.
"""

import contextlib
import csv
import io
import json
import logging
import tempfile
import uuid
from collections.abc import AsyncGenerator, AsyncIterator
from datetime import date, datetime
from typing import Any, Final

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.user import is_tombstone_email
from app.repositories import audit_logs as audit_repo
from app.repositories.audit_logs import AuditLogFilters
from app.schemas.audit_logs import AuditLogItem
from app.services import spreadsheets
from app.services.activity_log import DELETED_USER, ResolvedRows, items_from, resolve_rows
from app.services.audit_summaries import ROLE_WORDS
from app.services.spreadsheets import (
    UTF8_BOM,
    ClientGone,
    discarded_on_error,
    escape_cell,
    naive_ist,
    off_the_loop,
    saved_workbook,
    set_column_widths,
    stop_if_gone,
    text_cell,
    without_illegal_characters,
)

logger = logging.getLogger(__name__)

__all__ = [
    "COLUMNS",
    "COLUMN_WIDTHS",
    "DELETED_WHO",
    "MAX_EXPORT_ROWS",
    "SYSTEM_WHO",
    "UNKNOWN_WHO",
    "XLSX_CELL_MAX",
    "count_for_export",
    "csv_cells",
    "csv_chunks",
    "details_text",
    "export_filename",
    "log_export",
    "who",
    "xlsx_file",
    "xlsx_values",
]

MAX_EXPORT_ROWS: Final = 100_000
TOO_MANY_ROWS: Final = (
    "That is more than {limit:,} changes. Choose a shorter date range or add a filter."
)
COLUMNS: Final = (
    "When (IST)",
    "Who",
    "Role",
    "What happened",
    "Action",
    "Target type",
    "Target id",
    "Details",
)
# Excel character units, one per column: room for a date-time (16), a UUID (36) and a summary,
# so a download opens readable instead of showing "####" in every date cell.
COLUMN_WIDTHS: Final = (18, 24, 12, 60, 26, 12, 38, 60)
# The "Who" words of the page (frontend features/audit/auditCopy.ts, actorWords).
SYSTEM_WHO: Final = "System (automatic)"
DELETED_WHO: Final = DELETED_USER
UNKNOWN_WHO: Final = "Someone no longer on file"
# Excel refuses longer text in one cell (it "repairs" the file and drops it).
XLSX_CELL_MAX: Final = 32_767
_CUT_MARK: Final = "…"
_MINUTE: Final = "%Y-%m-%d %H:%M"
_SHEET: Final = "Activity"


def export_filename(from_date: date | None, to_date: date | None, extension: str) -> str:
    """``ahmedabad-university-sports-activity_<from>_<to>.<ext>`` (see ``spreadsheets``).

    The dates are parsed ``date`` values, so nothing a caller types reaches the header.
    """
    return spreadsheets.export_filename("activity", from_date, to_date, extension)


def who(item: AuditLogItem) -> str:
    """The page's "Who": a name, else the email, "Deleted user", or "System (automatic)"."""
    if item.actor_id is None:
        return SYSTEM_WHO
    email = (item.actor_email or "").strip()
    # An anonymised account (#151) never shows a name or its tombstone address, as in the summary.
    if is_tombstone_email(email):
        return DELETED_WHO
    return (item.actor_name or "").strip() or email or UNKNOWN_WHO


def _role(item: AuditLogItem) -> str:
    return ROLE_WORDS.get(item.actor_role, "") if item.actor_role is not None else ""


def details_text(details: dict[str, Any]) -> str:
    """The redacted ``details`` as compact JSON (names kept readable); empty for ``{}``."""
    if not details:
        return ""
    return json.dumps(details, ensure_ascii=False, separators=(",", ":"))


def _cell(value: str) -> str:
    """A text cell: control characters dropped first, then guarded against formulas."""
    return escape_cell(without_illegal_characters(value))


def _plain_texts(item: AuditLogItem) -> list[str]:
    """Every column but "When", as written (no guard)."""
    return [
        who(item),
        _role(item),
        item.summary,
        item.action_type,
        item.target_type,
        item.target_id,
        details_text(item.details),
    ]


def csv_cells(item: AuditLogItem) -> list[str]:
    """One CSV row: "When" as IST ``YYYY-MM-DD HH:MM``, then the guarded text."""
    return [to_ist(item.created_at).strftime(_MINUTE), *(_cell(t) for t in _plain_texts(item))]


def _fit(value: str) -> str | None:
    """Text for an Excel cell: control characters dropped, cut to Excel's limit; no guard."""
    value = without_illegal_characters(value) if value else value
    if not value:
        return None
    if len(value) > XLSX_CELL_MAX:
        return value[: XLSX_CELL_MAX - len(_CUT_MARK)] + _CUT_MARK
    return value


def xlsx_values(item: AuditLogItem) -> list[datetime | str | None]:
    """One Excel row: "When" as an IST wall-clock datetime, then the text as written (cut to fit).

    No guard apostrophe: ``xlsx_file`` stores each as a quote-prefixed text cell, which Excel never
    runs (raters, 22 Dec 2026: the apostrophe showed in Excel).
    """
    return [naive_ist(item.created_at), *(_fit(text) for text in _plain_texts(item))]


async def count_for_export(session: AsyncSession, filters: AuditLogFilters) -> int:
    """The number of rows a download would hold; ``422`` above ``MAX_EXPORT_ROWS``."""
    total = await audit_repo.count_audit_logs(session, filters)
    if total > MAX_EXPORT_ROWS:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, TOO_MANY_ROWS.format(limit=MAX_EXPORT_ROWS))
    return total


async def _row_batches(
    session: AsyncSession, filters: AuditLogFilters
) -> AsyncGenerator[ResolvedRows]:
    async with contextlib.aclosing(audit_repo.stream_audit_logs(session, filters)) as batches:
        async for rows in batches:
            yield await resolve_rows(session, rows)


async def csv_chunks(session: AsyncSession, filters: AuditLogFilters) -> AsyncIterator[bytes]:
    """The CSV file (UTF-8 with a BOM): the header first, then one chunk per batch of rows."""
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    buffer.write(UTF8_BOM)
    writer.writerow(COLUMNS)

    def write(batch: ResolvedRows) -> None:
        writer.writerows(csv_cells(item) for item in items_from(batch))

    async with contextlib.aclosing(_row_batches(session, filters)) as batches:
        async for batch in batches:
            await off_the_loop(write, batch)
            yield buffer.getvalue().encode("utf-8")
            buffer.seek(0)
            buffer.truncate()
    if tail := buffer.getvalue():  # only the header when nothing matched
        yield tail.encode("utf-8")


async def xlsx_file(
    session: AsyncSession, filters: AuditLogFilters, *, client_gone: ClientGone | None = None
) -> tempfile.SpooledTemporaryFile[bytes]:
    """The workbook (one "Activity" sheet, frozen header, auto-filter), rewound for reading.

    Raises ``ClientGoneError`` when ``client_gone`` says the download is no longer wanted.
    """
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet(_SHEET)
    sheet.freeze_panes = "A2"
    set_column_widths(sheet, COLUMN_WIDTHS)
    sheet.append(spreadsheets.bold_header(sheet, COLUMNS))

    def append(batch: ResolvedRows) -> int:
        items = items_from(batch)
        for item in items:
            cell = WriteOnlyCell(sheet, value=naive_ist(item.created_at))
            cell.number_format = "yyyy-mm-dd hh:mm"
            texts = (_fit(text) for text in _plain_texts(item))  # the same cells as xlsx_values
            sheet.append([cell, *(text_cell(sheet, text) for text in texts)])
        return len(items)

    rows = 1
    with discarded_on_error(workbook):
        async with contextlib.aclosing(_row_batches(session, filters)) as batches:
            async for batch in batches:
                await stop_if_gone(client_gone)
                rows += await off_the_loop(append, batch)
        await stop_if_gone(client_gone)  # before the zip
    sheet.auto_filter.ref = f"A1:{chr(ord('A') + len(COLUMNS) - 1)}{rows}"
    return await saved_workbook(workbook)


def log_export(
    *,
    actor_id: uuid.UUID,
    fmt: str,
    filters: AuditLogFilters,
    from_date: date | None,
    to_date: date | None,
    row_count: int,
) -> None:
    """``activity.exported``: who, which filters, how many rows.

    No names, emails, search text or ``target_id`` (free text, so it could hold any of those):
    ``has_q`` and ``has_target_id`` say whether they were used.
    """
    logger.info(
        "activity.exported",
        extra={
            "actor_id": str(actor_id),
            "format": fmt,
            "row_count": row_count,
            "filters": {
                "actor_id": str(filters.actor_id) if filters.actor_id else None,
                "action_types": list(filters.action_types) if filters.action_types else None,
                "target_type": filters.target_type,
                "has_target_id": filters.target_id is not None,
                "from_date": from_date.isoformat() if from_date else None,
                "to_date": to_date.isoformat() if to_date else None,
                "has_q": filters.q is not None,
            },
        },
    )
