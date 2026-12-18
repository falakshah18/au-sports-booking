"""There is no bulk rejection (decision of 18 Dec 2026; ADR-014 withdraws the 14 Dec change).

Rejecting needs a reason that differs per student (a blurry photo, an alumnus, ...), and one click
must never reject many students by mistake. So ``POST /admin/users/bulk-reject`` is gone: whoever
calls it, with a session, a CSRF token and a body that looks valid, nothing changes. Rejection
stays one student at a time (``PATCH /admin/users/{id}/status``) and still needs a typed reason.
Approving several at once (``POST /admin/users/bulk-approve``) is unchanged.
"""

from datetime import datetime
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, EmailOutbox, User
from app.models.enums import Role, VerificationStatus
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
BULK_REJECT = "/api/v1/admin/users/bulk-reject"
BULK_APPROVE = "/api/v1/admin/users/bulk-approve"


def _entry(student: User) -> dict[str, str]:
    seen: datetime | None = student.id_card_uploaded_at
    assert seen is not None
    return {"user_id": str(student.id), "expected_id_card_uploaded_at": seen.isoformat()}


async def _nothing_changed(db: AsyncSession, student: User) -> None:
    await db.refresh(student)
    assert student.verification_status == S.PENDING
    assert student.rejection_code is None
    assert student.rejection_message is None
    assert student.rejected_at is None
    audit = select(AuditLog).where(AuditLog.target_id == str(student.id))
    assert list((await db.scalars(audit)).all()) == []
    outbox = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    assert list((await db.scalars(outbox)).all()) == []


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_the_bulk_reject_route_is_gone_for_every_staff_role(
    db_session: AsyncSession, client_as: ClientAs, role: Role, method: str
) -> None:
    staff = await make_staff(db_session, role=role)
    students = [await make_student(db_session, status=S.PENDING) for _ in range(2)]
    body: dict[str, Any] = {
        "students": [_entry(s) for s in students],
        "reason_code": "PHOTO_UNCLEAR",
        "reason": "The photo is too dark to read.",
        "allow_reupload": True,
    }

    # client_as signs in and sends the CSRF token, so only the missing route can stop this.
    resp = await client_as(staff).request(method, BULK_REJECT, json=body)

    assert resp.status_code in (404, 405), resp.text
    for student in students:
        await _nothing_changed(db_session, student)


async def test_the_bulk_reject_route_is_not_in_the_api_description(
    client_as: ClientAs, db_session: AsyncSession
) -> None:
    staff = await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(staff).get("/openapi.json")

    # The schema may be switched off outside development; when it is served, the path is absent.
    if resp.status_code == 200:
        paths = resp.json()["paths"]
        assert "/api/v1/admin/users/bulk-reject" not in paths
        assert "/api/v1/admin/users/bulk-approve" in paths


async def test_single_rejection_still_needs_a_reason(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING)
    url = f"/api/v1/admin/users/{student.id}/status"

    missing = await client_as(admin).patch(url, json={"status": "REVOKED"})
    null = await client_as(admin).patch(url, json={"status": "REVOKED", "reason": None})
    short = await client_as(admin).patch(url, json={"status": "REVOKED", "reason": "no"})
    invisible = await client_as(admin).patch(
        url, json={"status": "REVOKED", "reason": "\u200b\u200b\u200b\u200b\u200b\u200b"}
    )

    for resp in (missing, null, short, invisible):
        assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    await _nothing_changed(db_session, student)

    sent = await client_as(admin).patch(
        url, json={"status": "REVOKED", "reason": "The photo is too dark to read."}
    )
    assert sent.status_code == 200, sent.text
    assert sent.json()["rejection"]["message"] == "The photo is too dark to read."


async def test_a_student_without_photos_still_cannot_be_rejected(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)

    resp = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "REVOKED", "reason": "The photo is too dark to read."},
    )

    assert (resp.status_code, resp.json()["error_code"]) == (400, "INVALID_ONBOARDING")


async def test_bulk_approval_still_works(db_session: AsyncSession, client_as: ClientAs) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    students = [await make_student(db_session, status=S.PENDING) for _ in range(2)]

    resp = await client_as(admin).post(
        BULK_APPROVE, json={"students": [_entry(s) for s in students]}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["approved_count"] == 2
    assert resp.json()["skipped"] == []
    for student in students:
        await db_session.refresh(student)
        assert student.verification_status == S.APPROVED
