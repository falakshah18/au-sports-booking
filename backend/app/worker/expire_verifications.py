"""Daily job ``expire_verifications`` (#79, 00:05 IST): the logic lives in
``app/services/verification_expiry.py``. It commits one batch of students at a time, so its
``Job`` sets ``commits_in_batches=True`` (the scheduler then holds a session-level advisory lock).
"""

from datetime import date
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.services.verification_expiry import run_expiry_sweep


async def expire_verifications(session: AsyncSession, today_ist: date) -> dict[str, Any]:
    """Stats: ``{"expired_users": n, "cancelled_bookings": n}``."""
    stats = await run_expiry_sweep(session, today_ist, session.commit)
    return {"expired_users": stats.expired_users, "cancelled_bookings": stats.cancelled_bookings}
