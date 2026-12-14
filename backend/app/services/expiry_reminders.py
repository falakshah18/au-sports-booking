"""Queue the "your access is ending" email once per ``verified_until`` (#80; business-rules Rule 5).

``queue_expiry_reminders`` is called by the daily job ``send_expiry_reminders`` (00:05 IST). It
uses a window, not an exact ``verified_until = today + N`` match: a day the worker was down is
caught up on the next run, and a student whose date is set less than N days away (a short
extension) still gets one. "Once per date" holds because ``expiry_reminder_sent_at`` is cleared
whenever ``verified_until`` changes (``verification.set_verified_until``).

If a whole cohort shares one end date and more than ``EMAIL_DAILY_LIMIT`` reminders fall due on
one day, the outbox spreads them over the next days at the lowest priority (#74), still weeks
before expiry.

Does not commit. Logs carry counts and user ids, never email addresses.
"""

import logging
from datetime import date, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import now_utc
from app.models.enums import EmailTemplate, Role, VerificationStatus
from app.models.user import User
from app.repositories.email_outbox import enqueue_email
from app.repositories.system_settings import get_system_settings

__all__ = ["queue_expiry_reminders"]

logger = logging.getLogger(__name__)


async def queue_expiry_reminders(session: AsyncSession, today: date) -> dict[str, Any]:
    """Queue one ``VERIFICATION_EXPIRING`` email per due student and stamp them.

    Due: an ``APPROVED`` student with ``verified_until`` from ``today`` to ``today +
    expiry_reminder_days`` and no stamp. Rows are locked ``FOR NO KEY UPDATE SKIP LOCKED`` in
    ``verified_until, id`` order. Stats: ``{"queued": n, "reminder_days": n}``.
    """
    settings = await get_system_settings(session)
    days = settings.expiry_reminder_days
    if days < 1:
        logger.warning("expiry_reminders.disabled", extra={"expiry_reminder_days": days})
        return {"queued": 0, "reminder_days": days}
    students = (
        (
            await session.execute(
                select(User)
                .where(
                    User.role == Role.STUDENT,
                    User.verification_status == VerificationStatus.APPROVED,
                    User.verified_until.between(today, today + timedelta(days=days)),
                    User.expiry_reminder_sent_at.is_(None),
                )
                .order_by(User.verified_until, User.id)
                .with_for_update(key_share=True, skip_locked=True)
            )
        )
        .scalars()
        .all()
    )
    stamp = now_utc()
    for student in students:
        until = student.verified_until
        assert until is not None  # noqa: S101 - the WHERE clause guarantees it
        await enqueue_email(
            session,
            to_email=student.email,
            template=EmailTemplate.VERIFICATION_EXPIRING,
            payload={
                "full_name": student.full_name,
                "verified_until": until,
                "days_left": (until - today).days,
                "renewal_months": settings.verification_validity_months,
            },
        )
        student.expiry_reminder_sent_at = stamp
    await session.flush()
    return {"queued": len(students), "reminder_days": days}
