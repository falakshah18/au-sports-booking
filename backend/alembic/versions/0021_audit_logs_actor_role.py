"""audit_logs.actor_role: the actor's role when the row was written

Revision ID: 0021
Revises: 0020
Create Date: 2026-12-14 20:00:00.000000

Nullable and without a backfill: audit rows are append-only, and older rows (and system actions)
stay NULL. The Activity log falls back to the actor's current role for them (#146).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0021"
down_revision: str | Sequence[str] | None = "0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("audit_logs", sa.Column("actor_role", sa.String(length=32), nullable=True))


def downgrade() -> None:
    op.drop_column("audit_logs", "actor_role")
