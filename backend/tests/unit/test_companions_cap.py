"""The cap on ``companions`` (F-09, cross-browser QA 25 Dec 2026).

The confirm sheet's "How many people are coming with you?" took any count up to 2,147,483,646 (the
``player_count`` integer column's bound), so Today, History and the usage stats could record a
party of two billion. Neither courts nor sports carry a people capacity (``venues.capacity`` is
bookings per slot, 1 for every court since migration 0025), so the cap is one constant, the same
on the client (``MAX_COMPANIONS`` in ``frontend/src/lib/api/types.ts``): 50 people with the booker,
more than two full football sides with substitutes on the one ground. Proposed owner decision.
"""

import pytest
from pydantic import ValidationError

from app.schemas.booking import MAX_COMPANIONS, BookingCreate
from app.schemas.manual_booking import ManualBookingCreate

BOOKING = {
    "venue_id": 3,
    "start_time": "2026-12-14T09:00:00+05:30",
    "end_time": "2026-12-14T10:00:00+05:30",
}
DESK = {**BOOKING, "user_id": "0b5c7c7e-6c0d-4f8e-9a53-2b1a3f0d9a11"}

COUNTS = [
    (0, True),
    (1, True),
    (49, True),
    (50, True),
    (51, False),
    (100, False),
    (2**31 - 2, False),  # the old bound: no longer a party anyone can record
    (2**31 - 1, False),
    (10**30, False),
    (-1, False),
    (True, False),
    (50.0, False),
    ("50", False),
]


def test_the_cap_is_fifty_people_coming_with_the_booker() -> None:
    assert MAX_COMPANIONS == 50


@pytest.mark.parametrize(("companions", "ok"), COUNTS)
def test_self_service_booking_respects_the_cap(companions: object, ok: bool) -> None:
    body = {**BOOKING, "companions": companions}
    if ok:
        assert BookingCreate.model_validate(body).companions == companions
    else:
        with pytest.raises(ValidationError):
            BookingCreate.model_validate(body)


@pytest.mark.parametrize(("companions", "ok"), COUNTS)
def test_desk_booking_respects_the_same_cap(companions: object, ok: bool) -> None:
    body = {**DESK, "companions": companions}
    if ok:
        assert ManualBookingCreate.model_validate(body).companions == companions
    else:
        with pytest.raises(ValidationError):
            ManualBookingCreate.model_validate(body)


def test_over_the_cap_is_a_less_than_or_equal_error_naming_the_cap() -> None:
    with pytest.raises(ValidationError) as info:
        BookingCreate.model_validate({**BOOKING, "companions": 51})
    error = info.value.errors()[0]
    assert error["type"] == "less_than_equal"
    assert error["loc"] == ("companions",)
    assert error["ctx"] == {"le": 50}
