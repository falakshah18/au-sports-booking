"""DELETE /api/v1/admin/users/{id}/id-card against PostgreSQL and a temporary storage (#44)."""

import logging
import uuid
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import now_utc
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import (
    AuditAction,
    BookingStatus,
    EmailTemplate,
    Role,
    VerificationStatus,
)
from app.services.notifications import CancellationCause
from app.storage.id_cards import write_id_card
from tests import imaging
from tests.conftest import ClientAs, make_test_config
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = pytest.mark.db


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


def url(user_id: uuid.UUID | str) -> str:
    return f"/api/v1/admin/users/{user_id}/id-card"


async def student_with_files(
    db: AsyncSession, storage: Path, **fields: Any
) -> tuple[User, str, str]:
    front = write_id_card(imaging.encode((64, 48), "WEBP"), storage)
    back = write_id_card(imaging.encode((48, 64), "WEBP"), storage)
    student = await make_student(db, id_card_front_path=front, id_card_back_path=back, **fields)
    return student, front, back


async def audits(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.target_id == str(student.id))
    return list((await db.scalars(stmt)).all())


async def emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


async def test_approved_student_is_reset_cancelled_and_files_removed(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, back = await student_with_files(
        db_session, storage, expiry_reminder_sent_at=now_utc()
    )
    court = await make_venue(db_session)
    booking = await make_booking(db_session, student, court, now_utc() + timedelta(days=2))
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    queue_before = await client_as(admin).get("/api/v1/admin/users?status=PENDING")

    resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204
    assert not (storage / front).exists()
    assert not (storage / back).exists()
    assert not (storage / front).parent.exists() or (storage / front).parent.is_dir()
    await db_session.refresh(student)
    await db_session.refresh(booking)
    assert student.id_card_front_path is None
    assert student.id_card_back_path is None
    assert student.id_card_uploaded_at is None
    assert student.id_card_consent_at is None
    assert student.expiry_reminder_sent_at is None
    assert student.verification_status == VerificationStatus.PENDING
    assert student.verified_until is None
    assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
    assert booking.cancellation_reason == "Your ID photos were deleted at your request."

    me = await client_as(student).get("/api/v1/me")
    assert me.json()["onboarding_complete"] is False
    queue = await client_as(admin).get("/api/v1/admin/users?status=PENDING")
    assert queue.json()["waiting_count"] == queue_before.json()["waiting_count"]
    assert all(item["id"] != str(student.id) for item in queue.json()["items"])
    for side in ("front", "back"):
        assert (await client_as(admin).get(f"{url(student.id)}/{side}")).status_code == 404

    [mail] = await emails(db_session, student)
    assert mail.template == EmailTemplate.BOOKING_CANCELLED_BY_ADMIN
    assert mail.payload["cause"] == CancellationCause.ID_PHOTOS_DELETED
    assert mail.payload["reason"] == booking.cancellation_reason

    [audit] = await audits(db_session, student)
    assert audit.action_type == AuditAction.ID_PHOTOS_DELETED.value
    assert audit.details["before"]["photos"] == "present"
    assert audit.details["before"]["verification_status"] == "APPROVED"
    assert audit.details["after"] == {
        "photos": "deleted",
        "verification_status": "PENDING",
        "verified_until": None,
    }
    assert audit.details["cancelled_booking_ids"] == [str(booking.id)]
    assert front not in str(audit.details)
    assert back not in str(audit.details)


async def test_pending_student_loses_photos_without_cancellations_or_email(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, _ = await student_with_files(
        db_session, storage, status=VerificationStatus.PENDING
    )
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204
    assert not (storage / front).exists()
    await db_session.refresh(student)
    assert student.verification_status == VerificationStatus.PENDING
    assert await emails(db_session, student) == []
    [audit] = await audits(db_session, student)
    assert audit.details["cancelled_booking_ids"] == []


@pytest.mark.parametrize("status", [VerificationStatus.REVOKED, VerificationStatus.EXPIRED])
async def test_revoked_or_expired_student_keeps_status_and_rejection(
    db_session: AsyncSession, client_as: ClientAs, storage: Path, status: VerificationStatus
) -> None:
    extra: dict[str, Any] = {}
    if status == VerificationStatus.REVOKED:
        extra = {"rejection_message": "Photo unclear", "rejected_at": now_utc()}
    student, _, _ = await student_with_files(db_session, storage, status=status, **extra)
    until = student.verified_until
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204
    await db_session.refresh(student)
    assert student.id_card_front_path is None
    assert student.verification_status == status
    assert student.verified_until == until
    if extra:
        assert student.rejection_message == "Photo unclear"
    assert await emails(db_session, student) == []
    [audit] = await audits(db_session, student)
    assert audit.details["after"]["verification_status"] == status.value


async def test_only_super_admin_may_delete(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    for role in (Role.RECEPTION_ADMIN, Role.VIEW_ONLY):
        resp = await client_as(await make_staff(db_session, role=role)).delete(url(student.id))
        assert resp.status_code == 403
        assert resp.json()["error_code"] == "FORBIDDEN_ROLE"
    resp = await client_as(await make_student(db_session)).delete(url(student.id))
    assert resp.status_code == 403
    assert resp.json()["error_code"] == "FORBIDDEN"
    assert (storage / front).exists()


async def test_missing_targets_and_second_call_are_404(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    student, _, _ = await student_with_files(db_session, storage)
    no_photos = await make_student(db_session, with_id_card=False)
    other_staff = await make_staff(db_session, role=Role.VIEW_ONLY)

    for target in (no_photos.id, other_staff.id, uuid.uuid4()):
        assert (await client_as(admin).delete(url(target))).status_code == 404
    assert (await client_as(admin).delete(url(student.id))).status_code == 204
    assert (await client_as(admin).delete(url(student.id))).status_code == 404


async def test_file_that_cannot_be_deleted_is_logged_and_does_not_fail(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    monkeypatch.setattr("app.services.id_photos.delete_id_card", lambda *_: False)

    with caplog.at_level(logging.ERROR):
        resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204
    assert (storage / front).exists()
    assert any(
        r.levelno == logging.ERROR and getattr(r, "id_card_path", None) == front
        for r in caplog.records
    )
    await db_session.refresh(student)
    assert student.id_card_front_path is None
