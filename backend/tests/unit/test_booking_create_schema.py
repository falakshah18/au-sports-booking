"""``BookingCreate``, ``BookingCancel`` and ``BookingOut`` (``app/schemas/booking.py``, #51/#52)."""

import uuid
from datetime import UTC, date, datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from app.core.time import IST
from app.models.enums import BookingStatus
from app.schemas.booking import (
    CANCEL_REASON_MAX_LENGTH,
    INT4_MAX,
    INT4_MIN,
    BookingCancel,
    BookingCreate,
    BookingOut,
)

START = "2026-12-14T09:00:00+05:30"
END = "2026-12-14T10:00:00+05:30"


def test_valid_body_keeps_the_offset_given() -> None:
    body = BookingCreate.model_validate(
        {
            "venue_id": 3,
            "start_time": "2026-12-14T03:30:00Z",
            "end_time": END,
            "companions": 2,
        }
    )
    assert body.venue_id == 3
    assert body.companions == 2
    assert body.start_time == datetime(2026, 12, 14, 3, 30, tzinfo=UTC)
    assert body.start_time.utcoffset() == timedelta(0)
    assert body.end_time.utcoffset() == timedelta(hours=5, minutes=30)


@pytest.mark.parametrize("extra", ["spot_no", "user_id", "booking_date", "status", "sport_id"])
def test_server_derived_fields_are_forbidden(extra: str) -> None:
    with pytest.raises(ValidationError) as info:
        BookingCreate.model_validate(
            {
                "venue_id": 3,
                "start_time": START,
                "end_time": END,
                "companions": 0,
                extra: 1,
            }
        )
    assert info.value.errors()[0]["type"] == "extra_forbidden"


@pytest.mark.parametrize("field", ["start_time", "end_time"])
def test_naive_timestamps_are_refused(field: str) -> None:
    body = {
        "venue_id": 3,
        "start_time": START,
        "end_time": END,
        "companions": 0,
        field: "2026-12-14T09:00:00",
    }
    with pytest.raises(ValidationError) as info:
        BookingCreate.model_validate(body)
    assert info.value.errors()[0]["type"] == "timezone_aware"


@pytest.mark.parametrize("missing", ["venue_id", "start_time", "end_time", "companions"])
def test_every_field_is_required(missing: str) -> None:
    body = {"venue_id": 3, "start_time": START, "end_time": END, "companions": 0}
    del body[missing]
    with pytest.raises(ValidationError):
        BookingCreate.model_validate(body)


@pytest.mark.parametrize(
    ("companions", "ok"),
    [
        (0, True),
        (1, True),
        (50, True),  # one cap for every sport: MAX_COMPANIONS (F-09, 25 Dec 2026)
        (51, False),
        (INT4_MAX - 1, False),
        (-1, False),
        (INT4_MAX, False),
        (True, False),
        ("2", False),
    ],
)
def test_companions_accepts_any_non_negative_strict_int(companions: object, ok: bool) -> None:
    body = {"venue_id": 3, "start_time": START, "end_time": END, "companions": companions}
    if ok:
        assert BookingCreate.model_validate(body).companions == companions
    else:
        with pytest.raises(ValidationError):
            BookingCreate.model_validate(body)


@pytest.mark.parametrize(
    ("venue_id", "ok"),
    [
        (1, True),
        (0, True),  # in range: the service answers 404 for an id that names no court
        (INT4_MIN, True),
        (INT4_MAX, True),
        (INT4_MIN - 1, False),
        (INT4_MAX + 1, False),
    ],
)
def test_venue_id_fits_the_integer_column(venue_id: int, ok: bool) -> None:
    body = {"venue_id": venue_id, "start_time": START, "end_time": END, "companions": 0}
    if ok:
        assert BookingCreate.model_validate(body).venue_id == venue_id
    else:
        with pytest.raises(ValidationError):
            BookingCreate.model_validate(body)


def test_booking_out_has_exactly_the_documented_fields() -> None:
    assert set(BookingOut.model_fields) == {
        "id",
        "user_id",
        "venue_id",
        "venue_name",
        "sport_id",
        "sport_name",
        "booking_date",
        "start_time",
        "end_time",
        "status",
        "spot_no",
        "player_count",
        "cancellation_reason",
        "cancelled_at",
        "created_at",
        "capacity",
        "booked_count",
        "cancel_until",
        "undo_until",
        "can_cancel",
    }


def test_booking_out_serialises_ist_times_with_their_offset() -> None:
    out = BookingOut(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        venue_id=3,
        venue_name="Court 1",
        sport_id=1,
        sport_name="Badminton",
        booking_date=date(2026, 12, 14),
        start_time=datetime(2026, 12, 14, 9, tzinfo=IST),
        end_time=datetime(2026, 12, 14, 10, tzinfo=IST),
        status=BookingStatus.CONFIRMED,
        spot_no=1,
        player_count=1,
        cancellation_reason=None,
        cancelled_at=None,
        created_at=datetime(2026, 12, 14, 7, tzinfo=timezone(timedelta(hours=5, minutes=30))),
        capacity=4,
        booked_count=1,
        cancel_until=None,
        undo_until=None,
        can_cancel=False,
    )
    data = out.model_dump(mode="json")
    assert data["start_time"] == "2026-12-14T09:00:00+05:30"
    assert data["created_at"] == "2026-12-14T07:00:00+05:30"
    assert data["status"] == "CONFIRMED"
    assert data["booking_date"] == "2026-12-14"
    assert data["cancelled_at"] is None

    # A cancellation time is an IstDateTime: IST, whole seconds, whatever zone it was stored in.
    cancelled = out.model_copy(
        update={
            "status": BookingStatus.CANCELLED_BY_ADMIN,
            "cancelled_at": datetime(2026, 12, 13, 19, 0, 5, 123456, tzinfo=UTC),
        }
    )
    assert cancelled.model_dump(mode="json")["cancelled_at"] == "2026-12-14T00:30:05+05:30"


@pytest.mark.parametrize(
    ("given", "kept"),
    [
        (None, None),
        ("", None),
        ("   ", None),
        ("\u200b\u2060", None),
        ("  Exam  ", "Exam"),
        ("a\x00b", "ab"),
        ("one\r\ntwo", "one two"),
        ("\u2066x\u2069", "x"),
        ("\u0aa8\u0acd\u200d\u0aaf", "\u0aa8\u0acd\u200d\u0aaf"),
    ],
)
def test_cancel_reason_is_cleaned(given: str | None, kept: str | None) -> None:
    assert BookingCancel.model_validate({"reason": given}).reason == kept


def test_cancel_reason_limit_counts_the_cleaned_text() -> None:
    limit = CANCEL_REASON_MAX_LENGTH
    assert BookingCancel(reason=" " + "x" * limit + "\t").reason == "x" * limit
    with pytest.raises(ValidationError):
        BookingCancel(reason="x" * (limit + 1))


@pytest.mark.parametrize("bad", [{"reason": "\ud800"}, {"reason": 1}, {"reason": "ok", "x": 1}])
def test_cancel_body_refuses_surrogates_non_strings_and_extra_keys(bad: dict[str, object]) -> None:
    with pytest.raises(ValidationError):
        BookingCancel.model_validate(bad)
