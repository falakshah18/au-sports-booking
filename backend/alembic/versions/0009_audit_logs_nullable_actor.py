"""audit_logs.actor_id nullable

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-12 12:00:00.000000

A NULL actor_id records a system action (CLI, worker), such as STAFF_BOOTSTRAPPED. The foreign key
to users (ON DELETE RESTRICT) is unchanged. ALTER COLUMN does not fire the row-level append-only
trigger, so existing rows are untouched.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0009"
down_revision: str | Sequence[str] | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Allow system actions (no actor) in audit_logs."""
    op.alter_column("audit_logs", "actor_id", existing_type=sa.Uuid(), nullable=True)


def downgrade() -> None:
    """Require an actor again; fails if system-action rows exist (they cannot be deleted)."""
    op.alter_column("audit_logs", "actor_id", existing_type=sa.Uuid(), nullable=False)
