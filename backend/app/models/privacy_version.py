"""Published versions of the privacy notice, written by Super admins (21 Dec 2026)."""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import now_utc
from app.db.base import Base


class PrivacyVersion(Base):
    """One version of the privacy notice a Super admin published; the highest ``id`` is current.

    Until the first publication the table is empty and the app shows its built-in notice, so a
    fresh database needs no seed row. Rows are never changed or deleted. ``body`` is plain text
    with a light structure the page renders (never as HTML): a line starting ``## `` is a section
    heading, a line starting ``- `` is a bullet, and a blank line separates paragraphs.
    """

    __tablename__ = "privacy_versions"
    # Backstop only (btrim strips spaces, not newlines); the API cleans and validates the body.
    __table_args__ = (CheckConstraint("length(btrim(body)) > 0", name="body_not_empty"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    version: Mapped[str] = mapped_column(String(20), unique=True)
    body: Mapped[str] = mapped_column(Text)
    published_at: Mapped[datetime] = mapped_column(default=now_utc, server_default=func.now())
    # SET NULL keeps the version if the publisher's account is ever removed.
    published_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL", name="fk_privacy_versions_published_by_users"),
        nullable=True,
    )
