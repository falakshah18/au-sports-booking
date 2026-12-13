"""``IstDateTime``: the one wire format for slot and booking times (#54 invite deep link)."""

import re
from datetime import UTC, datetime, timedelta, timezone

import pytest
from pydantic import BaseModel
from pydantic_core import PydanticSerializationError

from app.core.time import IST
from app.main import create_app
from app.schemas.booking import BookingOut, SlotGridOut, SlotOut
from app.schemas.dates import IstDateTime
from tests.conftest import make_test_config

CANONICAL = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+05:30")


class _M(BaseModel):
    at: IstDateTime


def _dump(value: datetime) -> str:
    return str(_M(at=value).model_dump(mode="json")["at"])


def test_utc_is_shown_in_ist_without_z() -> None:
    assert _dump(datetime(2026, 12, 11, 11, 30, tzinfo=UTC)) == "2026-12-11T17:00:00+05:30"


def test_microseconds_are_dropped() -> None:
    out = _dump(datetime(2026, 12, 11, 11, 30, 0, 123456, tzinfo=UTC))
    assert out == "2026-12-11T17:00:00+05:30"
    assert CANONICAL.fullmatch(out)


def test_json_string_form_matches() -> None:
    assert _M(at=datetime(2026, 12, 11, 11, 30, tzinfo=UTC)).model_dump_json() == (
        '{"at":"2026-12-11T17:00:00+05:30"}'
    )


def test_slot_and_booking_time_fields_use_it() -> None:
    for model, fields in (
        (SlotOut, ("start", "end")),
        (SlotGridOut, ("server_time",)),
        (BookingOut, ("start_time", "end_time")),
    ):
        for f in fields:
            assert model.model_fields[f].annotation is not None
            assert any(
                type(m).__name__ == "PlainSerializer" for m in model.model_fields[f].metadata
            )


# --- Audit of #230: edges kept as regression tests -------------------------------------------


def _offset(hours: int, minutes: int = 0) -> timezone:
    return timezone(timedelta(hours=hours, minutes=minutes))


@pytest.mark.parametrize(
    ("value", "wire"),
    [
        # IST midnight: 18:30 UTC is 00:00 the next IST day.
        (datetime(2026, 12, 11, 18, 30, tzinfo=UTC), "2026-12-12T00:00:00+05:30"),
        # Truncated, never rounded up: a fraction before midnight stays on the same day.
        (datetime(2026, 12, 11, 18, 29, 59, 999999, tzinfo=UTC), "2026-12-11T23:59:59+05:30"),
        (datetime(2026, 12, 31, 18, 30, tzinfo=UTC), "2027-01-01T00:00:00+05:30"),
        (datetime(2026, 12, 12, 0, 0, tzinfo=IST), "2026-12-12T00:00:00+05:30"),
        # Any other offset names the same instant.
        (datetime(2026, 12, 12, 4, 30, tzinfo=_offset(14)), "2026-12-11T20:00:00+05:30"),
        (datetime(2026, 12, 11, 2, 30, tzinfo=_offset(-12)), "2026-12-11T20:00:00+05:30"),
        (datetime(2026, 12, 11, 17, 0, tzinfo=_offset(5, 30)), "2026-12-11T17:00:00+05:30"),
    ],
)
def test_ist_midnight_offsets_and_truncation(value: datetime, wire: str) -> None:
    assert _dump(value) == wire
    assert CANONICAL.fullmatch(wire)


def test_python_mode_keeps_the_datetime() -> None:
    value = datetime(2026, 12, 11, 11, 30, 0, 5, tzinfo=UTC)
    assert _M(at=value).model_dump()["at"] == value


def test_a_naive_datetime_is_never_guessed() -> None:
    with pytest.raises(PydanticSerializationError):
        _M(at=datetime(2026, 12, 11, 17, 0)).model_dump(mode="json")  # noqa: DTZ001


def test_openapi_still_calls_the_response_times_date_times() -> None:
    schemas = create_app(make_test_config()).openapi()["components"]["schemas"]
    wanted = ("SlotOut", "SlotGridOut", "BookingOut")
    out = {name: s for name, s in schemas.items() if name.startswith(wanted)}
    for name, field in (
        ("SlotOut", "start"),
        ("SlotOut", "end"),
        ("SlotGridOut", "server_time"),
        ("BookingOut", "start_time"),
        ("BookingOut", "end_time"),
    ):
        schema = next(s for n, s in out.items() if n.split("-")[0] == name)["properties"][field]
        assert schema.get("type") == "string", (name, field, schema)
        assert schema.get("format") == "date-time", (name, field, schema)
