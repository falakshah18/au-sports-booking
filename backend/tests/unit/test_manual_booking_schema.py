"""``ManualBookingCreate`` (``app/schemas/manual_booking.py``, #284): the manual-booking body."""

import uuid
from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from app.schemas.booking import INT4_MAX, INT4_MIN
from app.schemas.manual_booking import ManualBookingCreate

USER = "0b5c7c7e-6c0d-4f8e-9a53-2b1a3f0d9a11"
START = "2026-12-20T09:00:00+05:30"
END = "2026-12-20T10:00:00+05:30"


def body(**over: object) -> dict[str, object]:
    base: dict[str, object] = {
        "user_id": USER,
        "venue_id": 3,
        "start_time": START,
        "end_time": END,
        "companions": 0,
    }
    base.update(over)
    return base


def test_valid_body_keeps_the_offset_given_and_does_not_bypass_the_quota_by_default() -> None:
    parsed = ManualBookingCreate.model_validate(body(start_time="2026-12-20T03:30:00Z"))
    assert parsed.user_id == uuid.UUID(USER)
    assert parsed.venue_id == 3
    assert parsed.start_time == datetime(2026, 12, 20, 3, 30, tzinfo=UTC)
    assert parsed.start_time.utcoffset() == timedelta(0)
    assert parsed.end_time.utcoffset() == timedelta(hours=5, minutes=30)
    assert parsed.bypass_quota is False


@pytest.mark.parametrize("value", [True, False])
def test_bypass_quota_is_a_json_boolean(value: bool) -> None:
    assert ManualBookingCreate.model_validate(body(bypass_quota=value)).bypass_quota is value


@pytest.mark.parametrize("value", [1, 0, "true", "false", "yes", "1", None, [], {}, 1.0])
def test_bypass_quota_is_never_read_from_another_type(value: object) -> None:
    """A skipped quota is a deliberate act: ``1``, ``"true"`` and ``null`` are refused."""
    with pytest.raises(ValidationError):
        ManualBookingCreate.model_validate(body(bypass_quota=value))


@pytest.mark.parametrize(
    "extra", ["spot_no", "booking_date", "status", "sport_id", "created_at", "actor_id", "role"]
)
def test_server_derived_fields_and_unknown_keys_are_forbidden(extra: str) -> None:
    with pytest.raises(ValidationError) as info:
        ManualBookingCreate.model_validate(body(**{extra: 1}))
    assert info.value.errors()[0]["type"] == "extra_forbidden"


@pytest.mark.parametrize("missing", ["user_id", "venue_id", "start_time", "end_time", "companions"])
def test_every_field_but_bypass_quota_is_required(missing: str) -> None:
    data = body()
    del data[missing]
    with pytest.raises(ValidationError):
        ManualBookingCreate.model_validate(data)


@pytest.mark.parametrize(
    ("companions", "ok"),
    [
        (0, True),
        (1, True),
        (50, True),  # the same cap as a self-service booking (F-09, 25 Dec 2026)
        (51, False),
        (INT4_MAX - 1, False),
        (-1, False),
        (INT4_MAX, False),
        (True, False),
        ("2", False),
        (2.0, False),
        (None, False),
    ],
)
def test_companions_is_a_required_non_negative_strict_int(companions: object, ok: bool) -> None:
    if ok:
        assert (
            ManualBookingCreate.model_validate(body(companions=companions)).companions == companions
        )
    else:
        with pytest.raises(ValidationError):
            ManualBookingCreate.model_validate(body(companions=companions))


@pytest.mark.parametrize("field", ["start_time", "end_time"])
def test_naive_timestamps_are_refused(field: str) -> None:
    with pytest.raises(ValidationError) as info:
        ManualBookingCreate.model_validate(body(**{field: "2026-12-20T09:00:00"}))
    assert info.value.errors()[0]["type"] == "timezone_aware"


@pytest.mark.parametrize(
    "user_id",
    ["", "not-a-uuid", "0", 7, None, True, [USER], {"id": USER}, USER + "0", "0b5c7c7e6c0d4f8e"],
)
def test_user_id_must_be_a_uuid(user_id: object) -> None:
    with pytest.raises(ValidationError):
        ManualBookingCreate.model_validate(body(user_id=user_id))


@pytest.mark.parametrize(
    ("venue_id", "ok"),
    [
        (1, True),
        (0, True),  # in range: the service answers 404 for an id that names no court
        (INT4_MIN, True),
        (INT4_MAX, True),
        (INT4_MIN - 1, False),
        (INT4_MAX + 1, False),
        (2**63, False),
        (True, False),
        (False, False),
        (3.0, False),
        (3.5, False),
        ("3", False),
        (None, False),
        ([3], False),
    ],
)
def test_venue_id_is_an_integer_that_fits_the_column(venue_id: object, ok: bool) -> None:
    if ok:
        assert ManualBookingCreate.model_validate(body(venue_id=venue_id)).venue_id == venue_id
    else:
        with pytest.raises(ValidationError):
            ManualBookingCreate.model_validate(body(venue_id=venue_id))


@pytest.mark.parametrize("junk", ["", "tomorrow", "2026-13-40T09:00:00Z", "09:00", None, [], {}])
def test_timestamps_must_be_iso_8601_with_an_offset(junk: object) -> None:
    for field in ("start_time", "end_time"):
        with pytest.raises(ValidationError):
            ManualBookingCreate.model_validate(body(**{field: junk}))
