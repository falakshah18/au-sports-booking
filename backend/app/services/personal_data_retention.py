"""Delete a student's personal data 6 months after their access ended (ADR-011, #151, G28/G29).

The daily job ``purge_expired_personal_data`` (``app/worker/jobs.py``, 03:15 IST) calls
``purge_expired_personal_data()``. The 6-month clock (``retention_clock_started_on()`` in the
repository) starts when access ended: ``verified_until`` for ``EXPIRED`` (or ``APPROVED`` past
its date), the day of the rejection or revocation for ``REVOKED``, and for a student never
approved (``PENDING``) the last upload, else the last sign-in. A student is due when the clock
started more than ``RETENTION_MONTHS`` calendar months before today (IST): exactly 6 months is
still kept, 6 months and a day is deleted. Re-uploading (a renewal) restarts the clock.

Never deleted: staff, anyone who ever acted as staff (a removed staff member keeps their name on
the Activity log), and an email in ``SUPER_ADMIN_EMAILS`` (deleting that row would let the next
sign-in bootstrap a new Super admin).

Per batch of ``BATCH_SIZE`` rows, in one transaction: lock the rows, delete the photo files,
delete the students' ``email_outbox`` rows (all statuses, matched on address), delete the name
and email in ``users`` and in the audit rows (``anonymise_student_identity()``, G29/G36), clear
the rest of the profile, clear the photo columns of the rows whose files are gone, write one
``PERSONAL_DATA_DELETED`` audit row with the batch's counts and commit. The row itself stays
(``bookings`` and ``audit_logs`` point at it) with the tombstone email
``deleted-<id>@deleted.invalid``; signing in again creates a fresh account, and an old session
cookie stops working.

No orphaned files: a photo path is cleared only once its file is gone. A file that cannot be
removed keeps its path (the identity is deleted anyway) and is retried by every later run. Files
go before the commit, so a crash leaves paths whose files are missing, which the next run
treats as deleted. Re-running is safe: anonymised rows without photos are never selected again.

Nothing identifying is logged or audited: no names, emails, ids or file paths, only counts.
"""

import uuid
from collections.abc import Collection
from datetime import date
from enum import StrEnum
from pathlib import Path
from typing import Any, Final

import anyio.to_thread
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import AuditAction, AuditTarget
from app.models.user import normalize_email
from app.repositories import personal_data as repo
from app.services.audit import record_audit
from app.services.verification import add_months
from app.storage.id_cards import resolve

__all__ = [
    "BATCH_SIZE",
    "JOB_NAME",
    "RETENTION_MONTHS",
    "STATS_KEYS",
    "purge_expired_personal_data",
]

RETENTION_MONTHS: Final = 6
BATCH_SIZE: Final = 100
# The daily job's name: job_runs.job_name and the target_id of its audit rows.
JOB_NAME: Final = "purge_expired_personal_data"
STATS_KEYS: Final = ("users", "files_deleted", "files_failed", "outbox_rows", "audit_rows")


class FileOutcome(StrEnum):
    DELETED = "deleted"
    MISSING = "missing"  # already gone: as good as deleted
    FAILED = "failed"


def _delete_files(paths: list[str], root: Path) -> dict[str, FileOutcome]:
    """Unlink each of ``paths`` under ``root``; returns what happened to each. Never raises."""
    outcome: dict[str, FileOutcome] = {}
    for rel_path in paths:
        try:
            resolve(rel_path, root).unlink()
            outcome[rel_path] = FileOutcome.DELETED
        except FileNotFoundError:
            outcome[rel_path] = FileOutcome.MISSING
        except (OSError, ValueError):
            outcome[rel_path] = FileOutcome.FAILED
    return outcome


async def purge_expired_personal_data(
    session: AsyncSession,
    today: date,
    *,
    storage_root: Path,
    protected_emails: Collection[str] = (),
    batch_size: int = BATCH_SIZE,
) -> dict[str, Any]:
    """Delete the personal data of every student due on ``today``; commits once per batch.

    ``protected_emails`` is ``SUPER_ADMIN_EMAILS``. Stats (counts only, ``STATS_KEYS``): ``users``
    anonymised, photo ``files_deleted`` and ``files_failed`` (kept for a later run),
    ``outbox_rows`` deleted and ``audit_rows`` whose details lost a name or an email.
    """
    cutoff = add_months(today, -RETENTION_MONTHS)
    protected = {normalize_email(email) for email in protected_emails if email.strip()}
    totals = dict.fromkeys(STATS_KEYS, 0)
    after: uuid.UUID | None = None
    while True:
        batch = await repo.lock_batch(
            session, cutoff=cutoff, after=after, limit=batch_size, protected_emails=protected
        )
        if not batch:
            await session.rollback()
            break
        after = batch[-1].id
        paths = [p for c in batch for p in (c.front_path, c.back_path) if p is not None]
        files = await anyio.to_thread.run_sync(_delete_files, paths, storage_root)

        new = [c for c in batch if not c.anonymised]
        counts = dict.fromkeys(STATS_KEYS, 0)
        counts["users"] = len(new)
        counts["files_deleted"] = sum(o == FileOutcome.DELETED for o in files.values())
        counts["files_failed"] = sum(o == FileOutcome.FAILED for o in files.values())
        counts["outbox_rows"] = await repo.delete_outbox_for(session, [c.email for c in new])
        for candidate in new:
            counts["audit_rows"] += await repo.anonymise_identity(session, candidate.id)
        if new:
            await repo.clear_profiles(session, [c.id for c in new])
        photos_gone = [
            c.id
            for c in batch
            if c.front_path is not None
            and all(
                files[p] != FileOutcome.FAILED for p in (c.front_path, c.back_path) if p is not None
            )
        ]
        if photos_gone:
            await repo.clear_photos(session, photos_gone)
        if new or photos_gone:
            await record_audit(
                session,
                actor=None,
                action=AuditAction.PERSONAL_DATA_DELETED,
                target_type=AuditTarget.DAILY_JOB,
                target_id=JOB_NAME,
                extra={**counts, "retention_months": RETENTION_MONTHS},
            )
        await session.commit()
        for key, value in counts.items():
            totals[key] += value
    return totals
