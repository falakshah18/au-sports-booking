"""users.allow_reupload: whether a rejected or stopped student may send new photos

Revision ID: 0017
Revises: 0015
Create Date: 2026-12-14 12:00:00.000000

Decision H16 of 14 Dec 2026 (product owner): re-uploading after a rejection or stopped access is
allowed only when the reason is fixable. Staff choose it when they reject (default true) or stop
access (default false); false means the student is told to visit the sports office and
POST /me/onboarding refuses new photos. Existing rows get true, so a student rejected before the
decision can still re-upload as before. Downgrading drops the column and the stored choices.

0016 is taken by another open PR; whoever merges second re-chains down_revision.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0017"
down_revision: str | Sequence[str] | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Add the column, true for every existing row."""
    op.add_column(
        "users",
        sa.Column("allow_reupload", sa.Boolean(), server_default=sa.text("true"), nullable=False),
    )


def downgrade() -> None:
    """Drop the column (the stored choices are lost)."""
    op.drop_column("users", "allow_reupload")
