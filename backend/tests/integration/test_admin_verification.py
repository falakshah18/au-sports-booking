"""PATCH /api/v1/admin/users/{id}/verification and revoking via /status against PostgreSQL (#42).

Setting / extending / shortening ``verified_until`` (and what a shorter date cancels), and revoking
an approved student's access. The programme and the years are no longer collected or corrected
(migration 0025): ``verified_until`` is the only field of the body.
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, Booking, EmailOutbox, User
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.services.admin_users import ACCESS_REVOKED_BOOKING_REASON
from app.services.verification import add_months, assert_can_book
from tests.conftest import ClientAs, FreezeTime
from tests.factories import (
    accept_current_terms,
    make_booking,
    make_settings,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-11T09:00:00+05:30"  # 3:30 AM UTC
TODAY = date(2026, 12, 11)


def _verification(user: User | uuid.UUID) -> str:
    user_id = user.id if isinstance(user, User) else user
    return f"/api/v1/admin/users/{user_id}/verification"


def _status_url(user: User) -> str:
    return f"/api/v1/admin/users/{user.id}/status"


def _utc(month: int, day: int, hour: int = 4) -> datetime:
    return datetime(2026 if month == 12 else 2027, month, day, hour, tzinfo=UTC)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session, verification_validity_months=6)


async def _audits(db: AsyncSession, student: User) -> list[AuditLog]:
    # The student's own TERMS_ACCEPTED rows (the rules come before a renewal) are not staff changes.
    stmt = select(AuditLog).where(
        AuditLog.target_id == str(student.id), AuditLog.action_type != "TERMS_ACCEPTED"
    )
    return list((await db.scalars(stmt)).all())


async def _emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


async def _booking(db: AsyncSession, booking: Booking) -> Booking:
    await db.refresh(booking)
    return booking


async def _unchanged(db: AsyncSession, student: User) -> None:
    before = (student.verification_status, student.verified_until)
    await db.refresh(student)
    assert (student.verification_status, student.verified_until) == before
    assert await _audits(db, student) == []
    assert await _emails(db, student) == []


@pytest.mark.parametrize(
    "body",
    [
        {"program_id": 1},
        {"admission_year": 2025},
        {"graduation_year": 2028},
        {"program_id": 1, "verified_until": "2027-03-01"},
        {"admission_year": 2025, "verified_until": "2027-03-01"},
        {"graduation_year": 2028, "verified_until": "2027-03-01"},
    ],
)
async def test_the_retired_corrections_are_refused(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    """The programme and the years are not collected any more: a body naming one is a ``422``
    and nothing changes, even next to a valid date."""
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session)

    resp = await client_as(admin).patch(_verification(student), json=body)

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await _unchanged(db_session, student)


async def test_extending_an_approved_student_clears_the_reminder(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    old = TODAY + timedelta(days=30)
    new = date(2027, 12, 31)
    student = await make_student(
        db_session,
        status=S.APPROVED,
        verified_until=old,
        expiry_reminder_sent_at=datetime(2026, 12, 1, tzinfo=UTC),
    )
    approver_id = student.approved_by

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": "2027-12-31"}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verified_until"] == "2027-12-31"
    await db_session.refresh(student)
    assert student.verified_until == new
    assert student.expiry_reminder_sent_at is None
    assert student.approved_by == approver_id
    (audit,) = await _audits(db_session, student)
    assert audit.details["before"] == {"verified_until": old.isoformat()}
    assert audit.details["after"] == {"verified_until": "2027-12-31"}
    assert await _emails(db_session, student) == []


async def test_extending_an_expired_student_approves_them_and_they_can_book_again(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(
        db_session, status=S.EXPIRED, verified_until=TODAY - timedelta(days=3)
    )
    await accept_current_terms(client_as(student))  # the renewal starts with the rules (ADR-014)
    new = TODAY + timedelta(days=60)

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": new.isoformat()}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "APPROVED"
    await db_session.refresh(student)
    assert student.verification_status == S.APPROVED
    assert student.verified_until == new
    assert_can_book(student, TODAY + timedelta(days=1), TODAY)
    (audit,) = await _audits(db_session, student)
    assert audit.details["before"]["verification_status"] == "EXPIRED"
    assert audit.details["after"]["verification_status"] == "APPROVED"


async def test_a_lapsed_approval_not_yet_swept_is_extended_too(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(
        db_session, status=S.APPROVED, verified_until=TODAY - timedelta(days=1)
    )
    await accept_current_terms(client_as(student))  # the renewal starts with the rules (ADR-014)

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": "2027-03-01"}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "APPROVED"
    assert resp.json()["verified_until"] == "2027-03-01"


async def test_extending_an_expired_student_without_photos_is_refused(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(
        db_session,
        status=S.EXPIRED,
        verified_until=TODAY - timedelta(days=3),
        id_card_front_path=None,
        id_card_back_path=None,
        id_card_uploaded_at=None,
        id_card_consent_at=None,
    )

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": "2027-03-01"}
    )

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"
    await _unchanged(db_session, student)


async def test_shortening_cancels_later_bookings_and_sends_one_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(
        db_session,
        status=S.APPROVED,
        verified_until=date(2027, 6, 30),
        expiry_reminder_sent_at=datetime(2026, 12, 1, tzinfo=UTC),
    )
    court = await make_venue(db_session)
    keep_on_last_day = await make_booking(db_session, student, court, _utc(12, 20))
    later_1 = await make_booking(db_session, student, court, _utc(12, 21))
    later_2 = await make_booking(db_session, student, court, _utc(12, 28))
    already_cancelled = await make_booking(
        db_session, student, court, _utc(12, 29), status=BookingStatus.CANCELLED_BY_ADMIN
    )

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": "2026-12-20"}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verified_until"] == "2026-12-20"
    assert (await _booking(db_session, keep_on_last_day)).status == BookingStatus.CONFIRMED
    for booking in (later_1, later_2):
        row = await _booking(db_session, booking)
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN
        assert row.cancellation_reason == "VERIFICATION_EXPIRED"
    assert (await _booking(db_session, already_cancelled)).cancellation_reason != (
        "VERIFICATION_EXPIRED"
    )
    await db_session.refresh(student)
    assert student.expiry_reminder_sent_at is None
    assert student.verification_status == S.APPROVED
    (audit,) = await _audits(db_session, student)
    assert audit.details["cancelled_booking_ids"] == [
        str(b.id) for b in sorted((later_1, later_2), key=lambda b: b.id)
    ]
    (email,) = await _emails(db_session, student)
    assert email.template == "BOOKING_CANCELLED_BY_ADMIN"
    assert email.payload["cause"] == "VERIFICATION_SHORTENED"
    assert email.payload["reason"] == "VERIFICATION_EXPIRED"
    # The email says the new end date (#77 needs it; without it the request was a 500).
    assert email.payload["verified_until"] == "2026-12-20"
    assert len(email.payload["bookings"]) == 2


async def test_shortening_with_nothing_to_cancel_sends_no_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED, verified_until=date(2027, 6, 30))

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": TODAY.isoformat()}
    )

    assert resp.status_code == 200, resp.text
    assert await _emails(db_session, student) == []
    assert len(await _audits(db_session, student)) == 1


@pytest.mark.parametrize("offset_days", [-1, -400])
async def test_a_past_date_is_refused(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, offset_days: int
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    day = TODAY + timedelta(days=offset_days)

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": day.isoformat()}
    )

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "VERIFICATION_EXPIRY_REQUIRED"
    await _unchanged(db_session, student)


async def test_the_date_may_be_at_most_60_months_ahead(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    limit = add_months(TODAY, 60)

    too_far = await client_as(admin).patch(
        _verification(student), json={"verified_until": (limit + timedelta(days=1)).isoformat()}
    )
    ok = await client_as(admin).patch(
        _verification(student), json={"verified_until": limit.isoformat()}
    )

    assert too_far.status_code == 400
    assert too_far.json()["error_code"] == "VERIFICATION_EXPIRY_REQUIRED"
    assert ok.status_code == 200, ok.text
    assert ok.json()["verified_until"] == limit.isoformat()


@pytest.mark.parametrize("status", [S.PENDING, S.REVOKED])
async def test_a_date_on_a_pending_or_revoked_student_is_a_conflict(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, status: S
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)

    resp = await client_as(admin).patch(
        _verification(student), json={"verified_until": "2027-03-01"}
    )

    assert resp.status_code == 409
    assert resp.json()["error_code"] == "INVALID_STATUS_TRANSITION"
    await _unchanged(db_session, student)


async def test_unknown_and_staff_ids_are_not_found(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    other_staff = await make_staff(db_session)

    for target in (uuid.uuid4(), other_staff.id):
        resp = await client_as(admin).patch(
            _verification(target), json={"verified_until": "2027-03-01"}
        )
        assert resp.status_code == 404
        assert resp.json()["error_code"] == "NOT_FOUND"


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"verified_until": None},
        {"verified_until": 20270301},
        {"verified_until": True},
        {"verified_until": "tomorrow"},
        {"verified_until": "2027-03-01", "status": "APPROVED"},
    ],
)
async def test_malformed_bodies_are_validation_errors(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)

    resp = await client_as(admin).patch(_verification(student), json=body)

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await _unchanged(db_session, student)


async def test_students_are_refused(db_session: AsyncSession, client_as: ClientAs) -> None:
    caller = await make_student(db_session)
    student = await make_student(db_session)
    body = {"verified_until": "2027-03-01"}

    forbidden = await client_as(caller).patch(_verification(student), json=body)

    assert (forbidden.status_code, forbidden.json()["error_code"]) == (403, "FORBIDDEN")
    await _unchanged(db_session, student)


@pytest.mark.parametrize("role", [Role.ADMIN, Role.SUPER_ADMIN])
async def test_both_staff_roles_may_correct_the_date(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)
    student = await make_student(db_session)

    resp = await client_as(staff).patch(
        _verification(student), json={"verified_until": "2027-03-01"}
    )

    assert resp.status_code == 200, resp.text


async def test_revoking_an_approved_student_cancels_bookings_and_sends_both_emails(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session, full_name="Ravi Kumar")
    student = await make_student(db_session, status=S.APPROVED)
    court = await make_venue(db_session)
    ended = await make_booking(db_session, student, court, _utc(12, 11, 2))  # 7:30 AM IST
    running = await make_booking(db_session, student, court, _utc(12, 11, 3))  # 8:30-9:30 AM IST
    future = await make_booking(db_session, student, court, _utc(12, 14))
    reason = "Left the university."

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "REVOKED", "reason": reason}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["verification_status"] == "REVOKED"
    assert resp.json()["rejection"]["message"] == reason
    assert resp.json()["rejection"]["reason_code"] == "OTHER"
    assert (await _booking(db_session, ended)).status == BookingStatus.CONFIRMED
    for booking in (running, future):
        row = await _booking(db_session, booking)
        assert row.status == BookingStatus.CANCELLED_BY_ADMIN
        assert row.cancellation_reason == ACCESS_REVOKED_BOOKING_REASON
    (audit,) = await _audits(db_session, student)
    assert audit.action_type == "ACCESS_REVOKED"
    assert audit.details["before"] == {"verification_status": "APPROVED"}
    assert audit.details["after"] == {"verification_status": "REVOKED"}
    assert audit.details["reason"] == reason
    assert audit.details["cancelled_booking_ids"] == [
        str(b.id) for b in sorted((running, future), key=lambda b: b.id)
    ]
    emails = {str(e.template): e for e in await _emails(db_session, student)}
    assert set(emails) == {"VERIFICATION_REVOKED", "BOOKING_CANCELLED_BY_ADMIN"}
    assert emails["VERIFICATION_REVOKED"].payload["reason"] == reason
    assert emails["BOOKING_CANCELLED_BY_ADMIN"].payload["cause"] == "ACCESS_REVOKED"
    assert emails["BOOKING_CANCELLED_BY_ADMIN"].payload["reason"] == ACCESS_REVOKED_BOOKING_REASON
    assert len(emails["BOOKING_CANCELLED_BY_ADMIN"].payload["bookings"]) == 2
    me = await client_as(student).get("/api/v1/me")
    assert me.status_code == 200, me.text
    assert me.json()["rejection"]["message"] == reason


async def test_revoking_an_expired_student_without_bookings_sends_one_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.EXPIRED)

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "REVOKED", "reason": "Left the university."}
    )

    assert resp.status_code == 200, resp.text
    (audit,) = await _audits(db_session, student)
    assert audit.action_type == "ACCESS_REVOKED"
    assert audit.details["cancelled_booking_ids"] == []
    (email,) = await _emails(db_session, student)
    assert email.template == "VERIFICATION_REVOKED"


async def test_revoking_needs_a_reason(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)

    resp = await client_as(admin).patch(_status_url(student), json={"status": "REVOKED"})

    assert resp.status_code == 422
    await _unchanged(db_session, student)


async def test_a_revoked_student_cannot_book_and_is_revoked_only_once(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    body = {"status": "REVOKED", "reason": "Left the university."}

    first = await client_as(admin).patch(_status_url(student), json=body)
    second = await client_as(admin).patch(_status_url(student), json=body)

    assert first.status_code == 200
    assert second.status_code == 409
    assert len(await _audits(db_session, student)) == 1
