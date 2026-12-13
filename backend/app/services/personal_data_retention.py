"""Delete a student's personal data 6 months after their access ended (ADR-011, #151).

The daily job ``purge_expired_personal_data`` (``app/worker/jobs.py``) calls
``purge_expired_personal_data()``. A student is due when ``verification_status`` is ``EXPIRED`` or
``REVOKED`` (or ``APPROVED`` past ``verified_until``, the nightly sweep not having run yet) and
the access ended more than ``RETENTION_MONTHS`` calendar months before today (IST): 6 months
exactly is still kept, 6 months and a day is purged. A renewal makes the student ``PENDING``
again, which is never selected, so it cancels the deletion.

Per batch of ``BATCH_SIZE`` students, in one transaction: lock the rows, delete the photo files,
delete the students' ``email_outbox`` rows (all statuses, matched on address), anonymise the rows
(profile cleared, tombstone email) and commit. Files go first: a crash before the commit leaves
the paths in place and the next run retries; a file that cannot be removed is left for the orphan
sweep (#119) once its path is cleared. The user row itself stays because ``bookings`` and
``audit_logs`` reference it (neither is changed or deleted, ADR-011). Re-running finds nothing
new: anonymised rows carry a ``@deleted.invalid`` email and are never selected again.

Nothing identifying is logged: no names, emails, ids or file paths, only counts.
"""

import uuid
from datetime import date
from pathlib import Path
from typing import Any, Final

import anyio.to_thread
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories import personal_data as repo
from app.services.verification import add_months
from app.storage.id_cards import resolve

__all__ = ["BATCH_SIZE", "RETENTION_MONTHS", "purge_expired_personal_data"]

RETENTION_MONTHS: Final = 6
BATCH_SIZE: Final = 100


def _delete_files(paths: list[str], root: Path) -> tuple[int, int]:
    """Unlink ``paths`` under ``root``; returns ``(deleted, failed)``. A missing file is fine."""
    deleted = failed = 0
    for rel_path in paths:
        try:
            resolve(rel_path, root).unlink()
            deleted += 1
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            failed += 1
    return deleted, failed


async def purge_expired_personal_data(
    session: AsyncSession, today: date, *, storage_root: Path, batch_size: int = BATCH_SIZE
) -> dict[str, Any]:
    """Anonymise every student whose access ended over 6 months before ``today``; commits per batch.

    Stats (counts only): ``users``, ``files_deleted``, ``files_failed``, ``outbox_rows``.
    """
    cutoff = add_months(today, -RETENTION_MONTHS)
    users = files_deleted = files_failed = outbox_rows = 0
    while True:
        batch = await repo.lock_due(session, cutoff=cutoff, limit=batch_size)
        if not batch:
            await session.rollback()
            break
        paths = [p for c in batch for p in (c.front_path, c.back_path) if p is not None]
        deleted, failed = await anyio.to_thread.run_sync(_delete_files, paths, storage_root)
        ids: list[uuid.UUID] = [c.id for c in batch]
        outbox_rows += await repo.delete_outbox_for(session, [c.email for c in batch])
        users += await repo.anonymise_users(session, ids)
        await session.commit()
        files_deleted += deleted
        files_failed += failed
    return {
        "users": users,
        "files_deleted": files_deleted,
        "files_failed": files_failed,
        "outbox_rows": outbox_rows,
    }
