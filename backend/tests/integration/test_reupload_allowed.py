"""Whether a rejected or stopped student may send new photos (decision H16, 14 Dec 2026).

``PATCH /admin/users/{id}/status`` with ``REVOKED`` takes ``allow_reupload``: a rejection allows a
re-upload unless staff say otherwise; stopping access refuses it unless staff allow it. The choice
is stored on the user (``users.allow_reupload``), shown on ``/me`` and the ID checks item, sent in
the email payload and the audit row, and ``POST /me/onboarding`` refuses a re-upload when it is
``false`` with a message to visit the sports office. Approving clears it again.
"""

import uuid
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.core.time import today_ist
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import VerificationStatus
from app.services import onboarding as onboarding_service
from app.services.onboarding import REUPLOAD_NOT_ALLOWED_MESSAGE
from app.services.terms import TERMS_VERSION
from tests import imaging
from tests.conftest import ClientAs, make_test_config
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
ONBOARDING = "/api/v1/me/onboarding"


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session, verification_validity_months=6)


def _status_url(user: User) -> str:
    return f"/api/v1/admin/users/{user.id}/status"


def _stored_files(root: Path) -> list[Path]:
    return sorted(p for p in root.rglob("*") if p.is_file())


async def _audit(db: AsyncSession, student: User) -> AuditLog:
    stmt = select(AuditLog).where(AuditLog.target_id == str(student.id))
    (row,) = (await db.scalars(stmt)).all()
    return row


async def _revoked_email(db: AsyncSession, student: User) -> EmailOutbox:
    stmt = select(EmailOutbox).where(
        EmailOutbox.to_email == student.email, EmailOutbox.template == "VERIFICATION_REVOKED"
    )
    (row,) = (await db.scalars(stmt)).all()
    return row


async def _upload(client_as: ClientAs, student: User) -> Any:
    return await client_as(student).post(
        ONBOARDING,
        data={
            "program_id": str(student.program_id),
            "admission_year": str(student.admission_year),
            "graduation_year": str(student.graduation_year),
            "consent": "true",
            # A renewal asks for the terms again (#150); a tick sent anyway is just recorded.
            "terms_accepted": "true",
            "terms_version": TERMS_VERSION,
        },
        files={
            "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
            "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
        },
    )


async def _revoke(client_as: ClientAs, admin: User, student: User, **extra: Any) -> dict[str, Any]:
    resp = await client_as(admin).patch(
        _status_url(student),
        json={"status": "REVOKED", "reason": "Please visit us with your ID card.", **extra},
    )
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


# --- defaults ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("status", "expected"),
    [(S.PENDING, True), (S.APPROVED, False), (S.EXPIRED, False)],
    ids=["reject-allows", "stop-access-refuses", "stop-expired-refuses"],
)
async def test_the_default_depends_on_reject_or_stop_access(
    db_session: AsyncSession, client_as: ClientAs, status: S, expected: bool
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)

    body = await _revoke(client_as, admin, student)

    assert body["rejection"]["allow_reupload"] is expected
    await db_session.refresh(student)
    assert student.allow_reupload is expected
    me = (await client_as(student).get("/api/v1/me")).json()
    assert me["rejection"]["allow_reupload"] is expected
    detail = (await client_as(admin).get(f"/api/v1/admin/users/{student.id}")).json()
    assert detail["rejection"]["allow_reupload"] is expected
    audit = await _audit(db_session, student)
    assert audit.details["allow_reupload"] is expected
    email = await _revoked_email(db_session, student)
    assert email.payload["allow_reupload"] is expected
    # #76: the email words a rejection and a stopped access differently.
    assert email.payload["kind"] == ("id_rejected" if status == S.PENDING else "access_revoked")


@pytest.mark.parametrize("status", [S.PENDING, S.APPROVED])
@pytest.mark.parametrize("choice", [True, False])
async def test_staff_can_choose_either_way(
    db_session: AsyncSession, client_as: ClientAs, status: S, choice: bool
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)

    body = await _revoke(client_as, admin, student, allow_reupload=choice)

    assert body["rejection"]["allow_reupload"] is choice
    await db_session.refresh(student)
    assert student.allow_reupload is choice


