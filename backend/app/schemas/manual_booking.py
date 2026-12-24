"""``POST /admin/bookings/manual`` body (api-design.md "Today & Bookings", #284).

The response is ``BookingOut``, the same as ``POST /bookings``.
"""

import uuid
from typing import Annotated

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StrictBool

from app.schemas.booking import INT4_MAX, INT4_MIN, MAX_COMPANIONS


class ManualBookingCreate(BaseModel):
    """Book one spot for ``user_id`` in ``[start_time, end_time)`` on ``venue_id``.

    Unknown fields are rejected (``422 VALIDATION_ERROR``): the client never sends ``spot_no``,
    ``booking_date`` or ``status``. Both timestamps carry a UTC offset (a naive one is rejected,
    not guessed). ``venue_id`` must be a real JSON integer that fits the ``integer`` column, so
    an out-of-range id is a ``422`` rather than a database error; an id in range that names no
    court is ``404 NOT_FOUND``. ``bypass_quota`` skips the student's daily quota and nothing
    else; it is a JSON boolean only (``1``, ``"true"`` and ``null`` are ``422``), because
    skipping a limit is never a thing to guess. ``companions`` is required, like a self-service
    booking, and is any non-negative count whose ``1 + companions`` fits the integer column.
    """

    model_config = ConfigDict(extra="forbid")

    user_id: uuid.UUID
    venue_id: Annotated[int, Field(strict=True, ge=INT4_MIN, le=INT4_MAX)]
    start_time: AwareDatetime
    end_time: AwareDatetime
    bypass_quota: StrictBool = False
    # Tentative companions coming with the student; stored as player_count = 1 + companions.
    # Required so every desk booking records a headcount, like a self-service booking.
    companions: Annotated[int, Field(strict=True, ge=0, le=MAX_COMPANIONS)]
