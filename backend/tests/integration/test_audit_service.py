"""record_audit() against PostgreSQL: one transaction with the change, immutable rows (#32)."""

from datetime import date

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import User
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.services.audit import AuditEntry, changed_fields, record_audit, record_audit_batch
from tests.integration.test_audit_logs_table import expect_append_only

pytestmark = pytest.mark.db


async def _committed_users(session: AsyncSession) -> tuple[User, User]:
    staff = User(
        email="sonia.mehta@ahduni.edu.in",
        full_name="Sonia Mehta",
        role=Role.SUPER_ADMIN,
        verification_status=VerificationStatus.APPROVED,
    )
    student = User(email="aarav@ahduni.edu.in", full_name="Aarav Patel")
    session.add_all([staff, student])
    await session.commit()
    return staff, student


EXPIRY = date(2027, 6, 30)


async def _approve(session: AsyncSession, staff: User, student: User) -> None:
    before = {"verification_status": student.verification_status}
    student.verification_status = VerificationStatus.APPROVED
    student.verified_until = EXPIRY
    old, new = changed_fields(before, {"verification_status": student.verification_status})
    await record_audit(
        session,
        actor=staff,
        action=AuditAction.ID_APPROVED,
        target_type=AuditTarget.USER,
        target_id=student.id,
        before=old,
        after=new,
    )


async def _audit_count(session: AsyncSession) -> int:
    count = (await session.execute(text("SELECT count(*) FROM audit_logs"))).scalar_one()
    return int(count)


async def test_rollback_leaves_no_audit_row(db_session: AsyncSession) -> None:
    staff, student = await _committed_users(db_session)

    await _approve(db_session, staff, student)
    assert await _audit_count(db_session) == 1
    await db_session.rollback()

    assert await _audit_count(db_session) == 0


async def test_commit_keeps_exactly_one_audit_row(db_session: AsyncSession) -> None:
    staff, student = await _committed_users(db_session)
    staff_id, student_id = staff.id, student.id

    await _approve(db_session, staff, student)
    await db_session.commit()
    await db_session.rollback()

    rows = (
        await db_session.execute(
            text("SELECT actor_id, action_type, target_type, target_id, details FROM audit_logs")
        )
    ).all()
    assert [tuple(row) for row in rows] == [
        (
            staff_id,
            "ID_APPROVED",
            "user",
            str(student_id),
            {
                "before": {"verification_status": "PENDING"},
                "after": {"verification_status": "APPROVED"},
            },
        )
    ]


async def test_a_system_action_is_stored_with_a_null_actor(db_session: AsyncSession) -> None:
    _, student = await _committed_users(db_session)

    row = await record_audit(
        db_session,
        actor=None,
        action=AuditAction.SUPER_ADMIN_GRANTED_CLI,
        target_type=AuditTarget.USER,
        target_id=student.id,
        after={"role": Role.SUPER_ADMIN},
    )

    assert row.actor_id is None
    stored = (
        await db_session.execute(
            text("SELECT actor_id FROM audit_logs WHERE id = :id"), {"id": row.id}
        )
    ).scalar_one()
    assert stored is None


async def test_a_batch_shares_one_batch_id_in_the_database(db_session: AsyncSession) -> None:
    staff, student = await _committed_users(db_session)

    await record_audit_batch(
        db_session,
        actor=staff,
        action=AuditAction.ID_BULK_APPROVED,
        target_type=AuditTarget.USER,
        entries=[AuditEntry(student.id), AuditEntry(staff.id)],
    )

    counts = (
        await db_session.execute(
            text(
                "SELECT count(*), count(DISTINCT details->>'batch_id') FROM audit_logs "
                "WHERE details->>'batch_id' IS NOT NULL"
            )
        )
    ).one()
    assert tuple(counts) == (2, 1)


async def test_update_and_delete_of_a_service_written_row_raise(db_session: AsyncSession) -> None:
    staff, student = await _committed_users(db_session)
    await _approve(db_session, staff, student)
    await db_session.commit()

    async with expect_append_only(db_session):
        await db_session.execute(text("UPDATE audit_logs SET target_id = 'x'"))
    async with expect_append_only(db_session):
        await db_session.execute(text("DELETE FROM audit_logs"))
