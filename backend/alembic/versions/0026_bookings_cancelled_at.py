"""bookings.cancelled_at: when a booking was cancelled (My bookings sign-off, 20 Dec 2026)

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-20 10:00:00.000000

My bookings signs an office cancellation "Sports office, 18 Dec" (au-native SPEC §4.8), so a
booking needs the time it was cancelled. ``bookings.cancelled_at`` (``TIMESTAMPTZ``, nullable) is
set by every cancel path from now on: the student's own cancel, a staff cancel, a block, a sport
or court closure and the shared ``cancel_student_bookings`` (revocation, staff removal, ID photos
deleted, shortened or expired verification). Existing rows keep ``NULL``: nothing recorded when
they were cancelled, and the app then signs "Sports office" alone.
``ck_bookings_cancelled_at_only_when_cancelled`` keeps it off ``CONFIRMED`` rows. The downgrade
drops both; the bookings themselves are untouched.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0026"
down_revision: str | Sequence[str] | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CHECK = "ck_bookings_cancelled_at_only_when_cancelled"
CHECK_SQL = "cancelled_at IS NULL OR status <> 'CONFIRMED'"


def upgrade() -> None:
    """Add the nullable column (NULL for every existing row) and its CHECK."""
    op.add_column("bookings", sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True))
    op.create_check_constraint(op.f(CHECK), "bookings", CHECK_SQL)


def downgrade() -> None:
    """Drop the CHECK and the column; the bookings stay."""
    op.drop_constraint(op.f(CHECK), "bookings", type_="check")
    op.drop_column("bookings", "cancelled_at")
