"""Which bookings a staff member made for themselves (ADR-017, open item 35, 19 Dec 2026).

Staff lists mark these "Staff" (Today, History and its exports, the cancel and block-clash
lists) and Numbers counts them as "of which staff". A booking is a staff booking when its own
holder wrote a ``BOOKING_STAFF_SELF_CREATED`` audit row for it (``app.services.bookings``, in
the booking's transaction). The audit row is append-only and records the role the booking was
made with, so the mark does not change when the person's role changes later: a student promoted
to staff keeps unmarked student bookings, and a staff member's own bookings stay marked after
they leave the staff list. The desk booking (``app.services.manual_booking``) books only for
students and writes a different action, so it is never marked.

The lookup uses ``idx_audit_logs_actor_action`` (``actor_id``, ``action_type``): a student has
no such rows, so for them it is one empty index probe.

Staff-only: never select this for a student-facing response (students never see who booked).
"""

import uuid
from collections.abc import Collection

from sqlalchemy import ColumnElement, String, cast, exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.audit_log import AuditLog
from app.models.booking import Booking
from app.models.enums import AuditAction, AuditTarget

__all__ = ["booked_by_staff", "staff_booking_ids"]


def booked_by_staff() -> ColumnElement[bool]:
    """``EXISTS`` (correlated to ``bookings``): the booking's holder booked it as staff."""
    return exists().where(
        AuditLog.actor_id == Booking.user_id,
        AuditLog.action_type == AuditAction.BOOKING_STAFF_SELF_CREATED.value,
        AuditLog.target_type == AuditTarget.BOOKING.value,
        # target_id is VARCHAR holding str(uuid); PostgreSQL's uuid::text is the same form.
        AuditLog.target_id == cast(Booking.id, String),
    )


async def staff_booking_ids(
    session: AsyncSession, booking_ids: Collection[uuid.UUID]
) -> set[uuid.UUID]:
    """The ids among ``booking_ids`` that are staff bookings; one query, none for an empty list."""
    if not booking_ids:
        return set()
    stmt = select(Booking.id).where(Booking.id.in_(list(booking_ids)), booked_by_staff())
    return set((await session.execute(stmt)).scalars().all())
