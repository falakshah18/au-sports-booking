"""ID photo deletion (#44) racing other changes to the same student, with real transactions.

The deletion locks the student ``FOR NO KEY UPDATE`` first (booking-engine.md §3 lock order), as
do approval, booking and a second deletion, so one of each pair wins and the other sees its
result: a second deletion is ``404``, an approval after the deletion is refused (no photos), and
a booking after the deletion is refused (no longer verified). Nothing ends half-done.
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select

from app.core.errors import ApiError
from app.core.time import IST, now_ist, now_utc
from app.models import AuditLog, Booking, EmailOutbox, User
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.services import admin_users as admin_users_service
from app.services import bookings as bookings_service
from app.services import id_photos as id_photos_service
from app.storage.id_cards import write_id_card
from tests import imaging
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]


async def _setup(
    committed_db: CommittedDb, storage: Path, status: VerificationStatus
) -> tuple[uuid.UUID, uuid.UUID, int, list[str]]:
    paths = [
        write_id_card(imaging.encode((64, 48), "WEBP"), storage),
        write_id_card(imaging.encode((48, 64), "WEBP"), storage),
    ]
    async with committed_db.session() as session:
        await make_settings(session)
        admin = await make_staff(session, role=Role.SUPER_ADMIN)
        student = await make_student(
            session, status=status, id_card_front_path=paths[0], id_card_back_path=paths[1]
        )
        court = await make_venue(session)
        if status == VerificationStatus.APPROVED:
            await make_booking(session, student, court, now_utc() + timedelta(days=2))
        await session.commit()
        return admin.id, student.id, court.id, paths


async def _as(
    committed_db: CommittedDb,
    barrier: asyncio.Barrier,
    actor_id: uuid.UUID,
    action: Callable[[Any, User], Awaitable[Any]],
) -> Any:
    async with committed_db.session() as session:
        actor = await session.get(User, actor_id)
        assert actor is not None
        await barrier.wait()  # every transaction is open before any locks the student
        return await action(session, actor)


async def _counts(committed_db: CommittedDb, student_id: uuid.UUID) -> tuple[User, int, int]:
    async with committed_db.session() as session:
        student = await session.get(User, student_id)
        assert student is not None
        audits = await session.scalar(
            select(func.count()).where(AuditLog.target_id == str(student_id))
        )
        emails = await session.scalar(
            select(func.count()).where(EmailOutbox.to_email == student.email)
        )
        return student, audits or 0, emails or 0


def _delete(student_id: uuid.UUID, storage: Path) -> Callable[[Any, User], Awaitable[Any]]:
    async def run(session: Any, actor: User) -> Any:
        return await id_photos_service.delete_student_photos(
            session, actor=actor, student_id=student_id, storage_root=storage
        )

    return run


async def test_two_deletions_at_once_delete_once(committed_db: CommittedDb, tmp_path: Path) -> None:
    admin_id, student_id, _, paths = await _setup(
        committed_db, tmp_path, VerificationStatus.APPROVED
    )
    barrier = asyncio.Barrier(2)

    results = await run_concurrently(
        _as(committed_db, barrier, admin_id, _delete(student_id, tmp_path)),
        _as(committed_db, barrier, admin_id, _delete(student_id, tmp_path)),
    )

    errors = [r for r in results if isinstance(r, BaseException)]
    assert [(e.status_code, e.error_code) for e in errors if isinstance(e, ApiError)] == [
        (404, "NOT_FOUND")
    ]
    assert len(errors) == 1
    student, audits, emails = await _counts(committed_db, student_id)
    assert student.id_card_front_path is None
    assert (audits, emails) == (1, 1)
    assert not any((tmp_path / p).exists() for p in paths)


@pytest.mark.parametrize("order", ["delete_first", "approve_first"])
async def test_a_deletion_racing_an_approval_never_leaves_an_approved_student_without_photos(
    committed_db: CommittedDb, tmp_path: Path, order: str
) -> None:
    admin_id, student_id, _, _ = await _setup(committed_db, tmp_path, VerificationStatus.PENDING)
    barrier = asyncio.Barrier(2)

    async def approve(session: Any, actor: User) -> Any:
        return await admin_users_service.approve_student(session, actor=actor, user_id=student_id)

    actions = [_delete(student_id, tmp_path), approve]
    if order == "approve_first":
        actions.reverse()
    results = await run_concurrently(
        *(_as(committed_db, barrier, admin_id, action) for action in actions)
    )

    unexpected = [
        r for r in results if isinstance(r, BaseException) and not isinstance(r, ApiError)
    ]
    assert unexpected == []
    student, _, _ = await _counts(committed_db, student_id)
    assert student.id_card_front_path is None  # the deletion always happens
    assert student.verification_status == VerificationStatus.PENDING
    assert student.verified_until is None


async def test_a_deletion_racing_a_booking_leaves_no_live_booking(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    admin_id, student_id, court_id, _ = await _setup(
        committed_db, tmp_path, VerificationStatus.APPROVED
    )
    barrier = asyncio.Barrier(2)
    start = (now_ist() + timedelta(days=1)).replace(hour=10, minute=0, second=0, microsecond=0)

    async def book(session: Any, _actor: User) -> Any:
        student = await session.get(User, student_id)
        return await bookings_service.book_spot(
            session,
            student=student,
            venue_id=court_id,
            start=start.astimezone(IST),
            end=(start + timedelta(hours=1)).astimezone(IST),
            now=now_ist(),
        )

    results = await run_concurrently(
        _as(committed_db, barrier, admin_id, _delete(student_id, tmp_path)),
        _as(committed_db, barrier, admin_id, book),
    )

    unexpected = [
        r for r in results if isinstance(r, BaseException) and not isinstance(r, ApiError)
    ]
    assert unexpected == []
    async with committed_db.session() as session:
        live = await session.scalar(
            select(func.count()).where(
                Booking.user_id == student_id,
                Booking.status == BookingStatus.CONFIRMED,
                Booking.end_time > now_utc(),
            )
        )
    assert live == 0
