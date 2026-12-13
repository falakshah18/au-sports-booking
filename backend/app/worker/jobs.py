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
from app.services.expiry_reminders import queue_expiry_reminders
from app.worker.scheduler import Job
from app.worker.sweep_orphan_id_cards import sweep_orphan_id_cards

PURGE_OLD_OUTBOX_ROWS = "purge_old_outbox_rows"
SEND_EXPIRY_REMINDERS = "send_expiry_reminders"


async def purge_old_outbox_rows(session: AsyncSession, today_ist: date) -> dict[str, Any]:
    """Delete ``SENT`` and ``FAILED`` outbox rows older than ``EMAIL_OUTBOX_RETENTION_DAYS``.

    The rows hold names and addresses, so they are not kept forever (data minimisation).
    ``PENDING`` rows are never touched. Stats: ``{"deleted": n}``.
    """
    retention_days = get_config().EMAIL_OUTBOX_RETENTION_DAYS
    deleted = await delete_finished_older_than(session, now=now_utc(), days=retention_days)
    return {"deleted": deleted}


async def send_expiry_reminders(session: AsyncSession, today_ist: date) -> dict[str, Any]:
    """Queue the access-expiring email for students whose ID check ends soon (#80).

    Logic and stats are in ``app.services.expiry_reminders.queue_expiry_reminders``.
    """
    return await queue_expiry_reminders(session, today_ist)


def build_jobs() -> list[Job]:
    """Every daily job in run order (all times IST)."""
    return [
        # Register in this order (each is implemented in its own issue; add its line when it lands):
        #   Job("expire_verifications", time(0, 5), expire_verifications),       # #79
        Job(SEND_EXPIRY_REMINDERS, time(0, 5), send_expiry_reminders),  # #80
        Job("sweep_orphan_id_cards", time(0, 5), sweep_orphan_id_cards),  # #119
        Job(PURGE_OLD_OUTBOX_ROWS, time(3, 0), purge_old_outbox_rows),
    ]
