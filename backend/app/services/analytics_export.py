"""CSV and Excel exports for ``GET /admin/analytics`` (#348).

Uses ``app.services.spreadsheets`` so CSV gets a UTF-8 BOM and formula-injection guards, and Excel
workbooks use write-only sheets sized to fit. All data comes from ``AnalyticsOut`` (aggregates
only, never student PII).
"""

import csv
import io
import logging
import tempfile
import uuid
from collections.abc import Iterator
from datetime import date
from typing import Any, Final

from openpyxl import Workbook

from app.schemas.analytics import AnalyticsOut
from app.services.spreadsheets import (
    CSV_TYPE,
    UTF8_BOM,
    XLSX_TYPE,
    attachment,
    escape_cell,
    read_chunks,
    saved_workbook,
    set_column_widths,
    text_cell,
)

logger = logging.getLogger(__name__)

WEEKDAY_NAMES: Final = (
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
)

CSV_COLUMNS: Final = (
    "Section",
    "Item",
    "Sport",
    "Bookings",
    "Played",
    "Cancellations",
    "Staff bookings",
    "Total people",
    "Avg group size",
    "Utilization %",
    "Booked minutes",
    "Available minutes",
    "Active users",
    "New users",
)

__all__ = [
    "CSV_TYPE",
    "XLSX_TYPE",
    "attachment",
    "csv_chunks",
    "export_filename",
    "log_export",
    "read_chunks",
    "xlsx_file",
]


def export_filename(from_date: date, to_date: date, extension: str) -> str:
    """``ahmedabad-university-sports-usage-stats_<from>_<to>.<ext>``.

    Never "AU" alone (ADR-020): the same prefix as the history and activity exports (it read
    ``au-sports-usage-stats_…`` until 25 Dec 2026). The dates are parsed ``date`` values.
    """
    return (
        "ahmedabad-university-sports-usage-stats_"
        f"{from_date.isoformat()}_{to_date.isoformat()}.{extension}"
    )


def _format_hour(hour: int) -> str:
    return f"{hour:02d}:00"


def _csv_text(value: str | None) -> str:
    return escape_cell(value) if value else ""


def _num(value: int | float | None) -> str | int | float:
    return "" if value is None else value


def _csv_rows(data: AnalyticsOut) -> list[list[str | int | float]]:
    t = data.totals
    rows: list[list[str | int | float]] = [
        [
            "Summary",
            f"{data.from_date.isoformat()} to {data.to_date.isoformat()}",
            "",
            t.bookings,
            t.played,
            t.cancellations,
            t.staff_bookings,
            t.total_players,
            _num(t.avg_party_size),
            data.utilization_pct,
            "",
            "",
            data.active_users,
            data.new_users,
        ]
    ]
    for s in data.by_sport:
        rows.append(
            [
                "Sport",
                _csv_text(s.sport_name),
                _csv_text(s.sport_name),
                s.bookings,
                "",
                "",
                "",
                s.total_players,
                _num(s.avg_party_size),
                s.utilization_pct,
                s.booked_minutes,
                s.available_minutes,
                "",
                "",
            ]
        )
    for c in data.by_court:
        rows.append(
            [
                "Court",
                _csv_text(c.venue_name),
                _csv_text(c.sport_name),
                c.bookings,
                "",
                "",
                "",
                c.total_players,
                _num(c.avg_party_size),
                c.utilization_pct,
                c.booked_minutes,
                c.available_minutes,
                "",
                "",
            ]
        )
    for m in data.monthly:
        rows.append(
            [
                "Month",
                m.month,
                "",
                m.bookings,
                "",
                m.cancellations,
                "",
                m.total_players,
                "",
                "",
                "",
                "",
                m.active_users,
                m.new_users,
            ]
        )
    for h in data.by_hour:
        rows.append(
            [
                "Hour (IST)",
                _format_hour(h.hour),
                "",
                h.bookings,
                "",
                "",
                "",
                h.total_players,
                "",
                "",
                "",
                "",
                "",
                "",
            ]
        )
    for w in data.by_weekday:
        rows.append(
            [
                "Weekday",
                WEEKDAY_NAMES[w.weekday],
                "",
                w.bookings,
                "",
                "",
                "",
                w.total_players,
                "",
                "",
                "",
                "",
                "",
                "",
            ]
        )
    return rows


