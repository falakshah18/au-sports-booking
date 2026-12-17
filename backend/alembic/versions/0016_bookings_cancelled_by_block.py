"""bookings.cancelled_by_block_id (G39) and block reasons of at most 120 characters (H22)

Revision ID: 0016
Revises: 0015
Create Date: 2026-12-14 12:00:00.000000

G39 (13 Dec 2026): block preemption (#58) stores the block whose save cancelled each booking, so
a block's "N students told by email" stays right after its reason is edited. ON DELETE SET NULL:
deleting a block never restores the bookings it cancelled, they just stop citing it. Bookings
cancelled before this migration keep NULL (nothing recorded their block). The CHECK lets only
CANCELLED_BY_ADMIN rows cite a block; the partial index serves the per-block count and the
SET NULL when a block is deleted.

H22 (14 Dec 2026): a block reason is at most 120 characters (it is shown in tight spaces). A longer
stored reason is first trimmed of outer spaces and cut to 120 characters; no API wrote blocks
before this revision and the dev seed's reasons are short. Downgrading drops the column (the links
are lost) and the cap, but cannot restore cut text.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0016"
down_revision: str | Sequence[str] | None = "0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

FK = "fk_bookings_cancelled_by_block_id_admin_blocks"
INDEX = "idx_bookings_cancelled_by_block"
LINK_CHECK = "ck_bookings_block_cancel_is_admin_cancel"
REASON_CHECK = "ck_admin_blocks_reason_max_length"

# Must equal the CheckConstraints "block_cancel_is_admin_cancel" in app/models/booking.py and
# "reason_max_length" in app/models/admin_block.py (BLOCK_REASON_MAX_LENGTH).
LINK_SQL = "cancelled_by_block_id IS NULL OR status = 'CANCELLED_BY_ADMIN'"
REASON_SQL = "char_length(reason) <= 120"
INDEX_WHERE = sa.text("cancelled_by_block_id IS NOT NULL")


def upgrade() -> None:
    """Add the link with its FK, index and CHECK; shorten long block reasons, then cap them."""
    op.add_column("bookings", sa.Column("cancelled_by_block_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        op.f(FK),
        "bookings",
        "admin_blocks",
        ["cancelled_by_block_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        op.f(INDEX),
        "bookings",
        ["cancelled_by_block_id"],
        unique=False,
        postgresql_where=INDEX_WHERE,
    )
    op.create_check_constraint(op.f(LINK_CHECK), "bookings", LINK_SQL)
    op.execute(
        "UPDATE admin_blocks SET reason = rtrim(left(btrim(reason), 120)) "
        "WHERE char_length(reason) > 120"
    )
    op.create_check_constraint(op.f(REASON_CHECK), "admin_blocks", REASON_SQL)


def downgrade() -> None:
    """Drop the cap and the link (with its CHECK, index and FK); cut reasons stay cut."""
    op.drop_constraint(op.f(REASON_CHECK), "admin_blocks", type_="check")
    op.drop_constraint(op.f(LINK_CHECK), "bookings", type_="check")
    op.drop_index(op.f(INDEX), table_name="bookings", postgresql_where=INDEX_WHERE)
    op.drop_constraint(op.f(FK), "bookings", type_="foreignkey")
    op.drop_column("bookings", "cancelled_by_block_id")
