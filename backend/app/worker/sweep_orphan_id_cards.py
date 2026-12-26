"""Daily job: delete ID card files that no ``users`` row references (#119).

A photo can stay on disk when the post-commit delete fails (a re-upload in ``POST /me/onboarding``
or ``DELETE /admin/users/{id}/id-card``). Conservative by design: only regular files whose path
matches the random-path rule, older than ``MIN_AGE`` (so an upload between "file written" and "DB
commit" is never touched), and not referenced by any row. Candidates are listed first, then the
referenced set is read, so a file written meanwhile can only be missed, never wrongly deleted.
Everything else found in the storage root is counted as ``unexpected_files`` and left alone, except
the temporary file of a photo write that a crash left behind (``<shard>/.<32 hex>.tmp``): after
``MIN_AGE`` it is deleted too, because it holds an ID photo that nothing else can remove.
Empty two-character folders are removed.

Stats: ``{scanned, referenced, deleted, unexpected_files, delete_errors}``. The job raises (run
``FAILED``) only if the storage root cannot be read. It does not touch the database except to read.
"""

import logging
from datetime import date, timedelta
from typing import Any

import anyio.to_thread
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config
from app.core.time import now_utc
from app.models.user import User
from app.storage.id_card_sweep import delete_if_still_old, list_storage, remove_empty_folders

logger = logging.getLogger(__name__)

MIN_AGE = timedelta(hours=1)


async def sweep_orphan_id_cards(session: AsyncSession, today_ist: date) -> dict[str, Any]:
    root = get_config().ID_CARD_STORAGE_DIR
    cutoff = (now_utc() - MIN_AGE).timestamp()

    listing = await anyio.to_thread.run_sync(list_storage, root)
    for rel in listing.unexpected:
        logger.warning("Unexpected entry in the ID card storage", extra={"id_card_path": rel})

    rows = await session.execute(
        select(User.id_card_front_path, User.id_card_back_path).where(
            or_(User.id_card_front_path.is_not(None), User.id_card_back_path.is_not(None))
        )
    )
    referenced = {path for row in rows.all() for path in row if path is not None}
    doomed = [
        rel for rel, mtime in listing.candidates.items() if mtime < cutoff and rel not in referenced
    ]
    doomed += [rel for rel, mtime in listing.leftovers.items() if mtime < cutoff]

    def sweep() -> tuple[int, int]:
        deleted = errors = 0
        # Folders this run empties, and those already empty (a successful post-commit delete
        # leaves its folder behind). An upload that recreates one meanwhile keeps it: rmdir only
        # removes an empty folder, and write_id_card recreates a folder removed under it.
        emptied = set(listing.empty_folders)
        for rel in doomed:
            try:
                if delete_if_still_old(rel, root, cutoff):
                    deleted += 1
                    emptied.add(rel.split("/", 1)[0])
            except (OSError, ValueError) as exc:
                errors += 1
                logger.warning(
                    "Could not delete an orphaned ID card file",
                    extra={"id_card_path": rel, "error_type": type(exc).__name__},
                )
        remove_empty_folders(root, emptied)
        return deleted, errors

    deleted, delete_errors = await anyio.to_thread.run_sync(sweep)
    return {
        "scanned": len(listing.candidates),
        "referenced": len(referenced),
        "deleted": deleted,
        "unexpected_files": len(listing.unexpected),
        "delete_errors": delete_errors,
    }
