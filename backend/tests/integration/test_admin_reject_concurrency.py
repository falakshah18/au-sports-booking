"""Two staff acting on one waiting student at the same moment, with real transactions (#40).

The student row is locked ``FOR NO KEY UPDATE`` and re-read under the lock, so exactly one change
wins; the other (sending ``expected_status = PENDING``, as the ID checks page does) gets
``409 INVALID_STATUS_TRANSITION`` and writes no audit row and no email. Without
``expected_status``, a second rejection is still refused (only ``PENDING`` can be rejected).
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import timedelta
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import RejectionCode, Role, VerificationStatus
from app.repositories import users as users_repo
from app.services import admin_users as admin_users_service
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import make_settings, make_staff, make_student

pytestmark = [pytest.mark.db, pytest.mark.slow]

PENDING = VerificationStatus.PENDING
Action = Callable[[AsyncSession, User, uuid.UUID], Awaitable[Any]]


async def _reject(session: AsyncSession, actor: User, student_id: uuid.UUID) -> Any:
    return await admin_users_service.reject_student(
        session,
        actor=actor,
        user_id=student_id,
        reason="Retake the photo.",
        expected_status=PENDING,
    )


async def _approve(session: AsyncSession, actor: User, student_id: uuid.UUID) -> Any:
    return await admin_users_service.approve_student(
        session, actor=actor, user_id=student_id, expected_status=PENDING
    )


async def _setup(committed_db: CommittedDb) -> tuple[uuid.UUID, uuid.UUID, uuid.UUID]:
    async with committed_db.session() as session:
        await make_settings(session, verification_validity_months=6)
        first = await make_staff(session)
        second = await make_staff(session, role=Role.ADMIN)
        student = await make_student(session, status=VerificationStatus.PENDING)
        await session.commit()
        return first.id, second.id, student.id


async def _as(
    committed_db: CommittedDb,
    barrier: asyncio.Barrier,
    actor_id: uuid.UUID,
    student_id: uuid.UUID,
    action: Action,
) -> Any:
    async with committed_db.session() as session:
        actor = await session.get(User, actor_id)
        assert actor is not None
        await barrier.wait()  # both transactions are open before either locks the student
        return await action(session, actor, student_id)


async def _counts(committed_db: CommittedDb, student_id: uuid.UUID) -> tuple[Any, int, int]:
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


def _split(results: list[Any]) -> tuple[list[Any], list[ApiError]]:
    wins = [r for r in results if not isinstance(r, BaseException)]
    losses = [r for r in results if isinstance(r, ApiError)]
    assert len(wins) + len(losses) == len(results), results
    return wins, losses


async def test_two_staff_rejecting_one_student_at_once_reject_once(
    committed_db: CommittedDb,
) -> None:
    first, second, student_id = await _setup(committed_db)
    barrier = asyncio.Barrier(2)

    results = await run_concurrently(
        _as(committed_db, barrier, first, student_id, _reject),
        _as(committed_db, barrier, second, student_id, _reject),
    )

    wins, losses = _split(results)
    assert len(wins) == 1
    assert [(e.status_code, e.error_code) for e in losses] == [(409, "INVALID_STATUS_TRANSITION")]
    student, audits, emails = await _counts(committed_db, student_id)
    assert student.verification_status == VerificationStatus.REVOKED
    assert (audits, emails) == (1, 1)


@pytest.mark.parametrize("order", ["approve_first", "reject_first"])
async def test_an_approval_racing_a_rejection_leaves_one_consistent_outcome(
    committed_db: CommittedDb, order: str
) -> None:
    first, second, student_id = await _setup(committed_db)
    barrier = asyncio.Barrier(2)
    actions: list[Action] = [_approve, _reject]
    if order == "reject_first":
        actions.reverse()

    results = await run_concurrently(
        _as(committed_db, barrier, first, student_id, actions[0]),
        _as(committed_db, barrier, second, student_id, actions[1]),
    )

    wins, losses = _split(results)
    assert len(wins) == 1
    assert [(e.status_code, e.error_code) for e in losses] == [(409, "INVALID_STATUS_TRANSITION")]
    winner = wins[0].verification_status
    student, audits, emails = await _counts(committed_db, student_id)
    assert student.verification_status == winner
    assert (audits, emails) == (1, 1)
    if winner == VerificationStatus.APPROVED:
        assert (student.rejection_code, student.rejected_at) == (None, None)
        assert student.verified_until is not None
    else:
        assert winner == VerificationStatus.REVOKED
        assert (student.approved_at, student.verified_until) == (None, None)


async def test_without_expected_status_a_second_rejection_is_still_refused(
    committed_db: CommittedDb,
) -> None:
    first, second, student_id = await _setup(committed_db)
    barrier = asyncio.Barrier(2)

    async def reject_blind(session: AsyncSession, actor: User, target: uuid.UUID) -> Any:
        return await admin_users_service.reject_student(
            session,
            actor=actor,
            user_id=target,
            reason_code=RejectionCode.NOT_AU_ID,
            reason="This isn't an AU ID card.",
        )

    results = await run_concurrently(
        _as(committed_db, barrier, first, student_id, reject_blind),
        _as(committed_db, barrier, second, student_id, reject_blind),
    )

    wins, losses = _split(results)
    assert len(wins) == 1
    assert [(e.status_code, e.error_code) for e in losses] == [(409, "INVALID_STATUS_TRANSITION")]
    _, audits, emails = await _counts(committed_db, student_id)
    assert (audits, emails) == (1, 1)


async def test_photos_sent_while_a_rejection_waits_for_the_row_are_never_rejected(
    committed_db: CommittedDb,
) -> None:
    first, _, student_id = await _setup(committed_db)
    async with committed_db.session() as upload, committed_db.session() as review:
        actor = await review.get(User, first)
        assert actor is not None
        # The re-upload holds the student's row (as services.onboarding does) and is not yet
        # committed when the rejection of the old photos arrives.
        student = await users_repo.get_student_for_no_key_update(upload, student_id)
        assert student is not None and student.id_card_uploaded_at is not None
        seen = student.id_card_uploaded_at
        student.id_card_uploaded_at = seen + timedelta(minutes=1)
        await upload.flush()
        rejection = asyncio.create_task(
            admin_users_service.reject_student(
                review,
                actor=actor,
                user_id=student_id,
                reason="Retake the photo.",
                expected_status=PENDING,
                expected_id_card_uploaded_at=seen,
                allow_reupload=False,
            )
        )
        await asyncio.sleep(0.5)
        assert not rejection.done()
        await upload.commit()
        with pytest.raises(ApiError) as refused:
            await rejection

    assert (refused.value.status_code, refused.value.error_code) == (409, "ID_PHOTOS_CHANGED")
    fresh, audits, emails = await _counts(committed_db, student_id)
    assert fresh.verification_status == VerificationStatus.PENDING
    assert (fresh.allow_reupload, fresh.rejected_at, audits, emails) == (True, None, 0, 0)
