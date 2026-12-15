"""Published versions of the rules & regulations students agree to (R3, #89)."""

import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.time import now_utc
from app.db.base import Base


class TermsVersion(Base):
    """One version a Super admin published; the highest ``id`` is the current one.

    Until the first publication the table is empty and the built-in text in
    ``app.services.terms`` is current, so a fresh database needs no seed row. Rows are never
    changed or deleted: a student's ``users.terms_version`` names the version they accepted.
    ``rules`` is a JSON array of plain sentences.
    """

    __tablename__ = "terms_versions"
    __table_args__ = (
        CheckConstraint(
            "jsonb_typeof(rules) = 'array' AND jsonb_array_length(rules) > 0",
            name="rules_not_empty",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    version: Mapped[str] = mapped_column(String(20), unique=True)
    rules: Mapped[list[str]] = mapped_column(JSONB)
    published_at: Mapped[datetime] = mapped_column(default=now_utc, server_default=func.now())
    # SET NULL keeps the version if the publisher's account is ever removed.
    published_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="SET NULL", name="fk_terms_versions_published_by_users"),
        nullable=True,
    )
