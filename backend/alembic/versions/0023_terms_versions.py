"""terms_versions: the rules & regulations Super admins publish (R3, #89)

Revision ID: 0023
Revises: 0022
Create Date: 2026-12-15 10:00:00.000000

Inserts no rows: until the first publication the built-in text in app/services/terms.py is the
current version. Each publication adds a row; the highest id is current. Downgrade drops the
table (the published text is lost; students keep their stored ``users.terms_version``, which then
no longer matches the built-in version, so they accept again).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "0023"
down_revision: str | Sequence[str] | None = "0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "terms_versions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("version", sa.String(length=20), nullable=False),
        sa.Column("rules", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column(
            "published_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("published_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "jsonb_typeof(rules) = 'array' AND jsonb_array_length(rules) > 0",
            name=op.f("ck_terms_versions_rules_not_empty"),
        ),
        sa.ForeignKeyConstraint(
            ["published_by"],
            ["users.id"],
            name="fk_terms_versions_published_by_users",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_terms_versions")),
        sa.UniqueConstraint("version", name=op.f("uq_terms_versions_version")),
    )


def downgrade() -> None:
    op.drop_table("terms_versions")
