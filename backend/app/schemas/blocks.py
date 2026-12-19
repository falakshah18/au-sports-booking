"""Block courts schemas: ``/admin/blocks`` (api-design.md "Block Courts"; #64).

The request models only check JSON types. Every content rule (``HH:MM``, granularity, dates,
recurrence span, reason) is checked by ``app.services.blocks`` so a bad value is a
``400 INVALID_BLOCK_RANGE`` with ``details.field``, not a ``422``. ``BlockCreateRequest`` is also
the body of the clash preview (#65).
"""

import uuid
from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr

__all__ = [
    "AffectedBooking",
    "BlockConflict",
    "BlockCreatePreview",
    "BlockCreateRequest",
    "BlockCreated",
    "BlockDeleted",
    "BlockItem",
    "BlockList",
    "BlockRecurrence",
    "BlockScope",
    "BlockSeries",
    "BlockUpdatePreview",
    "BlockUpdateRequest",
    "BlockUpdated",
]

type BlockScope = Literal["single", "series"]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class BlockRecurrence(_StrictModel):
    """Weekly repeat: ``weekdays`` are 0 = Monday ... 6 = Sunday (Python ``date.weekday()``)."""

    weekdays: list[StrictInt]
    from_date: date
    to_date: date


class BlockCreateRequest(_StrictModel):
    """Body of ``POST /admin/blocks`` and the preview: one of ``dates`` / ``recurrence``."""

    venue_ids: list[StrictInt]
    start_time: StrictStr
    end_time: StrictStr
    reason: StrictStr
    dates: list[date] | None = None
    recurrence: BlockRecurrence | None = None


class BlockUpdateRequest(_StrictModel):
    """Body of ``PATCH /admin/blocks/{id}``: times and reason only; courts and dates are fixed.

    Only ``confirm: true`` applies the edit; ``confirm`` defaults to ``false`` (the preview, #65).
    """

    start_time: StrictStr | None = None
    end_time: StrictStr | None = None
    reason: StrictStr | None = None
    confirm: StrictBool = False


class BlockCreated(_StrictModel):
    """``201`` of ``POST /admin/blocks``."""

    blocks_created: int
    recurrence_group_id: uuid.UUID | None
    block_ids: list[uuid.UUID]
    affected_bookings_count: int
    affected_students_count: int
    affected_dates: list[date]


class BlockUpdated(_StrictModel):
    """``200`` of ``PATCH /admin/blocks/{id}?confirm=true``: the same counts as create."""

    blocks_updated: int
    recurrence_group_id: uuid.UUID | None
    block_ids: list[uuid.UUID]
    affected_bookings_count: int
    affected_students_count: int
    affected_dates: list[date]


class BlockConflict(_StrictModel):
    """An existing block a planned row would overlap (same court, same date)."""

    block_id: uuid.UUID
    venue_id: int
    venue_name: str
    block_date: date
    start_time: datetime
    end_time: datetime
    reason: str


class AffectedBooking(_StrictModel):
    """A booking the block would cancel. Names only; never an email or phone number."""

    booking_id: uuid.UUID
    user_id: uuid.UUID
    student_name: str
    student_short_name: str
    # A staff member's own booking (ADR-017, open item 35).
    booked_by_staff: bool
    venue_id: int
    venue_name: str
    sport_name: str
    start_time: datetime
    end_time: datetime


class _BlockPreview(_StrictModel):
    block_conflicts: list[BlockConflict]
    dates: list[date]
    blocks_count: int
    affected_bookings_count: int
    affected_students_count: int
    affected_dates: list[date]
    bookings: list[AffectedBooking]
    bookings_truncated: bool


class BlockCreatePreview(_BlockPreview):
    """``200`` of ``POST /admin/blocks/preview``; counts are exact even when truncated."""

    can_create: bool


class BlockUpdatePreview(_BlockPreview):
    """``200`` of ``PATCH`` with ``confirm`` left ``false``: nothing was written."""

    can_update: bool


class BlockDeleted(_StrictModel):
    """``200`` of ``DELETE /admin/blocks/{id}``."""

    deleted_count: int


class BlockSeries(_StrictModel):
    """A recurring series seen from one of its rows, derived from the group's rows."""

    weekdays: list[int]
    first_date: date
    last_date: date
    remaining: int


class BlockItem(_StrictModel):
    """One row of ``GET /admin/blocks``: one court on one date."""

    id: uuid.UUID
    venue_id: int
    venue_name: str
    sport_id: int
    sport_name: str
    block_date: date
    start_time: datetime
    end_time: datetime
    reason: str
    recurrence_group_id: uuid.UUID | None
    series: BlockSeries | None
    created_by_name: str | None
    created_at: datetime
    students_notified: int


class BlockList(_StrictModel):
    items: list[BlockItem]
