"""Integration tests for ``GET /api/v1/admin/bookings/history`` (#70): list, filters, exports."""

import csv
import io
import logging
import tracemalloc
import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now
from app.core.time import IST
from app.models import Booking, User
from app.models.enums import BookingStatus, Role
from app.repositories.booking_history import HistoryFilters
from app.services import booking_history
from tests.conftest import ClientAs
from tests.factories import (
    make_booking,
    make_program,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

PATH = "/api/v1/admin/bookings/history"
# 5:05 PM IST on 11 Dec 2026.
NOW = datetime(2026, 12, 11, 11, 35, tzinfo=UTC)
# 2:00 PM IST on 11 Dec 2026: ended by NOW.
PAST = datetime(2026, 12, 11, 8, 30, tzinfo=UTC)


def _naive(year: int, month: int, day: int, hour: int = 0, minute: int = 0) -> datetime:
    """An Excel cell value: IST wall-clock time without a zone."""
    return datetime(year, month, day, hour, minute, tzinfo=UTC).replace(tzinfo=None)


HEADER = [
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
]


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession, test_app: Any) -> None:
    await make_settings(db_session)
    test_app.dependency_overrides[get_now] = lambda: NOW.astimezone(IST)


async def _get(client: httpx.AsyncClient, **params: object) -> httpx.Response:
    return await client.get(PATH, params={k: str(v) for k, v in params.items()})


def _ids(response: httpx.Response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item["booking_id"] for item in response.json()["items"]]


@pytest.fixture
async def admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN)


