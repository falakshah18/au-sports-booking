"""audit_logs.actor_role: the actor's role when the row was written

Revision ID: 0022
Revises: 0021
Create Date: 2026-12-14 20:00:00.000000

Decision G32. Nullable and without a backfill: audit rows are append-only, and older rows (and
system actions) stay NULL. The Activity log falls back to the actor's current role for them.
ck_audit_logs_actor_role_needs_actor keeps a role off system rows (actor_id NULL); every existing
row has actor_role NULL, so it holds for them, and #151's scrub (details only) never changes it.
Adding or dropping a column fires no row trigger, so the append-only trigger is not in the way.
Downgrade drops the column and its CHECK; the rows stay.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0022"
down_revision: str | Sequence[str] | None = "0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("audit_logs", sa.Column("actor_role", sa.String(length=32), nullable=True))
    op.create_check_constraint(
        op.f("ck_audit_logs_actor_role_needs_actor"),
        "audit_logs",
        "actor_role IS NULL OR actor_id IS NOT NULL",
    )


def downgrade() -> None:
    op.drop_constraint(op.f("ck_audit_logs_actor_role_needs_actor"), "audit_logs", type_="check")
    op.drop_column("audit_logs", "actor_role")
