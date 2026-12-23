"""What the staff spreadsheet downloads share: History (#70) and the Activity log.

Both stream CSV (UTF-8 with a BOM, so Excel reads names correctly) and build Excel files with
openpyxl in write-only mode. A spreadsheet opens a CSV cell starting with ``=``, ``+``, ``-``,
``@``, a tab or a carriage return as a formula, so ``escape_cell`` gives such text a leading ``'``
(OWASP "CSV injection"). An Excel file says what each cell is, so ``text_cell`` stores text as
text (never a formula) and marks a formula-like start "quote prefix" (Excel keeps it text even
after an edit), with no apostrophe on screen (raters, 22 Dec 2026). XML (so Excel) cannot hold
most control characters and openpyxl raises on them, so ``xlsx_text`` drops them first.
"""

import tempfile
from collections.abc import Iterator, Sequence
from datetime import date, datetime
from typing import TYPE_CHECKING, Final, Literal

import anyio.to_thread
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE, Cell
from openpyxl.styles import Font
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
    "bold_header",
    "escape_cell",
    "export_filename",
    "naive_ist",
    "read_chunks",
    "saved_workbook",
    "set_column_widths",
    "text_cell",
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
# Never "AU" alone (decisions log): the file says whose it is in full.
_FILENAME_PREFIX: Final = "ahmedabad-university-sports"
_BOLD: Final = Font(bold=True)


def escape_cell(value: str) -> str:
    """``value`` with a leading ``'`` when a spreadsheet could read it as a formula."""
    return "'" + value if value.startswith(_FORMULA_STARTS) else value


def without_illegal_characters(value: str) -> str:
    """``value`` without the control characters XML cannot hold (tab, LF and CR stay)."""
    cleaned: str = ILLEGAL_CHARACTERS_RE.sub("", value)
    return cleaned


def xlsx_text(value: str | None) -> str | None:
    """Text an Excel cell can hold: control characters dropped; ``None`` when nothing is left.

    No guard apostrophe: ``text_cell`` keeps the text from ever running as a formula.
    """
    cleaned = without_illegal_characters(value) if value else None
    return cleaned or None


def set_column_widths(sheet: "Worksheet | WriteOnlyWorksheet", widths: Sequence[int]) -> None:
    """Size each column for its values.

    Excel shows ``####`` in a date or time cell narrower than the value it holds (its default
    width fits about eight characters), so every download would open with hashed dates until the
    reader widened the column by hand.
    """
    for index, width in enumerate(widths, start=1):
        sheet.column_dimensions[get_column_letter(index)].width = width


def bold_header(sheet: "Worksheet | WriteOnlyWorksheet", columns: Sequence[str]) -> list[Cell]:
    """The header row as bold cells, so it reads as the header (raters, 22 Dec 2026)."""
    header = []
    for name in columns:
        cell = WriteOnlyCell(sheet, value=name)
        cell.font = _BOLD
        header.append(cell)
    return header


def text_cell(sheet: "Worksheet | WriteOnlyWorksheet", value: str | None) -> Cell | None:
    """An Excel text cell holding ``value`` as written (control characters dropped).

    openpyxl would store ``"=1+1"`` as a formula; the cell is forced to text, and a formula-like
    start is marked "quote prefix" so Excel keeps it text when someone edits the cell. Excel shows
    no apostrophe (the CSV keeps its ``'`` guard; raters, 22 Dec 2026). ``None`` when empty.
    """
    text = xlsx_text(value)
    if text is None:
        return None
    cell = WriteOnlyCell(sheet, value=text)
    cell.data_type = "s"
    if text.startswith(_FORMULA_STARTS):
        cell.quotePrefix = True
    return cell


def export_filename(
    kind: Literal["history", "activity"],
    from_date: date | None,
    to_date: date | None,
    extension: str,
) -> str:
    """``ahmedabad-university-sports-<kind>_<range>.<ext>``.

    The range is ``<from>_<to>``, ``from-<date>``, ``until-<date>`` or ``all-dates`` (it used to
    read a literal ``start_end``). The dates are parsed ``date`` values, so nothing a caller types
    reaches the header.
    """
    if from_date and to_date:
        dates = f"{from_date.isoformat()}_{to_date.isoformat()}"
    elif from_date:
        dates = f"from-{from_date.isoformat()}"
    elif to_date:
        dates = f"until-{to_date.isoformat()}"
    else:
        dates = "all-dates"
    return f"{_FILENAME_PREFIX}-{kind}_{dates}.{extension}"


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