def csv_chunks(data: AnalyticsOut) -> Iterator[bytes]:
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    buffer.write(UTF8_BOM)
    writer.writerow(CSV_COLUMNS)
    for row in _csv_rows(data):
        writer.writerow(row)
    yield buffer.getvalue().encode("utf-8")


def _add_sheet(
    workbook: Workbook,
    title: str,
    headers: list[str],
    widths: list[int],
    rows: list[list[Any]],
) -> None:
    sheet = workbook.create_sheet(title)
    sheet.freeze_panes = "A2"
    set_column_widths(sheet, widths)
    sheet.append(headers)
    for row in rows:
        cells = [text_cell(sheet, value) if isinstance(value, str) else value for value in row]
        sheet.append(cells)


async def xlsx_file(data: AnalyticsOut) -> tempfile.SpooledTemporaryFile[bytes]:
    workbook = Workbook(write_only=True)
    t = data.totals
    summary_rows: list[list[Any]] = [
        ["From date", data.from_date.isoformat()],
        ["To date", data.to_date.isoformat()],
        ["Total bookings", t.bookings],
        ["Played", t.played],
        ["Cancellations", t.cancellations],
        ["Staff bookings", t.staff_bookings],
        ["Total people (tentative headcount)", t.total_players],
        ["Bookings with group size recorded", t.reported_bookings],
        ["Average group size", t.avg_party_size],
        ["Court utilization %", data.utilization_pct],
        ["Active users", data.active_users],
        ["New users", data.new_users],
        ["Pending ID approvals", data.pending_approvals_count],
        ["Peak hours (IST)", ", ".join(_format_hour(h) for h in data.peak_hours) or "None"],
        [
            "Low-usage hours (IST)",
            ", ".join(_format_hour(h) for h in data.low_usage_hours) or "None",
        ],
    ]
    _add_sheet(workbook, "Summary", ["Metric", "Value"], [36, 28], summary_rows)

    _add_sheet(
        workbook,
        "By Sport",
        [
            "Sport",
            "Bookings",
            "Total people",
            "Avg group size",
            "Booked minutes",
            "Available minutes",
            "Utilization %",
        ],
        [20, 12, 14, 15, 16, 18, 14],
        [
            [
                s.sport_name,
                s.bookings,
                s.total_players,
                s.avg_party_size,
                s.booked_minutes,
                s.available_minutes,
                s.utilization_pct,
            ]
            for s in data.by_sport
        ],
    )

    _add_sheet(
        workbook,
        "By Court",
        [
            "Sport",
            "Court",
            "Capacity",
            "Bookings",
            "Total people",
            "Avg group size",
            "Booked minutes",
            "Available minutes",
            "Utilization %",
        ],
        [20, 22, 10, 12, 14, 15, 16, 18, 14],
        [
            [
                c.sport_name,
                c.venue_name,
                c.capacity,
                c.bookings,
                c.total_players,
                c.avg_party_size,
                c.booked_minutes,
                c.available_minutes,
                c.utilization_pct,
            ]
            for c in data.by_court
        ],
    )

    _add_sheet(
        workbook,
        "Monthly",
        ["Month", "Bookings", "Cancellations", "Total people", "Active users", "New users"],
        [12, 12, 14, 14, 14, 12],
        [
            [m.month, m.bookings, m.cancellations, m.total_players, m.active_users, m.new_users]
            for m in data.monthly
        ],
    )

    _add_sheet(
        workbook,
        "By Hour",
        ["Hour (IST)", "Bookings", "Total people"],
        [14, 12, 14],
        [[_format_hour(h.hour), h.bookings, h.total_players] for h in data.by_hour],
    )

    _add_sheet(
        workbook,
        "By Weekday",
        ["Weekday", "Bookings", "Total people"],
        [14, 12, 14],
        [[WEEKDAY_NAMES[w.weekday], w.bookings, w.total_players] for w in data.by_weekday],
    )

    return await saved_workbook(workbook)


def log_export(*, actor_id: uuid.UUID, fmt: str, from_date: date, to_date: date) -> None:
    logger.info(
        "analytics.exported",
        extra={
            "actor_id": str(actor_id),
            "format": fmt,
            "from_date": from_date.isoformat(),
            "to_date": to_date.isoformat(),
        },
    )
