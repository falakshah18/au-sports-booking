"""job_runs: the daily job scheduler's run log (#78)

Revision ID: 0015
Revises: 0014
Create Date: 2026-12-13 20:00:00.000000

One row per (job_name, run_date), run_date being the IST calendar date. The scheduler in the
worker (app/worker/scheduler.py) reads it to decide whether a job is due and writes the outcome.
Downgrading drops the table and the run history with it.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "0015"
down_revision: str | Sequence[str] | None = "0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Create job_runs."""
    op.create_table(
        "job_runs",
        sa.Column("id", sa.BigInteger(), autoincrement=True, nullable=False),
        sa.Column("job_name", sa.String(length=64), nullable=False),
        sa.Column("run_date", sa.Date(), nullable=False),
        sa.Column("status", sa.String(length=10), nullable=False),
        sa.Column("attempts", sa.SmallInteger(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("stats", postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.CheckConstraint(
            "status IN ('RUNNING', 'SUCCEEDED', 'FAILED')", name=op.f("ck_job_runs_status")
        ),
        sa.CheckConstraint("attempts >= 0", name=op.f("ck_job_runs_attempts_non_negative")),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_job_runs")),
        sa.UniqueConstraint("job_name", "run_date", name="uq_job_runs_job_name_run_date"),
    )


def downgrade() -> None:
    """Drop job_runs (the run history is lost)."""
    op.drop_table("job_runs")
