"""Fixed-window counters shared by every API worker (app/core/rate_limit.py, #30)."""

from datetime import datetime

from sqlalchemy import Text
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class RateLimitCounter(Base):
    """One row per (key, window). UNLOGGED: lost on a crash, which only resets the counts.

    ``key`` holds ``<limit name>:<user id | email sha256 | IP | booking id>``; rows are never
    exported and old windows are deleted as the limiter runs.
    """

    __tablename__ = "rate_limit_counters"
    __table_args__ = ({"prefixes": ["UNLOGGED"]},)

    key: Mapped[str] = mapped_column(Text, primary_key=True)
    window_start: Mapped[datetime] = mapped_column(primary_key=True)
    count: Mapped[int]
