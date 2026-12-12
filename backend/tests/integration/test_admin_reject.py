"""PATCH /api/v1/admin/users/{id}/status: reject an ID against PostgreSQL (#40).

Checks the response, the stored row, `GET /me`, and the one audit row and one email row, which
are written in the same transaction as the status change.
"""

import uuid
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, EmailOutbox, User
from app.models.enums import RejectionCode, Role, VerificationStatus
from app.services.verification import DEFAULT_REJECTION_MESSAGES
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus


def _url(user: User | uuid.UUID) -> str:
    user_id = user.id if isinstance(user, User) else user
    return f"/api/v1/admin/users/{user_id}/status"


def _body(**fields: Any) -> dict[str, Any]:
    return {"status": "REVOKED", "reason": "Please retake the photo.", **fields}


async def _audit_rows(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.target_id == str(student.id))
    return list((await db.scalars(stmt)).all())


async def _emails(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


async def _unchanged(db: AsyncSession, student: User, status: VerificationStatus) -> None:
    await db.refresh(student)
    assert student.verification_status == status
    assert student.rejection_code is None
    assert student.rejection_message is None
    assert student.rejected_at is None
    assert await _audit_rows(db, student) == []
    assert await _emails(db, student) == []


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session, verification_validity_months=6)


@pytest.mark.parametrize("code", list(RejectionCode))
async def test_each_reason_code_is_stored_with_the_exact_message(
    db_session: AsyncSession, client_as: ClientAs, code: RejectionCode
) -> None:
    admin = await make_staff(db_session, role=Role.RECEPTION_ADMIN, full_name="Ravi Kumar")
    student = await make_student(db_session, status=S.PENDING)
    message = f"  Custom text for {code.value}.  "

    resp = await client_as(admin).patch(
        _url(student),
        json=_body(reason_code=code.value, reason=message, expected_status="PENDING"),
    )

    assert resp.status_code == 200, resp.text
    item = resp.json()
    assert item["verification_status"] == "REVOKED"
    assert item["rejection"]["reason_code"] == code.value
    assert item["rejection"]["message"] == message.strip()
    assert item["rejection"]["rejected_by"] == {"id": str(admin.id), "full_name": "Ravi Kumar"}
    await db_session.refresh(student)
    assert student.verification_status == S.REVOKED
    assert student.rejection_code == code
    assert student.rejection_message == message.strip()
    assert student.rejected_by == admin.id
    assert student.rejected_at is not None
    assert student.id_card_front_path is not None
    assert student.id_card_back_path is not None
    audits = await _audit_rows(db_session, student)
    assert len(audits) == 1
    assert audits[0].action_type == "ID_REJECTED"
    assert audits[0].actor_id == admin.id
    assert audits[0].details["before"]["verification_status"] == "PENDING"
    assert audits[0].details["after"]["verification_status"] == "REVOKED"
    assert audits[0].details["reason_code"] == code.value
    assert audits[0].details["reason"] == message.strip()
    emails = await _emails(db_session, student)
    assert len(emails) == 1
    assert emails[0].template == "VERIFICATION_REVOKED"
    assert emails[0].payload == {
        "full_name": student.full_name,
        "reason": message.strip(),
        "reason_code": code.value,
        "reupload_path": "/onboarding/photos",
    }


