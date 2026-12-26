"""CSV and Excel usage-stats exports (#348)."""

import csv
import io
from datetime import date

import pytest
from openpyxl import load_workbook

from app.schemas.analytics import (
    AnalyticsCourtOut,
    AnalyticsHourOut,
    AnalyticsMonthOut,
    AnalyticsOut,
    AnalyticsSportOut,
    AnalyticsTotalsOut,
    AnalyticsWeekdayOut,
)
from app.services.analytics_export import CSV_COLUMNS, csv_chunks, export_filename, xlsx_file

DATA = AnalyticsOut(
    from_date=date(2026, 1, 1),
    to_date=date(2026, 12, 31),
    pending_approvals_count=2,
    totals=AnalyticsTotalsOut(
        bookings=3,
        played=2,
        cancellations=1,
        staff_bookings=1,
        total_players=7,
        reported_bookings=3,
        avg_party_size=2.3,
    ),
    monthly=[
        AnalyticsMonthOut(
            month="2026-01",
            bookings=3,
            cancellations=1,
            active_users=2,
            new_users=1,
            total_players=7,
        )
    ],
    by_sport=[
        AnalyticsSportOut(
            sport_id=1,
            sport_name="=Badminton",
            bookings=3,
            total_players=7,
            avg_party_size=2.3,
            booked_minutes=180,
            available_minutes=600,
            utilization_pct=30.0,
        )
    ],
    by_court=[
        AnalyticsCourtOut(
            venue_id=1,
            venue_name="Court 1",
            sport_name="Badminton",
            capacity=1,
            bookings=3,
            total_players=7,
            avg_party_size=2.3,
            booked_minutes=180,
            available_minutes=600,
            utilization_pct=30.0,
        )
    ],
    by_hour=[AnalyticsHourOut(hour=9, bookings=3, total_players=7)],
    by_weekday=[AnalyticsWeekdayOut(weekday=0, bookings=3, total_players=7)],
    peak_hours=[9],
    low_usage_hours=[],
    utilization_pct=30.0,
    active_users=2,
    new_users=1,
)


def test_csv_has_a_bom_the_documented_columns_and_every_section() -> None:
    chunks = list(csv_chunks(DATA))
    assert len(chunks) == 1
    text = chunks[0].decode("utf-8")
    assert text.startswith("\ufeff")
    rows = list(csv.reader(io.StringIO(text.removeprefix("\ufeff"))))
    assert rows[0] == list(CSV_COLUMNS)
    assert rows[1][0] == "Summary"
    assert rows[1][7] == "7"
    assert rows[1][8] == "2.3"
    assert [row[0] for row in rows[2:]] == ["Sport", "Court", "Month", "Hour (IST)", "Weekday"]
    assert rows[2][1] == "'=Badminton"  # formula-injection guard
    assert rows[2][7] == "7"
    assert rows[3][7] == "7"
    assert rows[4][7] == "7"
    assert rows[5][7] == "7"
    assert rows[6][7] == "7"


@pytest.mark.asyncio
async def test_xlsx_has_the_summary_and_each_breakdown_sheet() -> None:
    file = await xlsx_file(DATA)
    try:
        workbook = load_workbook(io.BytesIO(file.read()))
    finally:
        file.close()
    assert workbook.sheetnames == [
        "Summary",
        "By Sport",
        "By Court",
        "Monthly",
        "By Hour",
        "By Weekday",
    ]
    summary = dict(workbook["Summary"].values)
    assert summary["Total people (tentative headcount)"] == 7
    assert summary["Bookings with group size recorded"] == 3
    assert summary["Average group size"] == 2.3
    assert workbook["By Sport"]["A2"].value == "=Badminton"
    assert workbook["By Sport"]["A2"].quotePrefix
    assert workbook["By Sport"]["C2"].value == 7
    assert workbook["By Court"]["C2"].value == 1
    assert workbook["By Court"]["E2"].value == 7
    assert workbook["Monthly"]["D2"].value == 7
    assert workbook["By Hour"]["C2"].value == 7
    assert workbook["By Weekday"]["C2"].value == 7


def test_export_filename_is_stable_and_has_the_requested_extension() -> None:
    assert export_filename(date(2026, 1, 1), date(2026, 12, 31), "csv") == (
        "ahmedabad-university-sports-usage-stats_2026-01-01_2026-12-31.csv"
    )
    assert export_filename(date(2026, 1, 1), date(2026, 12, 31), "xlsx") == (
        "ahmedabad-university-sports-usage-stats_2026-01-01_2026-12-31.xlsx"
    )


@pytest.mark.parametrize("extension", ["csv", "xlsx"])
def test_export_filename_names_the_university_in_full(extension: str) -> None:
    """Never "AU" alone (ADR-020; QA 25 Dec 2026, F-04): the same prefix as the other exports."""
    name = export_filename(date(2026, 12, 1), date(2026, 12, 25), extension)
    assert name.startswith("ahmedabad-university-sports-usage-stats_")
    assert "au-sports" not in name.removeprefix("ahmedabad-university-sports")
