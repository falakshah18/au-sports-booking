"""Booking History for staff: list, filters and CSV / Excel export (#70, api-design.md).

The router checks ``VIEW_HISTORY`` (every staff role). Rows carry student names and emails, so
nothing here logs them (or the ``q`` text).

Exports (``csv_chunks`` / ``xlsx_file``) hold the same rows as the JSON ``total``. CSV streams
batch by batch from a server-side cursor; Excel is written in openpyxl's write-only mode to a
spooled temporary file, so neither keeps the row list in memory. Because a spreadsheet opens the
file as formulas, every text cell starting with ``=``, ``+``, ``-``, ``@``, a tab or a carriage
return gets a leading ``'`` (OWASP "CSV injection"; ``app/services/spreadsheets.py``, shared with
the Activity log download).
"""

import contextlib
import csv
import io
import logging
import tempfile
import uuid
from collections.abc import AsyncIterator
from datetime import date, datetime, timedelta
from typing import Any, Final

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.models.enums import BookingStatus
from app.repositories import booking_history as repo
from app.repositories.booking_history import HistoryFilters, HistoryRecord, statuses_for
from app.schemas.history import (
    HistoryItem,
    HistoryOutcome,
    HistoryPage,
    HistoryStatus,
    HistoryUserSummary,
)
from app.services import spreadsheets
from app.services.spreadsheets import (
    BATCH_ROWS,
    UTF8_BOM,
    ClientGone,
    discarded_on_error,
    escape_cell,
    naive_ist,
    off_the_loop,
    read_chunks,
    saved_workbook,
    set_column_widths,
    stop_if_gone,
    text_cell,
)

logger = logging.getLogger(__name__)

__all__ = [
    "BOOKED_BY_STAFF",
    "BOOKED_BY_STUDENT",
    "CANCELLED_BY_STAFF_MEMBER",
    "COLUMNS",
    "DATE_RANGE_INVALID",
    "DEFAULT_RANGE_DAYS",
    "MAX_EXPORT_ROWS",
    "booked_by",
    "build_filters",
    "count_for_export",
    "csv_chunks",
    "escape_cell",
    "export_filename",
    "list_history",
    "log_export",
    "read_chunks",
    "status_words",
    "xlsx_file",
]

DEFAULT_RANGE_DAYS: Final = 30
MAX_EXPORT_ROWS: Final = 100_000
SEARCH_MAX_LENGTH: Final = 100
DATE_RANGE_INVALID: Final = "from_date must be on or before to_date."
SEARCH_BAD: Final = "Search can't contain that character."
SEARCH_TOO_LONG: Final = "Search must be no more than 100 characters."
TOO_MANY_ROWS: Final = (
    "That is more than {limit:,} bookings. Choose a shorter date range or add a filter."
)

COLUMNS: Final = (
    "Booking ID",
    "Date",
    "Start",
    "End",
    "Sport",
    "Court",
    "Student name",
    "Student email",
    "Booked by",
    "Status",
    "What happened",
    "Spot",
    "People",
    "Cancellation reason",
    "Booked at",
)
# Excel character units, one per column: a date-time needs 16, a UUID 36. Excel shows "####"
# in a date cell narrower than its value, so every download opened with hashed dates.
COLUMN_WIDTHS: Final = (38, 12, 18, 18, 16, 16, 22, 30, 12, 14, 40, 8, 10, 30, 18)
_STATUS_WORDS: Final = {
    "played": "Played",
    "upcoming": "Upcoming",
}
_CANCEL_WORDS: Final = {
    BookingStatus.CANCELLED_BY_USER: "Cancelled by student",
    BookingStatus.CANCELLED_BY_ADMIN: "Cancelled by office",
}
# "Status" in words (raters, 22 Dec 2026: the raw ``CANCELLED_BY_ADMIN`` read as code).
_STATUS_CELL: Final = {
    BookingStatus.CONFIRMED: "Confirmed",
    BookingStatus.CANCELLED_BY_USER: "Cancelled by student",
    BookingStatus.CANCELLED_BY_ADMIN: "Cancelled by office",
}
# "Booked by": a staff member's own booking (ADR-017, open item 35) or a student's.
BOOKED_BY_STAFF: Final = "Staff"
BOOKED_BY_STUDENT: Final = "Student"
CANCELLED_BY_STAFF_MEMBER: Final = "Cancelled by staff member"


def outcome_of(record: HistoryRecord, now: datetime) -> HistoryOutcome:
    """What happened to the booking, as of ``now``."""
    if record.status is BookingStatus.CONFIRMED:
        return HistoryOutcome.PLAYED if record.end_time <= now else HistoryOutcome.UPCOMING
    return HistoryOutcome.CANCELLED


