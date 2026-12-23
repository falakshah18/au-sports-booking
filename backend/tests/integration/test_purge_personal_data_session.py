"""After the retention job (#151, G29): the deleted account is gone for its owner and for staff.

A session cookie issued before the deletion stops working, signing in again with the same Google
account creates a fresh account, an upload that was in flight is refused, and staff no longer
see the anonymised row in the student lists. Each test runs in the rolled-back ``db_session``.
"""

from datetime import date, timedelta
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, today_ist
from app.models import User
from app.models.enums import Role, VerificationStatus
from app.models.user import tombstone_email
from app.repositories import users as users_repo
from app.repositories.users import StudentListStatus
from app.services import onboarding as onboarding_service
from app.services.auth import sign_in_with_google
from app.services.personal_data_retention import purge_expired_personal_data
from app.services.verification import add_months
from tests import imaging
from tests.conftest import ClientAs
from tests.factories import make_student
from tests.fake_google import FakeGoogleVerifier, au_identity

pytestmark = pytest.mark.db

ME = "/api/v1/me"


@pytest.fixture(autouse=True)
async def _default_settings(db_session: AsyncSession) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))


async def _deleted_student(db_session: AsyncSession, tmp_path: Path, **fields: Any) -> User:
    """An expired student whose access ended 8 months ago, after the job ran today.

    Returns the copy loaded before the job (detached, as a request's own session would hold it).
    """
    today = today_ist()
    student = await make_student(
        db_session,
        status=VerificationStatus.EXPIRED,
        verified_until=add_months(today, -8),
        **fields,
    )
    db_session.expunge(student)
    stats = await purge_expired_personal_data(db_session, today, storage_root=tmp_path)
    assert stats["users"] == 1
    return student


async def test_a_session_from_before_the_deletion_ends(
    db_session: AsyncSession, client_as: ClientAs, tmp_path: Path
) -> None:
    student = await make_student(
        db_session,
        status=VerificationStatus.EXPIRED,
        verified_until=add_months(today_ist(), -8),
    )
    db_session.expunge(student)
    client = client_as(student)  # signed in before the job ran
    assert (await client.get(ME)).status_code == 200

    await purge_expired_personal_data(db_session, today_ist(), storage_root=tmp_path)
    resp = await client.get(ME)

    assert resp.status_code == 401
    assert resp.json() == {
        "error_code": "UNAUTHENTICATED",
        "message": "Your session has ended. Please sign in again.",
    }
    cleared = [h for h in resp.headers.get_list("set-cookie") if h.startswith("__session=")]
    assert cleared and "max-age=0" in cleared[0].lower()


async def test_signing_in_again_creates_a_fresh_account(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    student = await _deleted_student(db_session, tmp_path)
    old_email = student.email

    verifier = FakeGoogleVerifier(au_identity(email=old_email.upper(), name="Back Again"))
    fresh = await sign_in_with_google(db_session, verifier, "token")

    assert fresh.id != student.id
    assert (fresh.email, fresh.full_name) == (old_email, "Back Again")
    assert (fresh.role, fresh.verification_status) == (Role.STUDENT, VerificationStatus.PENDING)
    assert fresh.program_id is None and fresh.id_card_front_path is None
    assert fresh.verified_until is None
    tombstone = await db_session.get_one(User, student.id, populate_existing=True)
    assert tombstone.email == tombstone_email(student.id) and tombstone.full_name is None
    count = await db_session.scalar(
        select(func.count()).select_from(User).where(User.email == old_email)
    )
    assert count == 1


async def test_an_upload_in_flight_when_the_account_is_deleted_is_refused_without_files(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    storage = tmp_path / "id-cards"
    storage.mkdir()
    # The request loaded the student (get_current_user) before the job anonymised the row; they had
    # accepted the rules for the renewal, so only the check under the row lock can refuse.
    student = await _deleted_student(
        db_session, storage, terms_accepted_at=now_utc() + timedelta(minutes=1)
    )

    with pytest.raises(ApiError) as excinfo:
        await onboarding_service.submit_onboarding(
            db_session,
            student,
            storage_root=storage,
            consent=True,
            front=imaging.encode((640, 480), "JPEG"),
            back=imaging.encode((640, 480), "PNG"),
        )

    assert (excinfo.value.status_code, excinfo.value.error_code) == (
        401,
        ErrorCode.UNAUTHENTICATED,
    )
    assert [p for p in storage.rglob("*") if p.is_file()] == []
    row = await db_session.get_one(User, student.id, populate_existing=True)
    assert row.id_card_front_path is None


@pytest.mark.parametrize("status", list(StudentListStatus))
async def test_staff_no_longer_see_the_deleted_account(
    db_session: AsyncSession, tmp_path: Path, status: StudentListStatus
) -> None:
    student = await _deleted_student(db_session, tmp_path)

    page = await users_repo.list_students(
        db_session, status=status, today=today_ist(), page_size=100
    )

    assert student.id not in {u.id for u in page.students}
    assert await users_repo.get_student(db_session, student.id) is None
    assert await users_repo.get_student_for_no_key_update(db_session, student.id) is None
    assert await users_repo.lock_students_for_no_key_update(db_session, [student.id]) == []


async def test_the_deleted_account_is_not_found_by_its_old_name_or_email(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    student = await _deleted_student(db_session, tmp_path, full_name="Zarina Unique")

    for q in ("Zarina", student.email, "deleted"):
        page = await users_repo.list_students(
            db_session, status=StudentListStatus.ALL, today=date(2026, 12, 14), q=q
        )
        assert page.total == 0, q
