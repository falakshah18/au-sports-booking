"""users.privacy_accepted_at and users.privacy_version: agree again when the notice changes

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-22 12:00:00.000000

Product owner, 22 Dec 2026 (amends ADR-019): every time a Super admin publishes a new privacy
notice (or new terms), students and staff who book agree again before their next booking or photo
upload. POST /me/terms stamps both columns together with the terms acceptance. Existing rows get
NULL: nobody has agreed to a versioned notice yet, so everyone agrees once at their next visit.
Downgrading drops the columns and their values.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0028"
down_revision: str | Sequence[str] | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONSTRAINT = "ck_users_privacy_accepted_together"

# Must equal the CheckConstraint "privacy_accepted_together" in app/models/user.py.
CHECK = "(privacy_accepted_at IS NULL) = (privacy_version IS NULL)"


def upgrade() -> None:
    """Add the two nullable columns (no default: nobody has agreed yet) and their CHECK."""
    op.add_column("users", sa.Column("privacy_accepted_at", sa.DateTime(timezone=True)))
    op.add_column("users", sa.Column("privacy_version", sa.String(length=20)))
    op.create_check_constraint(op.f(CONSTRAINT), "users", CHECK)


def downgrade() -> None:
    """Drop the CHECK and both columns (the stored agreements are lost)."""
    op.drop_constraint(op.f(CONSTRAINT), "users", type_="check")
    op.drop_column("users", "privacy_version")
    op.drop_column("users", "privacy_accepted_at")
