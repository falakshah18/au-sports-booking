"""The nightly expiry sweep (#79; business-rules.md Rule 5, ADR-003, booking-engine.md §6).

``APPROVED`` students whose ``verified_until`` is before today become ``EXPIRED``, and every
``EXPIRED`` student's ``CONFIRMED`` bookings dated after ``verified_until`` are cancelled
(``CANCELLED_BY_ADMIN``, reason ``VERIFICATION_EXPIRED``) through the shared
``bookings.cancel_student_bookings``. The second step also covers older ``EXPIRED`` students a
previous run missed (self-healing). No email, no outbox row and no audit row: #79 and Rule 7 send
nothing on the expiry day, and it is not a staff action.

``verified_until`` is never changed: it records the last day of access, from which the 6-month
personal-data deletion clock runs (decisions A2 / G28, #151), whichever night the job catches up.

Work is done in batches of ``BATCH_SIZE`` students ordered by ``id``; ``commit_batch`` is called
after each one, so the caller decides the transaction (the scheduler's batched job commits).
Locks (booking-engine.md §3/§4): the batch's ``users`` rows, then all of the batch's affected
``bookings`` rows in one id order; the per-student cancellation then re-reads them under the lock.
"""

from collections.abc import Awaitable, Callable, Sequence
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models.user import User
from app.repositories import verification_expiry as repo
from app.services.bookings import cancel_student_bookings

BATCH_SIZE = 500
CANCELLATION_REASON = "VERIFICATION_EXPIRED"


@dataclass(frozen=True)
class ExpiryStats:
    expired_users: int
    cancelled_bookings: int


def access_end(verified_until: date) -> datetime:
    """Midnight IST after ``verified_until``, when access ends.

    A booking ends after this instant exactly when it is dated after ``verified_until``:
    ``booking_date`` is the IST date of the start and every slot ends by ``closing_time`` on that
    day, so no booking crosses midnight.
    """
    return datetime.combine(verified_until + timedelta(days=1), time(0), tzinfo=IST)


async def _cancel_later_bookings(session: AsyncSession, students: Sequence[User]) -> int:
    """Cancel the locked ``students``' bookings dated after their ``verified_until``."""
    await repo.lock_bookings_after_expiry(session, [student.id for student in students])
    cancelled = 0
    for student in students:
        if student.verified_until is None:  # pragma: no cover - both selects require a date
            continue
        cancelled += len(
            await cancel_student_bookings(
                session,
                student,
                after=access_end(student.verified_until),
                reason=CANCELLATION_REASON,
            )
        )
    return cancelled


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
        students = await repo.lock_expiring_students(session, today=today_ist, limit=batch_size)
        if not students:
            break
        await repo.mark_expired(session, [student.id for student in students])
        cancelled += await _cancel_later_bookings(session, students)
        expired += len(students)
        await commit_batch()
    last_id = None
    while True:  # self-healing: EXPIRED students that still hold later bookings
        # Keyset by id: a student is visited once per run even if nothing could be cancelled (a
        # row whose booking_date disagrees with its times would otherwise be picked forever).
        students = await repo.lock_expired_students_with_late_bookings(
            session, limit=batch_size, after_id=last_id
        )
        if not students:
            break
        cancelled += await _cancel_later_bookings(session, students)
        last_id = students[-1].id
        await commit_batch()
    await commit_batch()
    return ExpiryStats(expired_users=expired, cancelled_bookings=cancelled)
