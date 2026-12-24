"""DELETE /api/v1/admin/users/{id}/id-card against PostgreSQL and a temporary storage (#44)."""

import logging
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST, now_utc
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import (
    AuditAction,
    BookingStatus,
    EmailTemplate,
    RejectionCode,
    Role,
    VerificationStatus,
)
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.render import render
from app.services.notifications import CancellationCause
from app.storage.id_cards import new_relative_path, write_id_card, write_new_file
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, make_test_config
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


async def test_a_student_may_not_delete(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    resp = await client_as(await make_student(db_session)).delete(url(student.id))
    assert resp.status_code == 403
    assert resp.json()["error_code"] == "FORBIDDEN"
    assert (storage / front).exists()


@pytest.mark.parametrize("role", [Role.ADMIN, Role.SUPER_ADMIN])
async def test_both_staff_roles_may_delete(
    db_session: AsyncSession, client_as: ClientAs, storage: Path, role: Role
) -> None:
    """Both staff roles hold ``DELETE_ID_PHOTOS`` (sports office, 14 Dec 2026)."""
    student, front, _ = await student_with_files(db_session, storage)

    resp = await client_as(await make_staff(db_session, role=role)).delete(url(student.id))

    assert resp.status_code == 204
    assert not (storage / front).exists()


async def test_missing_targets_and_second_call_are_404(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    student, _, _ = await student_with_files(db_session, storage)
    no_photos = await make_student(db_session, with_id_card=False)
    other_staff = await make_staff(db_session, role=Role.ADMIN)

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


# --- Attacks (audit of #214): kept as regression tests ------------------------------------------


async def test_only_future_and_in_progress_confirmed_bookings_are_cancelled_in_one_email(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, _, _ = await student_with_files(db_session, storage)
    other = await make_student(db_session)
    court = await make_venue(db_session, capacity=4)
    now = now_utc()
    in_progress = await make_booking(
        db_session, student, court, now - timedelta(minutes=10), end=now + timedelta(minutes=50)
    )
    later = await make_booking(db_session, student, court, now + timedelta(days=3))
    soon = await make_booking(db_session, student, court, now + timedelta(days=1))
    past = await make_booking(db_session, student, court, now - timedelta(days=1))
    ended_now = await make_booking(
        db_session, student, court, now - timedelta(hours=2), end=now - timedelta(seconds=1)
    )
    by_staff = await make_booking(
        db_session,
        student,
        court,
        now - timedelta(minutes=10),
        end=now + timedelta(minutes=50),
        status=BookingStatus.CANCELLED_BY_ADMIN,
    )
    self_cancelled = await make_booking(
        db_session,
        student,
        court,
        now + timedelta(days=2),
        status=BookingStatus.CANCELLED_BY_USER,
    )
    others = await make_booking(db_session, other, court, now + timedelta(days=1))
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    assert (await client_as(admin).delete(url(student.id))).status_code == 204

    for booking in (in_progress, later, soon, past, ended_now, by_staff, self_cancelled, others):
        await db_session.refresh(booking)
    cancelled = sorted((in_progress, later, soon), key=lambda b: b.id)
    assert all(b.status == BookingStatus.CANCELLED_BY_ADMIN for b in cancelled)
    assert past.status == ended_now.status == others.status == BookingStatus.CONFIRMED
    assert by_staff.status == BookingStatus.CANCELLED_BY_ADMIN  # not touched again
    assert self_cancelled.status == BookingStatus.CANCELLED_BY_USER
    [audit] = await audits(db_session, student)
    assert audit.details["cancelled_booking_ids"] == [str(b.id) for b in cancelled]
    [mail] = await emails(db_session, student)
    assert [item["booking_id"] for item in mail.payload["bookings"]] == [
        str(b.id) for b in (in_progress, soon, later)
    ]
    assert await emails(db_session, other) == []
    rendered = render(mail.template, mail.payload)
    assert "Your ID photos were deleted, so these bookings were cancelled:" in rendered.text
    assert "Your ID photos were deleted at your request." in rendered.text
    assert "daily limit" not in rendered.text  # they cannot book again until re-approved


async def test_files_of_another_student_in_the_same_folder_are_left_alone(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    # A neighbour whose photos share the folder of the deleted front photo.
    folder = front.split("/")[0]
    neighbour_front = f"{folder}/{new_relative_path().split('/')[1]}"
    neighbour_back = f"{folder}/{new_relative_path().split('/')[1]}"
    write_new_file(neighbour_front, storage, b"neighbour")
    write_new_file(neighbour_back, storage, b"neighbour back")
    neighbour = await make_student(
        db_session, id_card_front_path=neighbour_front, id_card_back_path=neighbour_back
    )
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    assert (await client_as(admin).delete(url(student.id))).status_code == 204

    assert (storage / neighbour_front).read_bytes() == b"neighbour"
    assert not (storage / front).exists()
    await db_session.refresh(neighbour)
    assert neighbour.id_card_front_path == neighbour_front


async def test_the_emptied_folders_are_removed(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, back = await student_with_files(db_session, storage)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    assert (await client_as(admin).delete(url(student.id))).status_code == 204

    assert not (storage / front).parent.exists()
    assert not (storage / back).parent.exists()


async def test_a_file_already_gone_is_not_an_error(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    (storage / front).unlink()
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    with caplog.at_level(logging.WARNING):
        resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
    await db_session.refresh(student)
    assert student.id_card_front_path is None


@pytest.mark.parametrize(
    ("moment", "reset"),
    [
        # verified_until is still valid on its own date: the approval is live, so it is reset.
        ("2026-12-11T23:59:59+05:30", True),
        # From IST midnight it is EXPIRED (even before the nightly sweep): status is kept.
        ("2026-12-12T00:00:00+05:30", False),
    ],
)
async def test_a_lapsed_approval_counts_as_expired_from_ist_midnight(
    db_session: AsyncSession,
    client_as: ClientAs,
    storage: Path,
    frozen_time: FreezeTime,
    moment: str,
    reset: bool,
) -> None:
    frozen_time(moment)
    until = datetime(2026, 12, 11, tzinfo=IST).date()
    student, _, _ = await student_with_files(
        db_session, storage, status=VerificationStatus.APPROVED, verified_until=until
    )
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    assert (await client_as(admin).delete(url(student.id))).status_code == 204

    await db_session.refresh(student)
    [audit] = await audits(db_session, student)
    me = (await client_as(student).get("/api/v1/me")).json()
    assert me["onboarding_complete"] is False
    if reset:
        assert student.verification_status == VerificationStatus.PENDING
        assert student.verified_until is None
        assert audit.details["before"]["verification_status"] == "APPROVED"
        assert audit.details["after"]["verification_status"] == "PENDING"
        assert me["verification_status"] == "PENDING"
    else:
        assert student.verified_until == until
        assert audit.details["before"]["verification_status"] == "EXPIRED"
        assert audit.details["after"]["verification_status"] == "EXPIRED"
        assert me["verification_status"] == "EXPIRED"


async def test_the_response_is_an_empty_204_that_is_not_cached(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, _, _ = await student_with_files(db_session, storage)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204
    assert resp.content == b""
    assert resp.headers["Cache-Control"] == "no-store"


async def test_a_delete_without_the_csrf_header_is_refused_and_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    client = client_as(admin)
    del client.headers["X-CSRF-Token"]

    resp = await client.delete(url(student.id))

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "CSRF_FAILED"
    assert (storage / front).exists()
    await db_session.refresh(student)
    assert student.id_card_front_path == front
    assert await audits(db_session, student) == []


async def test_signed_out_and_malformed_ids_never_delete(
    db_session: AsyncSession, client: Any, client_as: ClientAs, storage: Path
) -> None:
    student, front, _ = await student_with_files(db_session, storage)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    # Signed out: refused (the CSRF check, which needs an Origin, runs before authentication).
    assert (await client.delete(url(student.id))).status_code in (401, 403)
    assert (storage / front).exists()
    for bad in ("not-a-uuid", "1", "%00", f"{student.id}x", "..%2F..%2Fetc"):
        resp = await client_as(admin).delete(f"/api/v1/admin/users/{bad}/id-card")
        assert resp.status_code in (404, 422), (bad, resp.status_code)
    # Upper-case UUID text is the same student.
    resp = await client_as(admin).delete(url(str(student.id).upper()))
    assert resp.status_code == 204
    assert not (storage / front).exists()


async def test_a_promoted_staff_member_with_old_photos_is_404_and_keeps_them(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    front = write_id_card(imaging.encode((64, 48), "WEBP"), storage)
    back = write_id_card(imaging.encode((48, 64), "WEBP"), storage)
    staff = await make_staff(
        db_session,
        role=Role.ADMIN,
        id_card_front_path=front,
        id_card_back_path=back,
        id_card_consent_at=now_utc(),
    )
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)

    assert (await client_as(admin).delete(url(staff.id))).status_code == 404
    assert (storage / front).exists()


async def test_after_deletion_the_student_cannot_book_or_be_approved(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    student, _, _ = await student_with_files(db_session, storage)
    court = await make_venue(db_session)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    assert (await client_as(admin).delete(url(student.id))).status_code == 204

    start = (
        (now_utc() + timedelta(days=1))
        .astimezone(IST)
        .replace(hour=10, minute=0, second=0, microsecond=0)
    )
    booked = await client_as(student).post(
        "/api/v1/bookings",
        json={
            "venue_id": court.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
            "companions": 0,
        },
    )
    assert booked.status_code == 403, booked.text
    approve = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )
    assert approve.status_code in (400, 409), approve.text
    await db_session.refresh(student)
    assert student.verification_status == VerificationStatus.PENDING


async def test_deleting_the_photos_of_a_student_told_to_visit_the_office_lets_them_resend(
    db_session: AsyncSession, client_as: ClientAs, storage: Path
) -> None:
    """H16 dead end: a REVOKED student with ``allow_reupload`` false and no photos could neither
    be approved (no photos) nor re-upload; deleting the photos resets ``allow_reupload``."""
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    student, _, _ = await student_with_files(
        db_session,
        storage,
        status=VerificationStatus.REVOKED,
        rejection_code=RejectionCode.OTHER,
        rejection_message="Please visit the sports office.",
        allow_reupload=False,
    )

    resp = await client_as(admin).delete(url(student.id))

    assert resp.status_code == 204, resp.text
    await db_session.refresh(student)
    assert student.verification_status == VerificationStatus.REVOKED
    assert student.allow_reupload is True
    me = (await client_as(student).get("/api/v1/me")).json()
    assert me["rejection"]["allow_reupload"] is True
