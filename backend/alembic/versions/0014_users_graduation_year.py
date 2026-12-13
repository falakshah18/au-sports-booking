"""users.graduation_year: asked at onboarding, informational only

Revision ID: 0014
Revises: 0013
Create Date: 2026-12-13 18:00:00.000000

Decision of 13 Dec 2026 (product owner): at first verification students give both the year they
joined AU (admission_year) and the year they expect to graduate. The graduation year is
informational only and never affects verified_until (ADR-012). Existing rows get NULL: they were
never asked, and POST /me/onboarding requires it from now on. The CHECK only compares the two
years when both are set. Downgrading drops the column and its values.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0014"
down_revision: str | Sequence[str] | None = "0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONSTRAINT = "ck_users_graduation_after_admission"

# Must equal the CheckConstraint "graduation_after_admission" in app/models/user.py.
CHECK = "graduation_year IS NULL OR admission_year IS NULL OR graduation_year >= admission_year"


def upgrade() -> None:
    """Add the nullable column (no default: nobody has one yet) and its CHECK."""
    op.add_column("users", sa.Column("graduation_year", sa.SmallInteger(), nullable=True))
    op.create_check_constraint(op.f(CONSTRAINT), "users", CHECK)


def downgrade() -> None:
    """Drop the CHECK and the column (the stored graduation years are lost)."""
    op.drop_constraint(op.f(CONSTRAINT), "users", type_="check")
    op.drop_column("users", "graduation_year")
