"""POST /api/v1/admin/users/bulk-reject: "Reject several at once" against PostgreSQL (ADR-013).

One reason for everyone. Each student is decided on their own and rejected exactly as a single
rejection would be (status ``REVOKED``, an ``ID_REJECTED`` audit row and a ``VERIFICATION_REVOKED``
email each); the rest are listed in ``skipped`` with a reason and keep their row, audit trail and
outbox untouched.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import today_ist
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import RejectionCode, Role, VerificationStatus
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
URL = "/api/v1/admin/users/bulk-reject"
REASON = "The photo is too dark to read."


def _entry(student: User, uploaded_at: datetime | None = None) -> dict[str, str]:
    seen = uploaded_at if uploaded_at is not None else student.id_card_uploaded_at
    assert seen is not None
    return {"user_id": str(student.id), "expected_id_card_uploaded_at": seen.isoformat()}


def _body(*students: User, **fields: Any) -> dict[str, Any]:
    return {
        "students": [_entry(s) for s in students],
        "reason_code": "PHOTO_UNCLEAR",
        "reason": REASON,
        **fields,
    }


async def _audit_rows(db: AsyncSession, student: User | uuid.UUID) -> list[AuditLog]:
    target = student.id if isinstance(student, User) else student
    stmt = select(AuditLog).where(AuditLog.target_id == str(target))
    return list((await db.scalars(stmt)).all())


async def _emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


async def _untouched(db: AsyncSession, student: User, status: VerificationStatus) -> None:
    await db.refresh(student)
    assert student.verification_status == status
    assert student.rejection_code is None
    assert await _audit_rows(db, student) == []
    assert await _emails(db, student) == []


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def test_waiting_students_are_rejected_like_a_single_rejection(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    students = [await make_student(db_session, status=S.PENDING) for _ in range(3)]

    resp = await client_as(admin).post(URL, json=_body(*students))

    assert resp.status_code == 200, resp.text
    assert resp.headers["Cache-Control"] == "no-store"
    assert resp.json() == {
        "rejected": [{"id": str(s.id), "full_name": s.full_name} for s in students],
        "skipped": [],
        "rejected_count": 3,
    }
    batch_ids = set()
    for student in students:
        await db_session.refresh(student)
        assert student.verification_status == S.REVOKED
        assert student.rejection_code == RejectionCode.PHOTO_UNCLEAR
        assert student.rejection_message == REASON
        assert student.rejected_by == admin.id
        assert student.allow_reupload is True
        assert student.id_card_front_path is not None
        audits = await _audit_rows(db_session, student)
        assert len(audits) == 1
        assert (audits[0].action_type, audits[0].actor_id) == ("ID_REJECTED", admin.id)
        assert audits[0].details["reason_code"] == "PHOTO_UNCLEAR"
        assert audits[0].details["reason"] == REASON
        assert audits[0].details["bulk"] is True
        batch_ids.add(audits[0].details["batch_id"])
        emails = await _emails(db_session, student)
        assert len(emails) == 1
        assert emails[0].template == "VERIFICATION_REVOKED"
        assert emails[0].payload["kind"] == "id_rejected"
        assert emails[0].payload["reason"] == REASON
        assert emails[0].payload["allow_reupload"] is True
    assert len(batch_ids) == 1


async def test_allow_reupload_false_and_the_default_code_apply_to_everyone(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    students = [await make_student(db_session, status=S.PENDING) for _ in range(2)]
    body = _body(*students, allow_reupload=False)
    del body["reason_code"]

    resp = await client_as(admin).post(URL, json=body)

    assert resp.status_code == 200, resp.text
    for student in students:
        await db_session.refresh(student)
        assert student.rejection_code == RejectionCode.OTHER
        assert student.allow_reupload is False


async def test_each_student_is_decided_on_their_own(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    ok_first = await make_student(db_session, status=S.PENDING)
    approved = await make_student(db_session, status=S.APPROVED)
    revoked = await make_student(db_session, status=S.REVOKED)
    lapsed = await make_student(
        db_session, status=S.APPROVED, verified_until=today_ist() - timedelta(days=1)
    )
    incomplete = await make_student(
        db_session,
        status=S.PENDING,
        with_id_card=False,
        id_card_consent_at=datetime(2026, 12, 1, 9, 0, tzinfo=UTC),
        id_card_uploaded_at=datetime(2026, 12, 1, 9, 0, tzinfo=UTC),
    )
    changed = await make_student(db_session, status=S.PENDING)
    staff = await make_staff(db_session, role=Role.ADMIN)
    unknown = uuid.uuid4()
    ok_last = await make_student(db_session, status=S.PENDING)
    assert changed.id_card_uploaded_at is not None
    seen = datetime(2026, 12, 1, 9, 0, tzinfo=UTC)
    body = _body(ok_first, approved, revoked, lapsed, incomplete)
    body["students"] += [
        _entry(changed, changed.id_card_uploaded_at - timedelta(minutes=5)),
        {"user_id": str(staff.id), "expected_id_card_uploaded_at": seen.isoformat()},
        {"user_id": str(unknown), "expected_id_card_uploaded_at": seen.isoformat()},
        _entry(ok_last),
    ]

    resp = await client_as(admin).post(URL, json=body)

    assert resp.status_code == 200, resp.text
    data = resp.json()
    assert [r["id"] for r in data["rejected"]] == [str(ok_first.id), str(ok_last.id)]
    assert data["rejected_count"] == 2
    assert data["skipped"] == [
        {"id": str(approved.id), "reason": "NOT_PENDING"},
        {"id": str(revoked.id), "reason": "NOT_PENDING"},
        {"id": str(lapsed.id), "reason": "NOT_PENDING"},
        {"id": str(incomplete.id), "reason": "INCOMPLETE"},
        {"id": str(changed.id), "reason": "PHOTOS_CHANGED"},
        {"id": str(staff.id), "reason": "NOT_FOUND"},
        {"id": str(unknown), "reason": "NOT_FOUND"},
    ]
    await _untouched(db_session, approved, S.APPROVED)
    await _untouched(db_session, incomplete, S.PENDING)
    await _untouched(db_session, changed, S.PENDING)
    assert await _audit_rows(db_session, staff) == []


async def test_a_second_identical_request_skips_everyone_as_not_pending(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)
    body = _body(student)

    first = await client_as(admin).post(URL, json=body)
    second = await client_as(admin).post(URL, json=body)

    assert first.json()["rejected_count"] == 1
    assert second.json() == {
        "rejected": [],
        "skipped": [{"id": str(student.id), "reason": "NOT_PENDING"}],
        "rejected_count": 0,
    }
    assert len(await _audit_rows(db_session, student)) == 1
    assert len(await _emails(db_session, student)) == 1


async def test_html_in_the_reason_is_stored_as_plain_text(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).post(
        URL, json=_body(student, reason="  <b>Retake</b>\n\tit please  ")
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert student.rejection_message == "<b>Retake</b> it please"


@pytest.mark.parametrize(
    "change",
    [
        {"reason": None},
        {"reason": "abc"},
        {"reason": "x" * 301},
        {"reason": "\u200b" * 10},
        {"reason_code": "PROGRAM_YEAR_MISMATCH"},
        {"reason_code": "NO_SUCH_CODE"},
        {"allow_reupload": "false"},
        {"allow_reupload": 0},
        {"extra": 1},
        {"students": []},
    ],
)
async def test_a_bad_body_is_a_validation_error_and_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs, change: dict[str, Any]
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).post(URL, json={**_body(student), **change})

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await _untouched(db_session, student, S.PENDING)


async def test_a_lone_surrogate_in_the_reason_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)
    seen = student.id_card_uploaded_at
    assert seen is not None
    raw = (
        f'{{"students": [{{"user_id": "{student.id}", '
        f'"expected_id_card_uploaded_at": "{seen.isoformat()}"}}], '
        '"reason_code": "OTHER", "reason": "a\\ud800b broken"}'
    )

    resp = await client_as(admin).post(
        URL, content=raw.encode(), headers={"Content-Type": "application/json"}
    )

    assert resp.status_code == 422, resp.text
    await _untouched(db_session, student, S.PENDING)


async def test_the_reason_is_required(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)
    body = _body(student)
    del body["reason"]

    resp = await client_as(admin).post(URL, json=body)

    assert resp.status_code == 422
    await _untouched(db_session, student, S.PENDING)


async def test_a_student_listed_twice_or_without_an_offset_is_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)
    twice = _body(student)
    twice["students"] = [_entry(student), _entry(student)]
    naive = _body(student)
    naive["students"][0]["expected_id_card_uploaded_at"] = "2026-12-01T09:00:00"

    for body in (twice, naive):
        resp = await client_as(admin).post(URL, json=body)
        assert resp.status_code == 422, resp.text
    await _untouched(db_session, student, S.PENDING)


async def test_more_than_a_hundred_students_are_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    entries = [
        {"user_id": str(uuid.uuid4()), "expected_id_card_uploaded_at": "2026-12-01T09:00:00Z"}
        for _ in range(101)
    ]

    resp = await client_as(admin).post(
        URL, json={"students": entries, "reason_code": "OTHER", "reason": REASON}
    )

    assert resp.status_code == 422


async def test_students_cannot_reject_anyone(db_session: AsyncSession, client_as: ClientAs) -> None:
    student = await make_student(db_session, status=S.APPROVED)
    waiting = await make_student(db_session, status=S.PENDING)

    resp = await client_as(student).post(URL, json=_body(waiting))

    assert resp.status_code == 403
    await _untouched(db_session, waiting, S.PENDING)