async def test_row_shape_and_order(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    ravi = await make_staff(db_session, role=Role.RECEPTION_ADMIN, full_name="Ravi Kumar")
    bba = await make_program(db_session, name="BBA")
    riya = await make_student(
        db_session,
        full_name="Riya Shah",
        email="riya.s@ahduni.edu.in",
        program=bba,
        admission_year=2023,
    )
    court = await make_venue(
        db_session, await make_sport(db_session, name="Badminton"), name="Court 1"
    )
    early = await make_booking(db_session, riya, court, PAST - timedelta(hours=3))
    late = await make_booking(
        db_session,
        riya,
        court,
        PAST,
        status=BookingStatus.NO_SHOW,
        no_show_at=PAST + timedelta(minutes=12),
        no_show_by=ravi.id,
    )

    response = await _get(client_as(admin))

    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert (body["total"], body["page"], body["page_size"]) == (2, 1, 25)
    assert "user_summary" in body and body["user_summary"] is None
    assert _ids(response) == [str(late.id), str(early.id)]
    row = body["items"][0]
    assert row == {
        "booking_id": str(late.id),
        "booking_date": "2026-12-11",
        "start_time": "2026-12-11T14:00:00+05:30",
        "end_time": "2026-12-11T15:00:00+05:30",
        "sport_id": court.sport_id,
        "sport_name": "Badminton",
        "venue_id": court.id,
        "venue_name": "Court 1",
        "user_id": str(riya.id),
        "student_name": "Riya Shah",
        "student_email": "riya.s@ahduni.edu.in",
        "program_name": "BBA",
        "admission_year": 2023,
        "spot_no": 1,
        "status": "NO_SHOW",
        "outcome": "no_show",
        "cancellation_reason": None,
        "no_show_at": "2026-12-11T14:12:00+05:30",
        "no_show_by_name": "Ravi Kumar",
        "created_at": row["created_at"],
    }
    assert row["created_at"].endswith("+05:30")


async def test_filters_narrow_across_statuses_sports_courts_and_dates(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session, full_name="Riya Shah", email="riya.s@ahduni.edu.in")
    aman = await make_student(db_session, full_name="Aman Joshi", email="aman.j@ahduni.edu.in")
    badminton = await make_sport(db_session, name="Badminton")
    squash = await make_sport(db_session, name="Squash")
    court1 = await make_venue(db_session, badminton)
    court2 = await make_venue(db_session, badminton)
    squash1 = await make_venue(db_session, squash)
    played = await make_booking(db_session, riya, court1, PAST)
    upcoming = await make_booking(db_session, riya, court1, NOW + timedelta(hours=2))
    no_show = await make_booking(db_session, aman, court2, PAST, status=BookingStatus.NO_SHOW)
    by_user = await make_booking(
        db_session, aman, squash1, PAST, status=BookingStatus.CANCELLED_BY_USER
    )
    by_admin = await make_booking(
        db_session, riya, squash1, PAST, status=BookingStatus.CANCELLED_BY_ADMIN
    )
    old = await make_booking(db_session, riya, court1, PAST - timedelta(days=5))
    client = client_as(admin)

    def ids(*bookings: Booking) -> set[str]:
        return {str(b.id) for b in bookings}

    everything = ids(played, upcoming, no_show, by_user, by_admin, old)
    assert set(_ids(await _get(client))) == everything
    assert set(_ids(await _get(client, sport_id=squash.id))) == ids(by_user, by_admin)
    assert set(_ids(await _get(client, venue_id=court2.id))) == ids(no_show)
    assert set(_ids(await _get(client, user_id=aman.id))) == ids(no_show, by_user)
    assert set(_ids(await _get(client, status="CONFIRMED"))) == ids(played, upcoming, old)
    assert set(_ids(await _get(client, status="NO_SHOW"))) == ids(no_show)
    assert set(_ids(await _get(client, status="CANCELLED_BY_USER"))) == ids(by_user)
    assert set(_ids(await _get(client, status="CANCELLED_BY_ADMIN"))) == ids(by_admin)
    assert set(_ids(await _get(client, status="CANCELLED"))) == ids(by_user, by_admin)
    assert set(_ids(await _get(client, outcome="played"))) == ids(played, old)
    assert set(_ids(await _get(client, outcome="upcoming"))) == ids(upcoming)
    assert set(_ids(await _get(client, outcome="no_show"))) == ids(no_show)
    assert set(_ids(await _get(client, outcome="cancelled"))) == ids(by_user, by_admin)
    assert set(_ids(await _get(client, status="CONFIRMED", outcome="played"))) == ids(played, old)
    assert _ids(await _get(client, status="NO_SHOW", outcome="played")) == []
    day = "2026-12-11"
    assert set(_ids(await _get(client, from_date=day, to_date=day))) == ids(
        played, upcoming, no_show, by_user, by_admin
    )
    assert _ids(await _get(client, from_date="2026-12-06", to_date="2026-12-06")) == [str(old.id)]
    assert _ids(await _get(client, from_date="2026-12-12")) == []


async def test_dates_default_to_the_last_30_days(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session)
    court = await make_venue(db_session)
    inside = await make_booking(db_session, riya, court, PAST - timedelta(days=29))
    await make_booking(db_session, riya, court, PAST - timedelta(days=31))

    assert _ids(await _get(client_as(admin))) == [str(inside.id)]
    explicit = await _get(client_as(admin), from_date="2026-01-01")
    assert len(_ids(explicit)) == 2


async def test_search_is_a_case_insensitive_literal_substring(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    court = await make_venue(db_session)
    riya = await make_student(db_session, full_name="Riya Shah", email="riya.s@ahduni.edu.in")
    odd = await make_student(db_session, full_name="100%_Sure", email="odd@ahduni.edu.in")
    await make_booking(db_session, riya, court, PAST)
    odd_booking = await make_booking(db_session, odd, court, PAST)
    client = client_as(admin)

    assert len(_ids(await _get(client, q="rIyA sh"))) == 1
    assert len(_ids(await _get(client, q="RIYA.S@AHD"))) == 1
    assert _ids(await _get(client, q="0%_S")) == [str(odd_booking.id)]
    assert _ids(await _get(client, q="%")) == [str(odd_booking.id)]
    assert _ids(await _get(client, q="nobody")) == []


async def test_pagination_and_validation(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session)
    court = await make_venue(db_session)
    made = [
        await make_booking(db_session, riya, court, PAST - timedelta(hours=n)) for n in range(5)
    ]
    client = client_as(admin)

    first = await _get(client, page_size=2)
    second = await _get(client, page_size=2, page=2)
    third = await _get(client, page_size=2, page=3)
    assert first.json()["total"] == 5
    assert _ids(first) + _ids(second) + _ids(third) == [str(b.id) for b in made]
    assert (await _get(client, page_size=2, page=4)).json()["items"] == []
    for bad in (
        {"page_size": 101},
        {"page_size": 0},
        {"page": 0},
        {"status": "BOGUS"},
        {"outcome": "bogus"},
        {"format": "pdf"},
        {"from_date": "2026-12-12", "to_date": "2026-12-11"},
        {"from_date": "tomorrow"},
        {"q": "a" * 101},
        {"q": "a\x00b"},
        {"user_id": "nope"},
    ):
        response = await _get(client, **bad)
        assert response.status_code == 422, bad
        assert response.json()["error_code"] == "VALIDATION_ERROR"


async def test_user_summary_only_with_user_id_and_follows_the_filters(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session)
    aman = await make_student(db_session)
    court = await make_venue(db_session)
    await make_booking(db_session, riya, court, PAST - timedelta(hours=1))
    await make_booking(db_session, riya, court, PAST)
    await make_booking(db_session, riya, court, NOW + timedelta(hours=2))
    await make_booking(db_session, riya, court, PAST, status=BookingStatus.NO_SHOW)
    await make_booking(db_session, riya, court, PAST, status=BookingStatus.CANCELLED_BY_USER)
    await make_booking(db_session, riya, court, PAST, status=BookingStatus.CANCELLED_BY_ADMIN)
    await make_booking(db_session, aman, court, PAST)
    client = client_as(admin)

    summary = (await _get(client, user_id=riya.id)).json()["user_summary"]
    assert summary == {"bookings": 6, "played": 2, "cancellations": 2, "no_shows": 1}
    filtered = (await _get(client, user_id=riya.id, status="CANCELLED")).json()
    assert filtered["user_summary"] == {
        "bookings": 2,
        "played": 0,
        "cancellations": 2,
        "no_shows": 0,
    }
    assert filtered["total"] == 2


# --- Exports ---------------------------------------------------------------------------------


def _csv_rows(response: httpx.Response) -> list[list[str]]:
    assert response.status_code == 200, response.text
    return list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))


