"""The nightly expiry sweep (#79; business-rules.md Rule 5, ADR-003, booking-engine.md §6).

``APPROVED`` students whose ``verified_until`` is before today become ``EXPIRED``, and every
``EXPIRED`` student's ``CONFIRMED`` bookings dated after ``verified_until`` are cancelled
(``CANCELLED_BY_ADMIN``, reason ``VERIFICATION_EXPIRED``). The second step also covers older
``EXPIRED`` students a previous run missed (self-healing). No email, no outbox row and no audit
row: it is not a staff action (Rule 7).

Work is done in batches of ``BATCH_SIZE`` students ordered by ``id``; ``commit_batch`` is called
after each one, so the caller decides the transaction (the scheduler's batched job commits).
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories import verification_expiry as repo

BATCH_SIZE = 500
CANCELLATION_REASON = "VERIFICATION_EXPIRED"


@dataclass(frozen=True)
class ExpiryStats:
    expired_users: int
    cancelled_bookings: int


async def run_expiry_sweep(
    session: AsyncSession,
    today_ist: date,
    commit_batch: Callable[[], Awaitable[None]],
    *,
    batch_size: int = BATCH_SIZE,
) -> ExpiryStats:
    """Expire and cancel as described in the module docstring; idempotent."""
    expired = 0
    cancelled = 0
    while True:
        ids = await repo.lock_expiring_student_ids(session, today=today_ist, limit=batch_size)
        if not ids:
            break
        await repo.mark_expired(session, ids)
        cancelled += await repo.cancel_bookings_after_expiry(
            session, ids, reason=CANCELLATION_REASON
        )
        expired += len(ids)
        await commit_batch()
    while True:  # self-healing: EXPIRED students that still hold later bookings
        ids = await repo.lock_expired_students_with_late_bookings(session, limit=batch_size)
        if not ids:
            break
        cancelled += await repo.cancel_bookings_after_expiry(
            session, ids, reason=CANCELLATION_REASON
        )
        await commit_batch()
    await commit_batch()
    return ExpiryStats(expired_users=expired, cancelled_bookings=cancelled)
