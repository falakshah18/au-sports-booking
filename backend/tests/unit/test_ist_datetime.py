"""``IstDateTime``: the one wire format for slot and booking times (#54 invite deep link)."""

import re
from datetime import UTC, datetime

from pydantic import BaseModel

from app.schemas.booking import BookingOut, SlotGridOut, SlotOut
from app.schemas.dates import IstDateTime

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