async def _seed_export(db_session: AsyncSession) -> tuple[Booking, Booking, Booking]:
    ravi = await make_staff(db_session, role=Role.RECEPTION_ADMIN, full_name="Ravi Kumar")
    bba = await make_program(db_session, name="BBA")
    riya = await make_student(
        db_session,
        full_name='=HYPERLINK("x")',
        email="riya.s@ahduni.edu.in",
        program=bba,
        admission_year=2023,
    )
    aman = await make_student(db_session, full_name="Ámán Joshi", email="aman.j@ahduni.edu.in")
    court = await make_venue(
        db_session, await make_sport(db_session, name="Badminton"), name="Court 1"
    )
    played = await make_booking(db_session, riya, court, PAST)
    no_show = await make_booking(
        db_session,
        aman,
        court,
        PAST,
        status=BookingStatus.NO_SHOW,
        no_show_at=PAST + timedelta(minutes=12),
        no_show_by=ravi.id,
    )
    cancelled = await make_booking(
        db_session,
        aman,
        court,
        PAST - timedelta(hours=2),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="+Court flooded",
    )
    return played, no_show, cancelled


async def test_csv_export(db_session: AsyncSession, client_as: ClientAs, admin: User) -> None:
    played, no_show, cancelled = await _seed_export(db_session)
    client = client_as(admin)

    response = await _get(client, format="csv")

    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert response.headers["content-disposition"] == (
        'attachment; filename="au-sports-history_2026-11-12_2026-12-11.csv"'
    )
    assert response.headers["cache-control"] == "no-store"
    assert response.content.startswith(b"\xef\xbb\xbf")
    rows = _csv_rows(response)
    assert rows[0] == HEADER
    total = (await _get(client)).json()["total"]
    assert len(rows) - 1 == total == 3
    by_id = {row[0]: row for row in rows[1:]}
    assert by_id[str(played.id)] == [
        str(played.id),
        "2026-12-11",
        "2026-12-11 14:00",
        "2026-12-11 15:00",
        "Badminton",
        "Court 1",
        '\'=HYPERLINK("x")',
        "riya.s@ahduni.edu.in",
        "BBA",
        "2023",
        "CONFIRMED",
        "Played",
        "1",
        "",
        "",
        "",
        by_id[str(played.id)][16],
    ]
    assert by_id[str(played.id)][16].count("-") == 2 and len(by_id[str(played.id)][16]) == 16
    assert by_id[str(no_show.id)][6] == "Ámán Joshi"
    assert by_id[str(no_show.id)][11] == "No-show"
    assert by_id[str(no_show.id)][14:16] == ["2026-12-11 14:12", "Ravi Kumar"]
    assert by_id[str(cancelled.id)][11] == "Cancelled by office"
    assert by_id[str(cancelled.id)][13] == "'+Court flooded"


