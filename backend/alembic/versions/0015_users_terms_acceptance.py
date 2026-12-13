"""users.terms_accepted_at and users.terms_version: terms accepted at every renewal

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-13 19:00:00.000000

Decision #46 (#150): students accept the terms and conditions at first registration and again at
each 6-month renewal. POST /me/onboarding stamps both columns together; approval is refused
without a current version. Existing rows get NULL: they never accepted a versioned text, so an
approved student keeps access until it ends and accepts at their next renewal, while a student
still waiting must send their details again. Downgrading drops the columns and their values.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0015"
down_revision: str | Sequence[str] | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONSTRAINT = "ck_users_terms_accepted_together"

# Must equal the CheckConstraint "terms_accepted_together" in app/models/user.py.
CHECK = "(terms_accepted_at IS NULL) = (terms_version IS NULL)"


def upgrade() -> None:
    """Add the two nullable columns (no default: nobody has accepted yet) and their CHECK."""
    op.add_column("users", sa.Column("terms_accepted_at", sa.DateTime(timezone=True)))
    op.add_column("users", sa.Column("terms_version", sa.String(length=20)))
    op.create_check_constraint(op.f(CONSTRAINT), "users", CHECK)


def downgrade() -> None:
    """Drop the CHECK and both columns (the stored acceptances are lost)."""
    op.drop_constraint(op.f(CONSTRAINT), "users", type_="check")
    op.drop_column("users", "terms_version")
    op.drop_column("users", "terms_accepted_at")