async def test_null_means_the_default(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    waiting = await make_student(db_session, status=S.PENDING)
    approved = await make_student(db_session, status=S.APPROVED)

    rejected = await _revoke(client_as, admin, waiting, allow_reupload=None)
    stopped = await _revoke(client_as, admin, approved, allow_reupload=None)

    assert rejected["rejection"]["allow_reupload"] is True
    assert stopped["rejection"]["allow_reupload"] is False


@pytest.mark.parametrize("value", ["false", "true", 0, 1, "yes", [], {}], ids=repr)
async def test_allow_reupload_must_be_a_real_boolean(
    db_session: AsyncSession, client_as: ClientAs, value: object
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(
        _status_url(student),
        json={"status": "REVOKED", "reason": "Please retake it.", "allow_reupload": value},
    )

    assert resp.status_code == 422, resp.text
    await db_session.refresh(student)
    assert student.verification_status == S.PENDING


async def test_approving_cannot_carry_allow_reupload(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "APPROVED", "allow_reupload": False}
    )

    assert resp.status_code == 422, resp.text


# --- POST /me/onboarding -----------------------------------------------------------------------


@pytest.mark.parametrize("status", [S.PENDING, S.APPROVED])
async def test_without_permission_a_re_upload_is_refused_and_nothing_is_stored(
    db_session: AsyncSession, client_as: ClientAs, storage: Path, status: S
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)
    await _revoke(client_as, admin, student, allow_reupload=False)
    await db_session.refresh(student)
    paths = (student.id_card_front_path, student.id_card_back_path, student.id_card_uploaded_at)

    resp = await _upload(client_as, student)

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    assert resp.json()["message"] == REUPLOAD_NOT_ALLOWED_MESSAGE
    assert "sports office" in REUPLOAD_NOT_ALLOWED_MESSAGE
    assert _stored_files(storage) == []
    await db_session.refresh(student)
    assert student.verification_status == S.REVOKED
    assert (
        student.id_card_front_path,
        student.id_card_back_path,
        student.id_card_uploaded_at,
    ) == paths


@pytest.mark.parametrize("status", [S.PENDING, S.APPROVED])
async def test_with_permission_the_student_goes_back_in_the_queue(
    db_session: AsyncSession, client_as: ClientAs, status: S
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)
    await _revoke(client_as, admin, student, allow_reupload=True)

    resp = await _upload(client_as, student)

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "PENDING"
    assert resp.json()["rejection"] is None


async def test_approving_clears_the_refusal(db_session: AsyncSession, client_as: ClientAs) -> None:
    """After the student visits the office, an approval (photos still on file) gives full access;
    a later expiry lets them re-check their ID as usual."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    await _revoke(client_as, admin, student)

    approve = await client_as(admin).patch(_status_url(student), json={"status": "APPROVED"})

    assert approve.status_code == 200, approve.text
    assert approve.json()["rejection"] is None
    await db_session.refresh(student)
    assert student.allow_reupload is True


async def test_an_expired_student_may_always_re_check(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The flag only matters while REVOKED: expiry is not a staff decision."""
    student = await make_student(db_session, status=S.EXPIRED, allow_reupload=False)

    resp = await _upload(client_as, student)

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "PENDING"


async def test_a_refusal_committed_meanwhile_is_seen_under_the_row_lock(
    db_session: AsyncSession, storage: Path
) -> None:
    """The upload re-checks the locked row: a stop-access committed after the request read the
    user (allowed then) still refuses it, and the new files are deleted again."""
    student = await make_student(db_session, status=S.REVOKED, allow_reupload=True)
    await db_session.execute(
        text("UPDATE users SET allow_reupload = false WHERE id = :id"), {"id": student.id}
    )
    assert student.allow_reupload is True  # the request's copy is stale

    with pytest.raises(ApiError) as excinfo:
        await onboarding_service.submit_onboarding(
            db_session,
            student,
            storage_root=storage,
            program_id=student.program_id,
            admission_year=today_ist().year - 1,
            graduation_year=today_ist().year + 3,
            consent=True,
            terms_accepted=False,
            terms_version=None,
            front=imaging.encode((32, 32), "JPEG"),
            back=imaging.encode((32, 32), "PNG"),
        )

    assert (excinfo.value.status_code, excinfo.value.error_code) == (
        400,
        ErrorCode.INVALID_ONBOARDING,
    )
    assert excinfo.value.message == REUPLOAD_NOT_ALLOWED_MESSAGE
    assert _stored_files(storage) == []


async def test_new_students_and_existing_rows_may_upload(
    db_session: AsyncSession,
) -> None:
    """The column defaults to true in the database, so nobody is locked out by the migration."""
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    await db_session.refresh(student)
    assert student.allow_reupload is True
    value = await db_session.scalar(
        text("SELECT allow_reupload FROM users WHERE id = :id"), {"id": student.id}
    )
    assert value is True


async def test_an_unknown_student_id_is_still_not_found(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)

    resp = await client_as(admin).patch(
        f"/api/v1/admin/users/{uuid.uuid4()}/status",
        json={"status": "REVOKED", "reason": "Left the university.", "allow_reupload": True},
    )

    assert resp.status_code == 404