async def test_csv_respects_filters_and_has_header_only_when_empty(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    played, _, _ = await _seed_export(db_session)
    client = client_as(admin)

    rows = _csv_rows(await _get(client, format="csv", status="CONFIRMED", from_date="2026-12-01"))
    assert [row[0] for row in rows[1:]] == [str(played.id)]
    empty = await _get(client, format="csv", q="nobody", to_date="2026-12-11")
    assert _csv_rows(empty) == [HEADER]
    assert (
        'filename="au-sports-history_start_2026-12-11.csv"' in empty.headers["content-disposition"]
    )


async def test_xlsx_export(db_session: AsyncSession, client_as: ClientAs, admin: User) -> None:
    played, no_show, cancelled = await _seed_export(db_session)

    response = await _get(client_as(admin), format="xlsx")

    assert response.status_code == 200
    assert response.headers["content-type"] == (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    )
    assert response.headers["content-disposition"] == (
        'attachment; filename="au-sports-history_2026-11-12_2026-12-11.xlsx"'
    )
    sheet = load_workbook(io.BytesIO(response.content)).active
    assert sheet is not None
    rows = list(sheet.iter_rows(values_only=True))
    assert list(rows[0]) == HEADER
    assert sheet.freeze_panes == "A2"
    assert sheet.auto_filter.ref == "A1:Q4"
    assert len(rows) == 4
    by_id = {row[0]: row for row in rows[1:]}
    row = by_id[str(played.id)]
    assert row[1] == _naive(2026, 12, 11)
    assert row[2] == _naive(2026, 12, 11, 14, 0)
    assert row[3] == _naive(2026, 12, 11, 15, 0)
    assert row[6] == '\'=HYPERLINK("x")'
    assert row[9] == 2023
    assert row[11] == "Played"
    assert by_id[str(no_show.id)][14] == _naive(2026, 12, 11, 14, 12)
    assert by_id[str(no_show.id)][15] == "Ravi Kumar"
    assert by_id[str(cancelled.id)][13] == "'+Court flooded"


@pytest.mark.parametrize("start", ["=1+1", "+1", "-1", "@SUM(A1)", "\tx", "\rx"])
def test_formula_starts_are_prefixed(start: str) -> None:
    assert booking_history.escape_cell(start) == "'" + start


@pytest.mark.parametrize("safe", ["Riya", "a=b", "'=x", ""])
def test_other_text_is_left_alone(safe: str) -> None:
    assert booking_history.escape_cell(safe) == safe


async def test_export_over_the_row_limit_is_refused(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    riya = await make_student(db_session)
    court = await make_venue(db_session)
    for n in range(3):
        await make_booking(db_session, riya, court, PAST - timedelta(hours=n))
    monkeypatch.setattr(booking_history, "MAX_EXPORT_ROWS", 2)
    client = client_as(admin)

    for fmt in ("csv", "xlsx"):
        response = await _get(client, format=fmt)
        assert response.status_code == 422
        assert response.json()["error_code"] == "VALIDATION_ERROR"
    assert (await _get(client)).status_code == 200  # the JSON list is paginated, not capped


async def test_large_csv_streams_in_batches_without_holding_every_row(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session, full_name="Riya Shah")
    court = await make_venue(db_session)
    rows = 10_000
    db_session.add_all(
        Booking(
            user_id=riya.id,
            venue_id=court.id,
            sport_id=court.sport_id,
            booking_date=PAST.date(),
            start_time=PAST + timedelta(seconds=n),
            end_time=PAST + timedelta(hours=1, seconds=n),
            spot_no=1,
            status=BookingStatus.CANCELLED_BY_USER,
        )
        for n in range(rows)
    )
    await db_session.flush()
    client = client_as(admin)

    response = await client.get(PATH, params={"format": "csv"})

    assert response.status_code == 200
    assert response.content.count(b"\n") == rows + 1


async def test_large_csv_memory_does_not_grow_with_the_row_count(
    db_session: AsyncSession, admin: User
) -> None:
    """Peak allocation for 10,000 rows is about that of 2,000: rows are not all held at once."""
    riya = await make_student(db_session)
    court = await make_venue(db_session)

    def rows(day_offset: int, count: int) -> list[Booking]:
        return [
            Booking(
                user_id=riya.id,
                venue_id=court.id,
                sport_id=court.sport_id,
                booking_date=(PAST - timedelta(days=day_offset)).astimezone(IST).date(),
                start_time=PAST - timedelta(days=day_offset) + timedelta(seconds=n),
                end_time=PAST - timedelta(days=day_offset) + timedelta(hours=1, seconds=n),
                spot_no=1,
                status=BookingStatus.CANCELLED_BY_USER,
                cancellation_reason="x" * 200,
            )
            for n in range(count)
        ]

    db_session.add_all(rows(0, 2_000) + rows(1, 8_000))
    await db_session.flush()

    def filters(from_date: date | None) -> HistoryFilters:
        return booking_history.build_filters(
            now=NOW,
            user_id=None,
            sport_id=None,
            venue_id=None,
            status=None,
            outcome=None,
            from_date=from_date,
            to_date=None,
            q=None,
        )

    async def measure(f: HistoryFilters) -> tuple[int, int, int, int]:
        tracemalloc.start()
        size = chunks = biggest = 0
        async for chunk in booking_history.csv_chunks(db_session, f):
            size += len(chunk)
            chunks += 1
            biggest = max(biggest, len(chunk))
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        return size, peak, chunks, biggest

    async for _ in booking_history.csv_chunks(db_session, filters(None)):  # warm caches
        break
    small = await measure(filters(PAST.astimezone(IST).date()))
    large = await measure(filters(None))

    assert large[0] > 4 * small[0] > 1_000_000  # five times the file ...
    assert large[1] < 2 * small[1]  # ... at about the same peak memory
    assert large[2] >= 20  # sent as ~500-row batches, not one body
    assert large[3] < large[0] / 10


# --- Access ----------------------------------------------------------------------------------


@pytest.mark.parametrize("fmt", ["json", "csv", "xlsx"])
@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_every_staff_role_can_list_and_download(
    db_session: AsyncSession, client_as: ClientAs, role: Role, fmt: str
) -> None:
    staff = await make_staff(db_session, role=role)
    response = await _get(client_as(staff), format=fmt)
    assert response.status_code == 200


@pytest.mark.parametrize("fmt", ["json", "csv", "xlsx"])
async def test_students_get_403_forbidden(
    db_session: AsyncSession, client_as: ClientAs, fmt: str
) -> None:
    student = await make_student(db_session)
    response = await _get(client_as(student), format=fmt)
    assert response.status_code == 403
    assert response.json()["error_code"] == "FORBIDDEN"


async def test_anonymous_gets_401(client: httpx.AsyncClient) -> None:
    assert (await _get(client)).status_code == 401


async def test_export_is_logged_without_personal_data(
    db_session: AsyncSession,
    client_as: ClientAs,
    admin: User,
    caplog: pytest.LogCaptureFixture,
) -> None:
    await _seed_export(db_session)
    caplog.set_level(logging.INFO)

    await _get(client_as(admin), format="csv", q="riya")

    records = [r for r in caplog.records if r.getMessage() == "history.exported"]
    assert len(records) == 1
    record = records[0]
    assert record.actor_id == str(admin.id)  # type: ignore[attr-defined]
    assert record.row_count == 1  # type: ignore[attr-defined]
    assert record.filters["has_q"] is True  # type: ignore[attr-defined]
    everything = " ".join(str(v) for v in vars(record).values())
    for private in ("riya", "Riya", "ahduni", "Ravi"):
        assert private not in everything
    assert uuid.UUID(record.actor_id)  # type: ignore[attr-defined]


# --- Attacks (audit of #233): kept as regression tests ------------------------------------------


async def test_repeated_status_values_mean_any_of_them(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session)
    court = await make_venue(db_session, capacity=4)
    played = await make_booking(db_session, riya, court, PAST - timedelta(hours=3))
    no_show = await make_booking(db_session, riya, court, PAST, status=BookingStatus.NO_SHOW)
    by_user = await make_booking(
        db_session, riya, court, PAST - timedelta(hours=1), status=BookingStatus.CANCELLED_BY_USER
    )
    by_admin = await make_booking(
        db_session, riya, court, PAST - timedelta(hours=2), status=BookingStatus.CANCELLED_BY_ADMIN
    )
    client = client_as(admin)

    both = await client.get(PATH, params=[("status", "NO_SHOW"), ("status", "CANCELLED_BY_USER")])
    assert set(_ids(both)) == {str(no_show.id), str(by_user.id)}
    # What the History page sends for "Cancelled": the two statuses, or CANCELLED.
    pair = await client.get(
        PATH, params=[("status", "CANCELLED_BY_USER"), ("status", "CANCELLED_BY_ADMIN")]
    )
    assert set(_ids(pair)) == {str(by_user.id), str(by_admin.id)}
    alias = await client.get(PATH, params=[("status", "CANCELLED"), ("status", "CANCELLED")])
    assert set(_ids(alias)) == {str(by_user.id), str(by_admin.id)}
    assert str(played.id) not in _ids(both) + _ids(pair)
    bad = await client.get(PATH, params=[("status", "NO_SHOW"), ("status", "nope")])
    assert bad.status_code == 422
    csv_rows = _csv_rows(
        await client.get(
            PATH, params=[("status", "NO_SHOW"), ("status", "CANCELLED_BY_USER"), ("format", "csv")]
        )
    )
    assert {row[0] for row in csv_rows[1:]} == {str(no_show.id), str(by_user.id)}


@pytest.mark.parametrize(
    "params",
    [
        {"from_date": "2026-02-30"},
        {"from_date": "2026-1-1"},
        {"from_date": "0000-01-01"},
        {"to_date": "10000-01-01"},
        {"from_date": "2026-12-11T00:00:00"},
        {"from_date": "today"},
        {"from_date": "2026-12-12", "to_date": "2026-12-11"},
        {"page": "0"},
        {"page": "-1"},
        {"page": "100001"},
        {"page": "1.5"},
        {"page_size": "0"},
        {"page_size": "101"},
        {"page_size": "x"},
        {"sport_id": str(2**31)},
        {"venue_id": "-99999999999"},
        {"sport_id": "1e3"},
        {"user_id": "not-a-uuid"},
        {"status": "cancelled"},
        {"outcome": "PLAYED"},
        {"outcome": "booked"},
        {"format": "pdf"},
        {"format": "CSV"},
        {"q": "x" * 101},
        {"q": "riya\x00"},
    ],
)
async def test_bad_filters_are_422_never_500(
    db_session: AsyncSession, client_as: ClientAs, admin: User, params: dict[str, str]
) -> None:
    for fmt in ("json", "csv", "xlsx"):
        response = await client_as(admin).get(PATH, params={"format": fmt, **params})
        assert response.status_code == 422, (params, fmt, response.text)
        assert response.json()["error_code"] == "VALIDATION_ERROR"


async def test_huge_and_open_ranges_answer_without_error(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session)
    court = await make_venue(db_session)
    old = await make_booking(db_session, riya, court, PAST - timedelta(days=4000))
    future = await make_booking(db_session, riya, court, PAST + timedelta(days=20))
    client = client_as(admin)

    everything = await _get(client, from_date="0001-01-01", to_date="9999-12-31")
    assert set(_ids(everything)) == {str(old.id), str(future.id)}
    assert set(_ids(await _get(client, from_date="2026-12-01"))) == {str(future.id)}
    assert set(_ids(await _get(client, to_date="2026-12-01"))) == {str(old.id)}
    last_page = await _get(client, from_date="0001-01-01", page=100_000, page_size=100)
    assert last_page.json()["items"] == [] and last_page.json()["total"] == 2
    export = await _get(client, from_date="0001-01-01", to_date="9999-12-31", format="csv")
    assert export.status_code == 200
    assert (
        'filename="au-sports-history_0001-01-01_9999-12-31.csv"'
        in (export.headers["content-disposition"])
    )


async def test_search_matches_wildcards_and_backslashes_literally(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    odd = await make_student(db_session, full_name="100%_back\\slash", email="odd.1@ahduni.edu.in")
    plain = await make_student(db_session, full_name="Plain Name", email="plain.1@ahduni.edu.in")
    court = await make_venue(db_session, capacity=2)
    odd_booking = await make_booking(db_session, odd, court, PAST)
    await make_booking(db_session, plain, court, PAST)
    client = client_as(admin)

    for term in ("%", "_", "\\", "0%_b", "K\\S"):
        assert _ids(await _get(client, q=term)) == [str(odd_booking.id)], term
    assert len(_ids(await _get(client, q="   "))) == 2  # blank search = no search
    assert _ids(await _get(client, q="  PLAIN.1@ ")) != []


async def test_every_text_column_is_guarded_in_csv_and_excel(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    marker = await make_staff(db_session, role=Role.RECEPTION_ADMIN, full_name="@Marker")
    program = await make_program(db_session, name="-Programme")
    student = await make_student(
        db_session, full_name="=1+1", email="+evil@ahduni.edu.in", program=program
    )
    court = await make_venue(
        db_session, await make_sport(db_session, name="\tSport"), name="\rCourt"
    )
    no_show = await make_booking(
        db_session,
        student,
        court,
        PAST,
        status=BookingStatus.NO_SHOW,
        no_show_at=PAST + timedelta(minutes=12),
        no_show_by=marker.id,
    )
    cancelled = await make_booking(
        db_session,
        student,
        court,
        PAST - timedelta(hours=2),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason='=HYPERLINK("http://evil.example","x")',
    )
    client = client_as(admin)
    expected = {
        4: "'\tSport",
        5: "'\rCourt",
        6: "'=1+1",
        7: "'+evil@ahduni.edu.in",
        8: "'-Programme",
    }

    rows = {row[0]: row for row in _csv_rows(await _get(client, format="csv"))[1:]}
    sheet = load_workbook(io.BytesIO((await _get(client, format="xlsx")).content)).active
    assert sheet is not None
    cells = {row[0].value: row for row in sheet.iter_rows(min_row=2)}
    for booking_id in (str(no_show.id), str(cancelled.id)):
        for column, value in expected.items():
            assert rows[booking_id][column] == value, (column, rows[booking_id])
            # XML may turn a CR into LF; what matters is the leading apostrophe.
            assert str(cells[booking_id][column].value).startswith("'"), column
            assert cells[booking_id][column].data_type == "s"
    assert rows[str(no_show.id)][15] == "'@Marker"
    assert cells[str(no_show.id)][15].value == "'@Marker"
    assert rows[str(cancelled.id)][13].startswith("'=HYPERLINK")
    assert cells[str(cancelled.id)][13].value.startswith("'=HYPERLINK")
    assert all(cell.data_type != "f" for row in cells.values() for cell in row)


async def test_control_characters_never_break_the_excel_file(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    """XML can't hold most control characters; openpyxl raises on them (a 500 before the fix)."""
    student = await make_student(db_session, full_name="Riya\x01 Shah")
    court = await make_venue(db_session, await make_sport(db_session, name="Bad\x1fminton"))
    booking = await make_booking(
        db_session,
        student,
        court,
        PAST,
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="\x0b=1+1 then \x07bell",
    )
    client = client_as(admin)

    response = await _get(client, format="xlsx")

    assert response.status_code == 200, response.text
    sheet = load_workbook(io.BytesIO(response.content)).active
    assert sheet is not None
    [row] = list(sheet.iter_rows(min_row=2))
    assert row[0].value == str(booking.id)
    assert row[4].value == "Badminton"
    assert row[6].value == "Riya Shah"
    # The stripped text still can't start a formula.
    assert row[13].value == "'=1+1 then bell"
    assert row[13].data_type == "s"
    csv_row = _csv_rows(await _get(client, format="csv"))[1]
    assert csv_row[13].startswith(("'", "\x0b"))


async def test_rows_never_carry_id_photo_paths_or_extra_personal_data(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    student = await make_student(db_session)  # has stored ID photo paths
    assert student.id_card_front_path and student.id_card_back_path
    court = await make_venue(db_session)
    await make_booking(db_session, student, court, PAST)
    client = client_as(admin)

    body = await _get(client)
    csv_body = await _get(client, format="csv")
    xlsx_body = await _get(client, format="xlsx")
    for text in (body.text, csv_body.content.decode("utf-8-sig")):
        assert student.id_card_front_path not in text
        assert student.id_card_back_path not in text
        assert "id_card" not in text
    assert student.id_card_front_path.encode() not in xlsx_body.content
    [item] = body.json()["items"]
    assert "graduation_year" not in item and "verification_status" not in item
    assert "role" not in item and "phone" not in item


async def test_date_filters_use_the_ist_day_at_midnight(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    riya = await make_student(db_session)
    court = await make_venue(db_session)
    late = await make_booking(db_session, riya, court, datetime(2026, 12, 11, 23, 0, tzinfo=IST))
    early = await make_booking(db_session, riya, court, datetime(2026, 12, 12, 0, 0, tzinfo=IST))
    client = client_as(admin)

    assert _ids(await _get(client, from_date="2026-12-11", to_date="2026-12-11")) == [str(late.id)]
    assert _ids(await _get(client, from_date="2026-12-12", to_date="2026-12-12")) == [str(early.id)]
    rows = _csv_rows(await _get(client, from_date="2026-12-11", to_date="2026-12-12", format="csv"))
    by_id = {row[0]: row for row in rows[1:]}
    assert by_id[str(late.id)][1:4] == ["2026-12-11", "2026-12-11 23:00", "2026-12-12 00:00"]
    assert by_id[str(early.id)][1:3] == ["2026-12-12", "2026-12-12 00:00"]
