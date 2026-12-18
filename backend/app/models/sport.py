"""Sports and their venues ("courts" in the UI), with per-court capacity (ADR-008)."""

from sqlalchemy import CheckConstraint, ForeignKey, SmallInteger, String, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db.base import Base


class Sport(Base):
    """A sport with optional per-sport overrides of the daily quota and slot length."""

    __tablename__ = "sports"
    __table_args__ = (
        UniqueConstraint("name", name="uq_sports_name"),
        CheckConstraint(
            "daily_quota_override IS NULL OR daily_quota_override >= 1",
            name="daily_quota_override_positive",
        ),
        CheckConstraint(
            "slot_duration_override IS NULL OR slot_duration_override > 0",
            name="slot_duration_override_positive",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(50))
    # NULL = use system_settings.default_daily_quota / slot_duration_mins.
    daily_quota_override: Mapped[int | None]
    slot_duration_override: Mapped[int | None]  # minutes
    is_active: Mapped[bool] = mapped_column(default=True, server_default=text("true"))

    # passive_deletes="all": deleting a sport that still has courts fails on the RESTRICT foreign
    # key instead of the ORM trying to null out venues.sport_id.
    venues: Mapped[list["Venue"]] = relationship(
        back_populates="sport",
        order_by="Venue.name",
        passive_deletes="all",
    )


class Venue(Base):
    """A court or table belonging to one sport: one whole court, booked by one student at a time.

    Every court has ``capacity = 1`` (sports office, 14 Dec 2026; migration 0025). A Super admin
    adds courts by setting a sport's number of courts and retires them by lowering it
    (``is_active = false``, ``app.services.court_plan``); a court is never deleted.
    """

    __tablename__ = "venues"
    __table_args__ = (
        UniqueConstraint("sport_id", "name", name="uq_venues_sport_id_name"),
        CheckConstraint("capacity >= 1", name="capacity_min"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    sport_id: Mapped[int] = mapped_column(ForeignKey("sports.id", ondelete="RESTRICT"))
    name: Mapped[str] = mapped_column(String(100))
    # Bookings per slot: always 1, a whole court (default and server default 1; decision #61,
    # #153, and migration 0025 set every court to 1). The column and the spot numbers stay in the
    # schema (ADR-008), but nothing writes another value and no page or endpoint changes it.
    # is_active = false (retired by lowering the sport's number of courts, or the sport is closed)
    # hides the court and cancels its future CONFIRMED bookings (booking-engine.md §3).
    capacity: Mapped[int] = mapped_column(SmallInteger, default=1, server_default=text("1"))
    is_active: Mapped[bool] = mapped_column(default=True, server_default=text("true"))

    sport: Mapped[Sport] = relationship(back_populates="venues")

    @property
    def is_whole_court(self) -> bool:
        """True when one booking takes the whole court (``capacity == 1``).

        A new, unflushed ``Venue`` built without ``capacity`` has ``None`` until the default of 1 is
        applied at flush, so ``None`` counts as 1.
        """
        capacity = 1 if self.capacity is None else self.capacity
        return capacity == 1