def _what_happened(record: HistoryRecord, now: datetime) -> str:
    if record.booked_by_staff and record.status is BookingStatus.CANCELLED_BY_USER:
        # A staff member cancelled their own booking (ADR-017): not "by student".
        return CANCELLED_BY_STAFF_MEMBER
    if record.status in _CANCEL_WORDS:
        return _CANCEL_WORDS[record.status]
    return _STATUS_WORDS[outcome_of(record, now).value]


def build_filters(
    *,
    now: datetime,
    user_id: uuid.UUID | None,
    sport_id: int | None,
    venue_id: int | None,
    status: list[HistoryStatus] | None,
    outcome: HistoryOutcome | None,
    from_date: date | None,
    to_date: date | None,
    q: str | None,
) -> HistoryFilters:
    """Validate and normalise the query. No dates at all means the last 30 days (IST)."""
    if from_date is not None and to_date is not None and from_date > to_date:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, DATE_RANGE_INVALID)
    term = q.strip() if q is not None else None
    if term is not None and len(term) > SEARCH_MAX_LENGTH:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, SEARCH_TOO_LONG)
    if term is not None and "\x00" in term:  # PostgreSQL text cannot hold NUL
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, SEARCH_BAD)
    if from_date is None and to_date is None:
        to_date = to_ist(now).date()
        from_date = to_date - timedelta(days=DEFAULT_RANGE_DAYS - 1)
    return HistoryFilters(
        now=now,
        user_id=user_id,
        sport_id=sport_id,
        venue_id=venue_id,
        statuses=statuses_for(status) if status else None,
        outcome=outcome,
        from_date=from_date,
        to_date=to_date,
        q=term or None,
    )


def _item(record: HistoryRecord, now: datetime) -> HistoryItem:
    return HistoryItem(
        booking_id=record.booking_id,
        booking_date=record.booking_date,
        start_time=to_ist(record.start_time),
        end_time=to_ist(record.end_time),
        sport_id=record.sport_id,
        sport_name=record.sport_name,
        venue_id=record.venue_id,
        venue_name=record.venue_name,
        user_id=record.user_id,
        student_name=record.full_name,
        student_email=record.email,
        booked_by_staff=record.booked_by_staff,
        spot_no=record.spot_no,
        player_count=record.player_count,
        status=record.status,
        outcome=outcome_of(record, now).value,
        cancellation_reason=record.cancellation_reason,
        created_at=to_ist(record.created_at),
    )


async def list_history(
    session: AsyncSession, filters: HistoryFilters, *, page: int, page_size: int
) -> HistoryPage:
    """One page of History, newest start first; ``user_summary`` when ``user_id`` is filtered."""
    total = await repo.count_rows(session, filters)
    records = await repo.list_page(session, filters, page=page, page_size=page_size)
    summary = None
    if filters.user_id is not None:
        counts = await repo.summarize(session, filters)
        summary = HistoryUserSummary(
            bookings=counts.bookings,
            played=counts.played,
            cancellations=counts.cancellations,
        )
    return HistoryPage(
        items=[_item(record, filters.now) for record in records],
        total=total,
        page=page,
        page_size=page_size,
        user_summary=summary,
    )


async def count_for_export(session: AsyncSession, filters: HistoryFilters) -> int:
    """The number of rows an export would hold; ``422`` above ``MAX_EXPORT_ROWS``."""
    total = await repo.count_rows(session, filters)
    if total > MAX_EXPORT_ROWS:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, TOO_MANY_ROWS.format(limit=MAX_EXPORT_ROWS))
    return total


def export_filename(filters: HistoryFilters, extension: str) -> str:
    """``ahmedabad-university-sports-history_<from>_<to>.<ext>`` (see ``spreadsheets``)."""
    return spreadsheets.export_filename("history", filters.from_date, filters.to_date, extension)


def status_words(record: HistoryRecord) -> str:
    """The "Status" cell in words, as History writes it (not ``CANCELLED_BY_ADMIN``).

    A staff member's own booking that they cancelled is "Cancelled by staff member", as in the
    Outcome column, never "Cancelled by student" (ADR-017).
    """
    if record.booked_by_staff and record.status is BookingStatus.CANCELLED_BY_USER:
        return CANCELLED_BY_STAFF_MEMBER
    return _STATUS_CELL[record.status]


def _minute(value: datetime) -> str:
    return to_ist(value).strftime("%Y-%m-%d %H:%M")


