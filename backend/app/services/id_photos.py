"""Open a student's stored ID photo for a staff member (#36).

The route has already checked ``REVIEW_IDS``. Every miss (unknown id, staff user, no photo for the
side, file gone, stored path unusable) is the same ``404 NOT_FOUND`` so nothing reveals whether a
student exists. The storage path is never logged or returned: logs carry ids and the side only.
"""

import logging
import uuid
from pathlib import Path
from typing import BinaryIO, Final

import anyio.to_thread
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.repositories import id_photos as id_photos_repo
from app.storage.id_cards import open_id_card

__all__ = ["SIDES", "open_student_photo"]

logger = logging.getLogger(__name__)

SIDES: Final = ("front", "back")
NOT_FOUND_MESSAGE: Final = "We couldn't find that photo."


async def open_student_photo(
    session: AsyncSession,
    *,
    actor_id: uuid.UUID,
    student_id: uuid.UUID,
    side: str,
    storage_root: Path,
) -> BinaryIO:
    """Open the photo for reading (the caller closes it) and log who looked at it.

    Raises ``404 NOT_FOUND`` for every case above. A stored path or file that is missing or
    unusable while the database has a path is data drift and is logged at ERROR (no path).
    """
    if side not in SIDES:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    if side == "front":
        rel_path = await id_photos_repo.get_front_path(session, student_id)
    else:
        rel_path = await id_photos_repo.get_back_path(session, student_id)
    if rel_path is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    try:
        handle = await anyio.to_thread.run_sync(open_id_card, rel_path, storage_root)
    except (FileNotFoundError, ValueError, OSError) as exc:
        logger.error(
            "ID card photo is stored in the database but cannot be opened",
            extra={
                "actor_id": str(actor_id),
                "student_id": str(student_id),
                "side": side,
                "error_type": type(exc).__name__,
            },
        )
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE) from None
    logger.info(
        "ID card photo viewed",
        extra={"actor_id": str(actor_id), "student_id": str(student_id), "side": side},
    )
    return handle
