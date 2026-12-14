"""#42 decisions of 13-14 Dec 2026 on PATCH /admin/users/{id}/verification and stop access.

* The graduation year (#155) is correctable too, and stays from the admission year to this IST
  year + 10: a bad combination is ``400 INVALID_ONBOARDING``, never the 500 of the database CHECK
  ``ck_users_graduation_after_admission``. Correcting any year never moves ``verified_until``
  (ADR-012).
* Stopping access always needs a typed reason (R1): a ``reason_code`` alone, whose default text
  talks about photos, is refused with ``422``.
"""

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import today_ist
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import VerificationStatus
from app.services.onboarding import GRADUATION_YEAR_MAX_AHEAD_YEARS
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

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


async def _years_unchanged(db: AsyncSession, student: User) -> None:
    before = (
        student.verification_status,
        student.verified_until,
        student.admission_year,
        student.graduation_year,
    )
    await db.refresh(student)
    after = (
        student.verification_status,
        student.verified_until,
        student.admission_year,
        student.graduation_year,
    )
    assert after == before
    assert await _audits(db, student) == []
    assert await _emails(db, student) == []


# --- graduation year ---------------------------------------------------------------------------


async def test_the_graduation_year_can_be_corrected_and_never_moves_the_expiry(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    this_year = today_ist().year
    until = today_ist() + timedelta(days=90)
    student = await make_student(
        db_session,
        status=S.APPROVED,
        verified_until=until,
        admission_year=this_year - 1,
        graduation_year=this_year + 3,
    )

    resp = await client_as(admin).patch(
        _verification(student), json={"graduation_year": this_year + 4}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["graduation_year"] == this_year + 4
    assert resp.json()["verified_until"] == until.isoformat()
    await db_session.refresh(student)
    assert (student.graduation_year, student.verified_until) == (this_year + 4, until)
    (audit,) = await _audits(db_session, student)
    assert audit.action_type == "VERIFICATION_UPDATED"
    assert audit.details["before"] == {"graduation_year": this_year + 3}
    assert audit.details["after"] == {"graduation_year": this_year + 4}


async def test_both_years_can_move_together(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    this_year = today_ist().year
    student = await make_student(
        db_session, status=S.PENDING, admission_year=this_year - 4, graduation_year=this_year - 2
    )

    resp = await client_as(admin).patch(
        _verification(student),
        json={"admission_year": this_year, "graduation_year": this_year + 4},
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert (student.admission_year, student.graduation_year) == (this_year, this_year + 4)
    (audit,) = await _audits(db_session, student)
    assert audit.details["before"] == {
        "admission_year": this_year - 4,
        "graduation_year": this_year - 2,
    }


async def test_the_same_year_for_both_is_allowed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    year = today_ist().year - 1
    student = await make_student(db_session, admission_year=year, graduation_year=year + 4)

    resp = await client_as(admin).patch(_verification(student), json={"graduation_year": year})

    assert resp.status_code == 200, resp.text
    assert resp.json()["graduation_year"] == year


@pytest.mark.parametrize(
    "body",
    [
        pytest.param({"graduation_year": -1}, id="before-admission"),
        pytest.param({"graduation_year": +GRADUATION_YEAR_MAX_AHEAD_YEARS + 1}, id="too-far"),
        pytest.param({"graduation_year": 70_000}, id="beyond-smallint"),
        pytest.param({"graduation_year": -70_000}, id="negative-beyond-smallint"),
        # The stored graduation year (admission + 4) would fall before the new admission year.
        pytest.param({"admission_year": +5}, id="admission-past-stored-graduation"),
        pytest.param(
            {"admission_year": 0, "graduation_year": -1}, id="both-given-graduation-first"
        ),
    ],
)
async def test_a_graduation_year_outside_its_range_is_invalid_onboarding_not_a_500(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, int]
) -> None:
    """Offsets: graduation from this IST year, admission from the student's admission year."""
    admin = await make_staff(db_session)
    this_year = today_ist().year
    admission = this_year - 5
    student = await make_student(
        db_session, status=S.APPROVED, admission_year=admission, graduation_year=admission + 4
    )
    payload: dict[str, Any] = {}
    if "admission_year" in body:
        payload["admission_year"] = admission + body["admission_year"]
    if "graduation_year" in body:
        offset = body["graduation_year"]
        if abs(offset) > 1000:
            payload["graduation_year"] = offset
        elif offset > 0:
            payload["graduation_year"] = this_year + offset
        else:
            base = payload.get("admission_year", admission)
            payload["graduation_year"] = base + offset

    resp = await client_as(admin).patch(_verification(student), json=payload)

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    assert "graduation year" in resp.json()["message"]
    await _years_unchanged(db_session, student)


async def test_a_student_who_onboarded_before_the_graduation_year_keeps_none_until_given(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    this_year = today_ist().year
    student = await make_student(db_session, admission_year=this_year - 2, graduation_year=None)

    year_only = await client_as(admin).patch(
        _verification(student), json={"admission_year": this_year - 1}
    )
    await db_session.refresh(student)
    after_year = student.graduation_year
    graduation = await client_as(admin).patch(
        _verification(student), json={"graduation_year": this_year + 2}
    )

    assert year_only.status_code == 200, year_only.text
    assert after_year is None
    assert graduation.status_code == 200, graduation.text
    await db_session.refresh(student)
    assert student.graduation_year == this_year + 2


@pytest.mark.parametrize("value", ["2030", True, 2030.5, [2030], {"year": 2030}], ids=repr)
async def test_a_graduation_year_that_is_not_a_whole_number_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, value: object
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)

    resp = await client_as(admin).patch(_verification(student), json={"graduation_year": value})

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await _years_unchanged(db_session, student)


async def test_a_graduation_year_needs_the_rest_of_the_details(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """A student who has not onboarded has no programme or admission year to check it against."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)

    resp = await client_as(admin).patch(
        _verification(student), json={"graduation_year": today_ist().year + 2}
    )

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    await _years_unchanged(db_session, student)


async def test_an_unchanged_value_writes_no_audit_row(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)

    resp = await client_as(admin).patch(
        _verification(student),
        json={
            "program_id": student.program_id,
            "admission_year": student.admission_year,
            "graduation_year": student.graduation_year,
        },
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
    today: date = today_ist()

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": today.isoformat()}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "APPROVED"
    assert resp.json()["verified_until"] == today.isoformat()
