"""What the staff spreadsheet downloads share: History (#70) and the Activity log.

Both stream CSV (UTF-8 with a BOM, so Excel reads names correctly) and build Excel files with
openpyxl in write-only mode. A spreadsheet opens a cell starting with ``=``, ``+``, ``-``, ``@``, a
tab or a carriage return as a formula, so ``escape_cell`` gives such text a leading ``'`` (OWASP
"CSV injection"). XML (so Excel) cannot hold most control characters and openpyxl raises on them,
so ``xlsx_text`` drops them first and guards what is left.
"""

import tempfile
from collections.abc import Iterator, Sequence
from datetime import datetime
from typing import TYPE_CHECKING, Final

import anyio.to_thread
from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.utils import get_column_letter

if TYPE_CHECKING:  # openpyxl keeps the write-only sheet in a private module, and it is only a type
    from openpyxl.worksheet._write_only import WriteOnlyWorksheet
    from openpyxl.worksheet.worksheet import Worksheet

from app.core.time import to_ist

__all__ = [
    "BATCH_ROWS",
    "CSV_TYPE",
    "UTF8_BOM",
    "XLSX_TYPE",
    "attachment",
    "escape_cell",
    "naive_ist",
    "read_chunks",
    "saved_workbook",
    "set_column_widths",
    "without_illegal_characters",
    "xlsx_text",
]

CSV_TYPE: Final = "text/csv; charset=utf-8"
XLSX_TYPE: Final = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
UTF8_BOM: Final = "\ufeff"
# Rows written between two CSV chunks (and fetched per server-side cursor batch).
BATCH_ROWS: Final = 500
_FORMULA_STARTS: Final = ("=", "+", "-", "@", "\t", "\r")
# A spooled file stays in memory up to this size, then moves to disk.
_SPOOL_BYTES: Final = 8 * 1024 * 1024
_READ_BYTES: Final = 64 * 1024


def escape_cell(value: str) -> str:
    """``value`` with a leading ``'`` when a spreadsheet could read it as a formula."""
    return "'" + value if value.startswith(_FORMULA_STARTS) else value


def without_illegal_characters(value: str) -> str:
    """``value`` without the control characters XML cannot hold (tab, LF and CR stay)."""
    cleaned: str = ILLEGAL_CHARACTERS_RE.sub("", value)
    return cleaned


def xlsx_text(value: str | None) -> str | None:
    """An Excel text cell: control characters dropped, then guarded; ``None`` when empty.

    Dropping comes first, so a stripped ``"\\x0b=1+1"`` cannot become a formula.
    """
    cleaned = without_illegal_characters(value) if value else None
    return escape_cell(cleaned) if cleaned else None


def set_column_widths(sheet: "Worksheet | WriteOnlyWorksheet", widths: Sequence[int]) -> None:
    """Size each column for its values.

    Excel shows ``####`` in a date or time cell narrower than the value it holds (its default
    width fits about eight characters), so every download would open with hashed dates until the
    reader widened the column by hand.
    """
    for index, width in enumerate(widths, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width


def naive_ist(value: datetime) -> datetime:
    """IST wall-clock time without a zone: what an Excel date-time cell holds."""
    return to_ist(value).replace(tzinfo=None)


def attachment(filename: str) -> str:
    """The ``Content-Disposition`` value of a download (``filename`` is built from safe parts)."""
    return f'attachment; filename="{filename}"'


async def saved_workbook(workbook: Workbook) -> tempfile.SpooledTemporaryFile[bytes]:
    """``workbook`` saved to a spooled temporary file, rewound for reading.

    Zipping 100,000 rows takes seconds of CPU, so the save runs in a worker thread, not on the
    event loop.
    """
    out = tempfile.SpooledTemporaryFile(max_size=_SPOOL_BYTES)  # noqa: SIM115
    await anyio.to_thread.run_sync(workbook.save, out)
    out.seek(0)
    return out


def read_chunks(file: tempfile.SpooledTemporaryFile[bytes]) -> Iterator[bytes]:
    """Stream a temporary file in 64 KiB pieces, then close it."""
    try:
        while chunk := file.read(_READ_BYTES):
            yield chunk
    finally:
        file.close()
