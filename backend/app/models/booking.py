"""Bookings on courts (database.md ``bookings``; ADR-008).

The schema keeps shared capacity (``spot_no`` in ``1..venues.capacity``), but since migration 0025
every court has ``capacity = 1``: one student books the whole court for their group (decision
#61, #153).
"""

import uuid
from datetime import date, datetime

from sqlalchemy import CheckConstraint, ForeignKey, Index, Integer, SmallInteger, Text, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base, CreatedAt, UUIDPrimaryKey, enum_column
from app.models.enums import BookingStatus
from app.models.sport import Sport, Venue
from app.models.user import User


class Booking(UUIDPrimaryKey, CreatedAt, Base):
    """One row = one booking of a spot (with ``capacity = 1``, the whole court).

    The venue row lock in the booking service is the main guard (booking-engine.md §2); the two
    partial unique indexes are its backstop and ignore non-``CONFIRMED`` rows, so a cancelled
    spot can be booked again. Deliberately no ``EXCLUDE`` constraint (ADR-008) and no
    check of ``spot_no`` against ``venues.capacity``.
    """

    __tablename__ = "bookings"
    __table_args__ = (
        # CHECK names get the "ck_bookings_" prefix from the naming convention.
        CheckConstraint("spot_no >= 1", name="spot_no_min"),
        CheckConstraint(
            "player_count IS NULL OR player_count >= 1",
            name="player_count_min",
        ),
        CheckConstraint(
            "status IN ('CONFIRMED', 'CANCELLED_BY_USER', 'CANCELLED_BY_ADMIN')",
            name="status",
        ),
        CheckConstraint("start_time < end_time", name="time_order"),
        # One slot inside one day's opening hours; the overlap queries look back one day only.
        CheckConstraint("end_time - start_time <= interval '24 hours'", name="at_most_a_day"),
        CheckConstraint(
            "status <> 'CANCELLED_BY_ADMIN' OR cancellation_reason IS NOT NULL",
            name="admin_cancel_has_reason",
        ),
        # Only a booking the office cancelled can cite the block that cancelled it (G39).
        CheckConstraint(
            "cancelled_by_block_id IS NULL OR status = 'CANCELLED_BY_ADMIN'",
            name="block_cancel_is_admin_cancel",
        ),
        # A CONFIRMED booking has no cancellation time (migration 0026).
        CheckConstraint(
            "cancelled_at IS NULL OR status <> 'CONFIRMED'",
            name="cancelled_at_only_when_cancelled",
        ),
        # A student holds at most one spot per slot (409 ALREADY_BOOKED_THIS_SLOT).
        Index(
            "uq_bookings_venue_start_user",
            "venue_id",
            "start_time",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'CONFIRMED'"),
        ),
        # No two bookings share a spot; spot_no is only assigned in 1..capacity, so this caps a
        # slot at the court's capacity (409 SLOT_FULL).
        Index(
            "uq_bookings_venue_start_spot",
            "venue_id",
            "start_time",
            "spot_no",
            unique=True,
            postgresql_where=text("status = 'CONFIRMED'"),
        ),
        # Daily quota checks (only CONFIRMED bookings count).
        Index(
            "idx_bookings_user_date_sport",
            "user_id",
            "booking_date",
            "sport_id",
            postgresql_where=text("status = 'CONFIRMED'"),
        ),
        # Today board and staff roster.
        Index("idx_bookings_venue_date", "venue_id", "booking_date", "status"),
        # Staff Home numbers: two days, not every booking.
        Index("idx_bookings_date", "booking_date"),
        # "N students told" per block, and the SET NULL when a block is deleted.
        Index(
            "idx_bookings_cancelled_by_block",
            "cancelled_by_block_id",
            postgresql_where=text("cancelled_by_block_id IS NOT NULL"),
        ),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="RESTRICT"))
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id", ondelete="RESTRICT"))
    # Copied from the venue by the booking service.
    sport_id: Mapped[int] = mapped_column(ForeignKey("sports.id"))
    # IST date of start_time, always derived server-side.
    booking_date: Mapped[date]
    start_time: Mapped[datetime]
    end_time: Mapped[datetime]
    # Bookkeeping number in 1..capacity, chosen by the server (lowest free), never by the client.
    # After a capacity cut, existing rows may keep a higher number.
    spot_no: Mapped[int] = mapped_column(SmallInteger)
    status: Mapped[BookingStatus] = mapped_column(
        enum_column(BookingStatus, 20),
        default=BookingStatus.CONFIRMED,
        server_default=text("'CONFIRMED'"),
    )
    # Required for CANCELLED_BY_ADMIN and sent as-is in the cancellation email; the optional
    # student reason for CANCELLED_BY_USER. Staff input, treated as plain text.
    cancellation_reason: Mapped[str | None] = mapped_column(Text)
    # The block whose save cancelled this booking (block preemption #58, decision G39), so a
    # block's "N students told by email" survives an edit of its reason. NULL for every other
    # cancellation. Deleting the block sets it back to NULL; the booking stays cancelled.
    cancelled_by_block_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("admin_blocks.id", ondelete="SET NULL")
    )
    # When the booking was cancelled, by the student or the office (migration 0026). Set by
    # every cancel path; NULL while CONFIRMED and for rows cancelled before 0026. Students see
    # it on their own bookings ("Sports office, 18 Dec"), never who cancelled.
    cancelled_at: Mapped[datetime | None]
    # Total party size (1 + companions) recorded at booking time; NULL for pre-0029 rows (#348).
    player_count: Mapped[int | None] = mapped_column(Integer)

    user: Mapped[User] = relationship()
    venue: Mapped[Venue] = relationship()
    sport: Mapped[Sport] = relationship()


# My bookings, newest first. Declared here because it orders by mapped columns.
Index("idx_bookings_user_start", Booking.user_id, Booking.start_time.desc(), Booking.id.desc())
