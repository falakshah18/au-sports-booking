"""privacy_versions: the privacy notice Super admins publish (21 Dec 2026)

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-21 10:00:00.000000

Inserts no rows: until the first publication the app shows its built-in notice
(frontend/src/features/privacy/defaultNotice.ts). Each publication adds a row; the highest id is
current. Downgrade drops the table (published text is lost and the built-in notice shows again).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0027"
down_revision: str | Sequence[str] | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "privacy_versions",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("version", sa.String(length=20), nullable=False),
        sa.Column("body", sa.Text(), nullable=False),
        sa.Column(
            "published_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("published_by", sa.Uuid(), nullable=True),
        sa.CheckConstraint(
            "length(btrim(body)) > 0", name=op.f("ck_privacy_versions_body_not_empty")
        ),
        sa.ForeignKeyConstraint(
            ["published_by"],
            ["users.id"],
            name="fk_privacy_versions_published_by_users",
            ondelete="SET NULL",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_privacy_versions")),
        sa.UniqueConstraint("version", name=op.f("uq_privacy_versions_version")),
    )


def downgrade() -> None:
    op.drop_table("privacy_versions")