def _text(value: str | None) -> str:
    return escape_cell(value) if value else ""


def booked_by(record: HistoryRecord) -> str:
    """The "Booked by" cell: ``Staff`` or ``Student``."""
    return BOOKED_BY_STAFF if record.booked_by_staff else BOOKED_BY_STUDENT


def _csv_row(record: HistoryRecord, now: datetime) -> list[str | int]:
    return [
        str(record.booking_id),
        record.booking_date.isoformat(),
        _minute(record.start_time),
        _minute(record.end_time),
        _text(record.sport_name),
        _text(record.venue_name),
        _text(record.full_name),
        _text(record.email),
        booked_by(record),
        status_words(record),
        _what_happened(record, now),
        record.spot_no,
        record.player_count if record.player_count is not None else "",
        _text(record.cancellation_reason),
        _minute(record.created_at),
    ]


async def csv_chunks(session: AsyncSession, filters: HistoryFilters) -> AsyncIterator[bytes]:
    """The CSV file (UTF-8 with a BOM) in chunks of up to ~500 rows, header first."""
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    buffer.write(UTF8_BOM)
    writer.writerow(COLUMNS)

    def write(records: list[HistoryRecord]) -> None:
        writer.writerows(_csv_row(record, filters.now) for record in records)

    pending = 0
    async with contextlib.aclosing(repo.stream_rows(session, filters)) as batches:
        async for records in batches:
            await off_the_loop(write, records)
            pending += len(records)
            if pending >= BATCH_ROWS:
                yield buffer.getvalue().encode("utf-8")
                buffer.seek(0)
                buffer.truncate()
                pending = 0
    yield buffer.getvalue().encode("utf-8")


async def xlsx_file(
    session: AsyncSession, filters: HistoryFilters, *, client_gone: ClientGone | None = None
) -> tempfile.SpooledTemporaryFile[bytes]:
    """The workbook (frozen header, auto-filter, IST date and time cells), rewound for reading.

    Raises ``ClientGoneError`` when ``client_gone`` says the download is no longer wanted.
    """
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("History")
    sheet.freeze_panes = "A2"
    set_column_widths(sheet, COLUMN_WIDTHS)
    sheet.append(spreadsheets.bold_header(sheet, COLUMNS))

    def when(value: datetime | None) -> Any:
        if value is None:
            return None
        cell = WriteOnlyCell(sheet, value=naive_ist(value))
        cell.number_format = "yyyy-mm-dd hh:mm"
        return cell

    def day(value: date) -> Any:
        cell = WriteOnlyCell(sheet, value=value)
        cell.number_format = "yyyy-mm-dd"
        return cell

    def append(records: list[HistoryRecord]) -> None:
        for r in records:
            cells: list[Any] = [
                str(r.booking_id),
                day(r.booking_date),
                when(r.start_time),
                when(r.end_time),
                text_cell(sheet, r.sport_name),
                text_cell(sheet, r.venue_name),
                text_cell(sheet, r.full_name),
                text_cell(sheet, r.email),
                booked_by(r),
                status_words(r),
                _what_happened(r, filters.now),
                r.spot_no,
                r.player_count,
                text_cell(sheet, r.cancellation_reason),
                when(r.created_at),
            ]
            sheet.append(cells)

    rows = 1
    with discarded_on_error(workbook):
        async with contextlib.aclosing(repo.stream_rows(session, filters)) as batches:
            async for records in batches:
                await stop_if_gone(client_gone)
                await off_the_loop(append, records)
                rows += len(records)
        await stop_if_gone(client_gone)  # before the zip
    sheet.auto_filter.ref = f"A1:{chr(ord('A') + len(COLUMNS) - 1)}{rows}"
    return await saved_workbook(workbook)


def log_export(*, actor_id: uuid.UUID, fmt: str, filters: HistoryFilters, row_count: int) -> None:
    """``history.exported``: who, which filters, how many rows. No names, emails or search text."""
    logger.info(
        "history.exported",
        extra={
            "actor_id": str(actor_id),
            "format": fmt,
            "row_count": row_count,
            "filters": {
                "user_id": str(filters.user_id) if filters.user_id else None,
                "sport_id": filters.sport_id,
                "venue_id": filters.venue_id,
                "status": sorted(filters.statuses) if filters.statuses else None,
                "outcome": filters.outcome.value if filters.outcome else None,
                "from_date": filters.from_date.isoformat() if filters.from_date else None,
                "to_date": filters.to_date.isoformat() if filters.to_date else None,
                "has_q": filters.q is not None,
            },
        },
    )
