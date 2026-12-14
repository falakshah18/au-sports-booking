"""The daily job schedule (#78): every job the worker runs, in the order they run.

To add a job: write ``async def my_job(session, today_ist) -> dict`` in its own module (business
logic belongs in ``app/services/``; the job just calls it), import it here and add a ``Job`` line
to ``build_jobs()`` at the position it must run. Jobs due at the same time run in list order.
See ``app/worker/scheduler.py`` for the contract (idempotent, one run catches up, no commit).
"""

from datetime import date, time
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config
from app.core.time import now_utc
from app.repositories.email_outbox import delete_finished_older_than
from app.services import personal_data_retention
from app.worker.scheduler import Job

PURGE_OLD_OUTBOX_ROWS = "purge_old_outbox_rows"
PURGE_PERSONAL_DATA = personal_data_retention.JOB_NAME


async def purge_old_outbox_rows(session: AsyncSession, today_ist: date) -> dict[str, Any]:
    """Delete ``SENT`` and ``FAILED`` outbox rows older than ``EMAIL_OUTBOX_RETENTION_DAYS``.

    The rows hold names and addresses, so they are not kept forever (data minimisation).
    ``PENDING`` rows are never touched. Stats: ``{"deleted": n}``.
    """
    retention_days = get_config().EMAIL_OUTBOX_RETENTION_DAYS
    deleted = await delete_finished_older_than(session, now=now_utc(), days=retention_days)
    return {"deleted": deleted}


async def purge_personal_data(session: AsyncSession, today_ist: date) -> dict[str, Any]:
    """ADR-011 (#151): delete the personal data of students whose access ended over 6 months ago.

    Registered with ``commits_in_batches=True`` (one commit and one audit row per batch). Rows
    whose email is in ``SUPER_ADMIN_EMAILS`` are never deleted. Stats are counts only.
    """
    config = get_config()
    return await personal_data_retention.purge_expired_personal_data(
        session,
        today_ist,
        storage_root=config.ID_CARD_STORAGE_DIR,
        protected_emails=config.SUPER_ADMIN_EMAILS,
    )


def build_jobs() -> list[Job]:
    """Every daily job in run order (all times IST)."""
    return [
        # Register in this order (each is implemented in its own issue; add its line when it lands):
        #   Job("expire_verifications", time(0, 5), expire_verifications),       # #79
        #   Job("send_expiry_reminders", time(0, 5), send_expiry_reminders),     # #80
        #   Job("sweep_orphan_id_cards", time(0, 5), sweep_orphan_id_cards),     # onboarding
        Job(PURGE_OLD_OUTBOX_ROWS, time(3, 0), purge_old_outbox_rows),
        Job(PURGE_PERSONAL_DATA, time(3, 15), purge_personal_data, commits_in_batches=True),
    ]
