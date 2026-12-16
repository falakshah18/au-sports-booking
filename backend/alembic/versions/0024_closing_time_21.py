"""closing_time default 21:00: courts are open 08:00-21:00 every day (16 Dec 2026 decision, #89)

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-16 10:00:00.000000

"everyday 8am-9pm is the operating hours generally for every sport": the ``closing_time`` server
default becomes 21:00 (was 20:00). The existing row moves to 21:00 only while it still holds the
old default and no Super admin has ever saved Booking rules (``updated_by IS NULL``); hours a
Super admin chose are never overwritten. The downgrade restores the 20:00 default and moves an
unedited 21:00 row back the same way (never when the courts open at 20:00 or later, which the
``ck_system_settings_hours_order`` CHECK would refuse).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "0024"
down_revision: str | Sequence[str] | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _move_unedited_closing(old: str, new: str) -> None:
    op.alter_column(
        "system_settings",
        "closing_time",
        existing_type=sa.Time(),
        existing_nullable=False,
        server_default=sa.text(f"'{new}'"),
    )
    op.execute(
        sa.text(
            "UPDATE system_settings SET closing_time = CAST(:new AS time) "
            "WHERE closing_time = CAST(:old AS time) AND updated_by IS NULL "
            "AND opening_time < CAST(:new AS time)"
        ).bindparams(old=old, new=new)
    )


def upgrade() -> None:
    """Close at 21:00 by default, and on a row no Super admin has edited."""
    _move_unedited_closing("20:00", "21:00")


def downgrade() -> None:
    """Close at 20:00 by default again, and on a 21:00 row no Super admin has edited."""
    _move_unedited_closing("21:00", "20:00")
