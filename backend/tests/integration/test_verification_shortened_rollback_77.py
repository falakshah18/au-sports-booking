"""A shortened ID check that fails to commit leaves no email and no cancellation (#77).

The outbox row is added to the caller's transaction, so it commits or rolls back with the
cancellation. Real commits (``committed_db``), so a rollback here is the database's.
"""

from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Booking, EmailOutbox, User
from app.models.enums import BookingStatus
from app.services import admin_users as admin_users_service
from tests.conftest import CommittedDb, FreezeTime
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]

NOW = "2026-12-11T09:00:00+05:30"


async def test_a_commit_that_fails_leaves_no_email_and_no_cancellation(
    committed_db: CommittedDb, frozen_time: FreezeTime, monkeypatch: pytest.MonkeyPatch
) -> None:
    frozen_time(NOW)
    async with committed_db.session() as session:
        await make_settings(session, verification_validity_months=6)
        admin = await make_staff(session)
        student = await make_student(session, verified_until=date(2027, 6, 30))
        court = await make_venue(session)
        start = datetime(2026, 12, 22, 11, 30, tzinfo=UTC)
        booking = await make_booking(session, student, court, start, end=start + timedelta(hours=1))
        await session.commit()
        admin_id, student_id, booking_id = admin.id, student.id, booking.id

    async def _failing_commit(self: AsyncSession) -> None:
        raise ConnectionResetError("lost the connection at commit")

    async with committed_db.session() as session:
        admin_row = await session.get(User, admin_id)
        assert admin_row is not None
        monkeypatch.setattr(AsyncSession, "commit", _failing_commit)
        with pytest.raises(ConnectionResetError):
            await admin_users_service.update_verification(
                session, actor=admin_row, user_id=student_id, verified_until=date(2026, 12, 20)
            )
        monkeypatch.undo()
        await session.rollback()

    async with committed_db.session() as session:
        assert await session.scalar(select(func.count()).select_from(EmailOutbox)) == 0
        row = await session.get(Booking, booking_id)
        assert row is not None and row.status == BookingStatus.CONFIRMED
        user = await session.get(User, student_id)
        assert user is not None and user.verified_until == date(2027, 6, 30)
