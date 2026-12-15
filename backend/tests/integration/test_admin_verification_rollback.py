"""A failure while shortening or revoking rolls everything back, with real transactions (#42).

The cancellations, the status change, the audit row and the emails commit together or not at all.
"""

import uuid
from datetime import UTC, date, datetime

import pytest
from sqlalchemy import func, select

from app.core.time import today_ist
from app.models import AuditLog, Booking, EmailOutbox, User
from app.models.enums import BookingStatus, VerificationStatus
from app.services import admin_users as admin_users_service
from tests.conftest import CommittedDb
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]


class _Boom(RuntimeError):
    pass


async def _fail(*args: object, **kwargs: object) -> None:
    raise _Boom("queue is down")


async def _setup(committed_db: CommittedDb) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    async with committed_db.session() as session:
        await make_settings(session)
        admin = await make_staff(session)
        student = await make_student(
            session, status=VerificationStatus.APPROVED, verified_until=date(2099, 1, 1)
        )
        court = await make_venue(session)
        booking = await make_booking(session, student, court, datetime(2098, 6, 1, 4, tzinfo=UTC))
        await session.commit()
        return admin.id, student.id, booking.id


async def _assert_untouched(
    committed_db: CommittedDb, student_id: uuid.UUID, booking_id: uuid.UUID
) -> None:
    async with committed_db.session() as session:
        student = await session.get(User, student_id)
        assert student is not None
        assert student.verification_status == VerificationStatus.APPROVED
        assert student.verified_until == date(2099, 1, 1)
        assert (student.rejection_message, student.allow_reupload) == (None, True)
        booking = await session.get(Booking, booking_id)
        assert booking is not None
        assert booking.status == BookingStatus.CONFIRMED
        assert booking.cancellation_reason is None
        assert await session.scalar(select(func.count()).select_from(AuditLog)) == 0
        assert await session.scalar(select(func.count()).select_from(EmailOutbox)) == 0


async def test_a_failure_while_shortening_leaves_everything_as_it_was(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin_id, student_id, booking_id = await _setup(committed_db)
    monkeypatch.setattr("app.services.admin_users.enqueue_booking_cancelled", _fail)

    async with committed_db.session() as session:
        admin = await session.get(User, admin_id)
        assert admin is not None
        with pytest.raises(_Boom):
            await admin_users_service.update_verification(
                session,
                actor=admin,
                user_id=student_id,
                verified_until=today_ist(),
            )
        await session.rollback()

    await _assert_untouched(committed_db, student_id, booking_id)


async def test_a_failure_while_revoking_leaves_everything_as_it_was(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin_id, student_id, booking_id = await _setup(committed_db)
    monkeypatch.setattr("app.services.admin_users.enqueue_booking_cancelled", _fail)

    async with committed_db.session() as session:
        admin = await session.get(User, admin_id)
        assert admin is not None
        with pytest.raises(_Boom):
            await admin_users_service.reject_student(
                session, actor=admin, user_id=student_id, reason="Left the university."
            )
        await session.rollback()

    await _assert_untouched(committed_db, student_id, booking_id)
