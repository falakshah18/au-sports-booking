"""bookings.player_count: record tentative party size (1 + companions)

Revision ID: 0029
Revises: 0028
Create Date: 2026-12-23 14:00:00.000000

Adds nullable ``bookings.player_count`` (``CHECK (player_count IS NULL OR player_count >= 1)``)
to store the total tentative party size (``1 + companions``) entered at booking time for
usage analytics (#348). Existing rows keep ``NULL`` (unknown pre-feature headcount).
Downgrading drops the constraint and the column.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0029"
down_revision: str | Sequence[str] | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CONSTRAINT = "ck_bookings_player_count_min"
CHECK = "player_count IS NULL OR player_count >= 1"


def upgrade() -> None:
    """Add nullable ``player_count`` column and ``>= 1`` CHECK constraint."""
    op.add_column("bookings", sa.Column("player_count", sa.Integer(), nullable=True))
    op.create_check_constraint(op.f(CONSTRAINT), "bookings", CHECK)


def downgrade() -> None:
    """Drop the CHECK constraint and ``player_count`` column."""
    op.drop_constraint(op.f(CONSTRAINT), "bookings", type_="check")
    op.drop_column("bookings", "player_count")
