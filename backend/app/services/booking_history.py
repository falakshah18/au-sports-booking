"""Booking History for staff: list, filters and CSV / Excel export (#70, api-design.md).

The router checks ``VIEW_HISTORY`` (all staff, View only too). Rows carry student names, emails,
programmes and admission years, so nothing here logs them (or the ``q`` text).

Exports (``csv_chunks`` / ``xlsx_file``) hold the same rows as the JSON ``total``. CSV streams
batch by batch from a server-side cursor; Excel is written in openpyxl's write-only mode to a
spooled temporary file, so neither keeps the row list in memory. Because a spreadsheet opens the
file as formulas, every text cell starting with ``=``, ``+``, ``-``, ``@``, a tab or a carriage
return gets a leading ``'`` (OWASP "CSV injection").
"""

import csv
import io
import logging
import tempfile
import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import date, datetime, timedelta
from typing import Any, Final

import anyio.to_thread
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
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

logger = logging.getLogger(__name__)

__all__ = [
    "COLUMNS",
    "DATE_RANGE_INVALID",
    "DEFAULT_RANGE_DAYS",
    "MAX_EXPORT_ROWS",
    "build_filters",
    "count_for_export",
    "csv_chunks",
    "escape_cell",
    "export_filename",
    "list_history",
    "log_export",
    "read_chunks",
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
    "Programme",
    "Admission year",
    "Status",
    "What happened",
    "Spot",
    "Cancellation reason",
    "No-show marked at",
    "No-show marked by",
    "Booked at",
)
_STATUS_WORDS: Final = {
    "played": "Played",
    "upcoming": "Upcoming",
    "no_show": "No-show",
}
_CANCEL_WORDS: Final = {
    BookingStatus.CANCELLED_BY_USER: "Cancelled by student",
    BookingStatus.CANCELLED_BY_ADMIN: "Cancelled by office",
}
_FORMULA_STARTS: Final = ("=", "+", "-", "@", "\t", "\r")
_SPREADSHEET_BATCH: Final = 500
UTF8_BOM: Final = "\ufeff"


def escape_cell(value: str) -> str:
    """``value`` with a leading ``'`` when a spreadsheet could read it as a formula."""
    return "'" + value if value.startswith(_FORMULA_STARTS) else value


def outcome_of(record: HistoryRecord, now: datetime) -> HistoryOutcome:
    """What happened to the booking, as of ``now``."""
    if record.status is BookingStatus.NO_SHOW:
        return HistoryOutcome.NO_SHOW
    if record.status is BookingStatus.CONFIRMED:
        return HistoryOutcome.PLAYED if record.end_time <= now else HistoryOutcome.UPCOMING
    return HistoryOutcome.CANCELLED


def _what_happened(record: HistoryRecord, now: datetime) -> str:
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
        program_name=record.program_name,
        admission_year=record.admission_year,
        spot_no=record.spot_no,
        status=record.status,
        outcome=outcome_of(record, now).value,
        cancellation_reason=record.cancellation_reason,
        no_show_at=to_ist(record.no_show_at) if record.no_show_at else None,
        no_show_by_name=record.no_show_by_name,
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
            no_shows=counts.no_shows,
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
    """``au-sports-history_<from>_<to>.<ext>``; an open end is written ``start`` / ``end``."""
    start = filters.from_date.isoformat() if filters.from_date else "start"
    end = filters.to_date.isoformat() if filters.to_date else "end"
    return f"au-sports-history_{start}_{end}.{extension}"


def _minute(value: datetime) -> str:
    return to_ist(value).strftime("%Y-%m-%d %H:%M")


def _text(value: str | None) -> str:
    return escape_cell(value) if value else ""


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
        _text(record.program_name),
        "" if record.admission_year is None else record.admission_year,
        record.status.value,
        _what_happened(record, now),
        record.spot_no,
        _text(record.cancellation_reason),
        _minute(record.no_show_at) if record.no_show_at else "",
        _text(record.no_show_by_name),
        _minute(record.created_at),
    ]


async def csv_chunks(session: AsyncSession, filters: HistoryFilters) -> AsyncIterator[bytes]:
    """The CSV file (UTF-8 with a BOM) in chunks of up to ~500 rows, header first."""
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    buffer.write(UTF8_BOM)
    writer.writerow(COLUMNS)
    pending = 0
    async for record in repo.stream_rows(session, filters):
        writer.writerow(_csv_row(record, filters.now))
        pending += 1
        if pending >= _SPREADSHEET_BATCH:
            yield buffer.getvalue().encode("utf-8")
            buffer.seek(0)
            buffer.truncate()
            pending = 0
    yield buffer.getvalue().encode("utf-8")


def _naive_ist(value: datetime) -> datetime:
    return to_ist(value).replace(tzinfo=None)


async def xlsx_file(
    session: AsyncSession, filters: HistoryFilters
) -> tempfile.SpooledTemporaryFile[bytes]:
    """The workbook (frozen header, auto-filter, IST date and time cells), rewound for reading."""
    workbook = Workbook(write_only=True)
    sheet = workbook.create_sheet("History")
    sheet.freeze_panes = "A2"
    sheet.append(list(COLUMNS))

    def when(value: datetime | None) -> Any:
        if value is None:
            return None
        cell = WriteOnlyCell(sheet, value=_naive_ist(value))
        cell.number_format = "yyyy-mm-dd hh:mm"
        return cell

    def day(value: date) -> Any:
        cell = WriteOnlyCell(sheet, value=value)
        cell.number_format = "yyyy-mm-dd"
        return cell

    def text(value: str | None) -> str | None:
        # XML (so Excel) can't hold most control characters and openpyxl raises on them: drop
        # them first, then guard what is left (a stripped "\x0b=1+1" must not become a formula).
        cleaned = ILLEGAL_CHARACTERS_RE.sub("", value) if value else None
        return escape_cell(cleaned) if cleaned else None

    rows = 1
    async for r in repo.stream_rows(session, filters):
        cells: list[Any] = [
            str(r.booking_id),
            day(r.booking_date),
            when(r.start_time),
            when(r.end_time),
            text(r.sport_name),
            text(r.venue_name),
            text(r.full_name),
            text(r.email),
            text(r.program_name),
            r.admission_year,
            r.status.value,
            _what_happened(r, filters.now),
            r.spot_no,
            text(r.cancellation_reason),
            when(r.no_show_at),
            text(r.no_show_by_name),
            when(r.created_at),
        ]
        sheet.append(cells)
        rows += 1
    sheet.auto_filter.ref = f"A1:{chr(ord('A') + len(COLUMNS) - 1)}{rows}"
    out = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)  # noqa: SIM115
    # Zipping 100,000 rows takes seconds of CPU: not on the event loop.
    await anyio.to_thread.run_sync(workbook.save, out)
    out.seek(0)
    return out


def read_chunks(file: tempfile.SpooledTemporaryFile[bytes]) -> Iterator[bytes]:
    """Stream a temporary file in 64 KiB pieces, then close it."""
    try:
        while chunk := file.read(64 * 1024):
            yield chunk
    finally:
        file.close()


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