@pytest.mark.parametrize("code", [c for c in RejectionCode if c != RejectionCode.OTHER])
async def test_without_a_reason_the_default_message_for_the_code_is_stored(
    db_session: AsyncSession, client_as: ClientAs, code: RejectionCode
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(
        _url(student), json={"status": "REVOKED", "reason_code": code.value}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"]["message"] == DEFAULT_REJECTION_MESSAGES[code]
    emails = await _emails(db_session, student)
    assert emails[0].payload["reason"] == DEFAULT_REJECTION_MESSAGES[code]


async def test_a_missing_reason_code_means_other(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(_url(student), json=_body())

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"]["reason_code"] == "OTHER"


async def test_the_student_sees_the_message_on_me_without_the_staff_name(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, full_name="Ravi Kumar")
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(
        _url(student), json=_body(reason_code="PHOTO_UNCLEAR", reason="Retake in good light.")
    )
    assert resp.status_code == 200, resp.text

    me = await client_as(student).get("/api/v1/me")
    assert me.status_code == 200
    assert me.json()["verification_status"] == "REVOKED"
    rejection = me.json()["rejection"]
    assert rejection["message"] == "Retake in good light."
    assert rejection["reason_code"] == "PHOTO_UNCLEAR"
    assert "Ravi" not in me.text


async def test_html_is_stored_as_plain_text_and_control_characters_are_removed(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)
    raw = "<script>alert(1)</script>\x00 <b>blurry</b>\x07"

    resp = await client_as(admin).patch(_url(student), json=_body(reason=raw))

    assert resp.status_code == 200, resp.text
    expected = "<script>alert(1)</script> <b>blurry</b>"
    assert resp.json()["rejection"]["message"] == expected
    await db_session.refresh(student)
    assert student.rejection_message == expected


@pytest.mark.parametrize(
    "body",
    [
        {"status": "REVOKED"},
        {"status": "REVOKED", "reason_code": "OTHER"},
        {"status": "REVOKED", "reason": ""},
        {"status": "REVOKED", "reason": "    "},
        {"status": "REVOKED", "reason": "abcd"},
        {"status": "REVOKED", "reason": "x" * 301},
        {"status": "REVOKED", "reason": "ok\x00\x01 "},
        {"status": "REVOKED", "reason_code": "BLURRY_PHOTO", "reason": "Not a real code."},
        {"status": "REVOKED", "reason": "Fine reason.", "extra": 1},
    ],
)
async def test_an_invalid_reason_is_a_validation_error_and_changes_nothing(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, Any]
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(_url(student), json=body)

    assert resp.status_code == 422
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await _unchanged(db_session, student, S.PENDING)


async def test_the_longest_allowed_reason_is_accepted(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(_url(student), json=_body(reason="x" * 300))

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"]["message"] == "x" * 300


@pytest.mark.parametrize("status", [S.APPROVED, S.EXPIRED, S.REVOKED])
async def test_only_a_waiting_student_can_be_rejected(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=status)

    resp = await client_as(admin).patch(_url(student), json=_body())

    assert resp.status_code == 409
    assert resp.json()["error_code"] == "INVALID_STATUS_TRANSITION"
    await db_session.refresh(student)
    assert student.verification_status == status
    assert await _audit_rows(db_session, student) == []
    assert await _emails(db_session, student) == []


async def test_a_stale_expected_status_is_a_conflict(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(_url(student), json=_body(expected_status="APPROVED"))

    assert resp.status_code == 409
    assert resp.json()["error_code"] == "INVALID_STATUS_TRANSITION"
    await _unchanged(db_session, student, S.PENDING)


async def test_a_second_rejection_of_the_same_student_is_a_conflict(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)
    client = client_as(admin)

    first = await client.patch(_url(student), json=_body(expected_status="PENDING"))
    second = await client.patch(_url(student), json=_body(expected_status="PENDING"))

    assert first.status_code == 200
    assert second.status_code == 409
    assert len(await _audit_rows(db_session, student)) == 1
    assert len(await _emails(db_session, student)) == 1


async def test_staff_and_unknown_ids_are_not_found(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    other_staff = await make_staff(db_session, role=Role.VIEW_ONLY)

    for target in (other_staff.id, uuid.uuid4()):
        resp = await client_as(admin).patch(_url(target), json=_body())
        assert resp.status_code == 404
        assert resp.json()["error_code"] == "NOT_FOUND"


@pytest.mark.parametrize("role", [Role.VIEW_ONLY, Role.STUDENT])
async def test_view_only_and_students_are_forbidden(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    caller = (
        await make_student(db_session)
        if role == Role.STUDENT
        else await make_staff(db_session, role=role)
    )
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(caller).patch(_url(student), json=_body())

    assert resp.status_code == 403
    await _unchanged(db_session, student, S.PENDING)


async def test_a_rejected_student_can_be_approved_later_and_the_rejection_clears(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)
    client = client_as(admin)

    assert (await client.patch(_url(student), json=_body())).status_code == 200
    resp = await client.patch(
        _url(student), json={"status": "APPROVED", "expected_status": "REVOKED"}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"] is None


@pytest.mark.parametrize("escape", ["\\ud800", "\\udfff", "\\udc00\\ud800"])
async def test_a_lone_surrogate_in_the_reason_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, escape: str
) -> None:
    """JSON may carry an unpaired surrogate escape; it cannot be stored as UTF-8 text."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)
    raw = '{"status": "REVOKED", "reason": "Retake ' + escape + ' the photo."}'

    resp = await client_as(admin).patch(
        _url(student), content=raw, headers={"Content-Type": "application/json"}
    )

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    await _unchanged(db_session, student, S.PENDING)


@pytest.mark.parametrize(
    ("raw", "stored"),
    [
        ("Your photo is blurry.\nPlease retake it.", "Your photo is blurry. Please retake it."),
        ("Line one.\r\nLine two.", "Line one. Line two."),
        ("Tab\tseparated words", "Tab separated words"),
        ("Front\u0085back", "Front back"),
    ],
)
async def test_line_breaks_and_tabs_keep_the_words_apart(
    db_session: AsyncSession, client_as: ClientAs, raw: str, stored: str
) -> None:
    """The preview renders a line break as a space, so the stored text must not glue words."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.PENDING)

    resp = await client_as(admin).patch(_url(student), json=_body(reason=raw))

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"]["message"] == stored
    await db_session.refresh(student)
    assert student.rejection_message == stored
