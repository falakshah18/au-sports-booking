"""#42 decisions of 13-14 Dec 2026 on PATCH /admin/users/{id}/verification and stop access.

* The graduation year (#155) and the other corrections went with migration 0025 (sports office,
  14 Dec 2026): ``verified_until`` is the only field of the body.
* Stopping access always needs a typed reason (R1): a ``reason_code`` alone, whose default text
  talks about photos, is refused with ``422``.
"""

import uuid
from datetime import date

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import today_ist
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import VerificationStatus
from tests.conftest import ClientAs
from tests.factories import accept_current_terms, make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus


def _verification(user: User | uuid.UUID) -> str:
    user_id = user.id if isinstance(user, User) else user
    return f"/api/v1/admin/users/{user_id}/verification"


def _status_url(user: User) -> str:
    return f"/api/v1/admin/users/{user.id}/status"


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session, verification_validity_months=6)


async def _audits(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.target_id == str(student.id))
    return list((await db.scalars(stmt)).all())


async def _emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


async def test_the_graduation_year_is_no_longer_correctable(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The graduation year (#155) is not collected since migration 0025: the body takes only
    ``verified_until``, so a graduation year, alone or with a date, is a ``422`` and changes
    nothing (the old column is kept, unwritten)."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    before = (student.verification_status, student.verified_until, student.graduation_year)

    for body in (
        {"graduation_year": today_ist().year + 3},
        {"graduation_year": today_ist().year + 3, "verified_until": "2027-03-01"},
    ):
        resp = await client_as(admin).patch(_verification(student), json=body)

        assert resp.status_code == 422, resp.text
        assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await db_session.refresh(student)
    assert (student.verification_status, student.verified_until, student.graduation_year) == before
    assert await _audits(db_session, student) == []
    assert await _emails(db_session, student) == []


async def test_an_unchanged_date_writes_no_audit_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    assert student.verified_until is not None

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": student.verified_until.isoformat()}
    )

    assert resp.status_code == 200, resp.text
    assert await _audits(db_session, student) == []


# --- stop access needs a typed reason (R1) ----------------------------------------------------


@pytest.mark.parametrize("status", [S.APPROVED, S.EXPIRED])
async def test_stopping_access_with_only_a_reason_code_is_refused(
    db_session: AsyncSession, client_as: ClientAs, status: S
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "REVOKED", "reason_code": "NAME_MISMATCH"}
    )

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await db_session.refresh(student)
    assert student.verification_status == status
    assert student.rejection_message is None
    assert await _audits(db_session, student) == []
    assert await _emails(db_session, student) == []


@pytest.mark.parametrize("reason", ["", "    ", "Left", "​​​​​", "x" * 301], ids=repr)
async def test_a_stop_access_reason_follows_the_reject_rule(
    db_session: AsyncSession, client_as: ClientAs, reason: str
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "REVOKED", "reason": reason}
    )

    assert resp.status_code == 422, resp.text
    await db_session.refresh(student)
    assert student.verification_status == S.APPROVED


async def test_rejecting_a_waiting_student_with_only_a_code_is_refused_too(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """R1 at the API: a typed reason for every code, rejection or stop access alike."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "REVOKED", "reason_code": "PHOTO_UNCLEAR"}
    )

    assert resp.status_code == 422, resp.text
    await db_session.refresh(student)
    assert student.verification_status == S.PENDING


async def test_an_expired_student_given_a_date_today_is_approved_until_today(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Both ends of the typed range are allowed: today is the last day they can book."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.EXPIRED)
    await accept_current_terms(client_as(student))  # the renewal starts with the rules (ADR-014)
    today: date = today_ist()

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": today.isoformat()}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "APPROVED"
    assert resp.json()["verified_until"] == today.isoformat()
