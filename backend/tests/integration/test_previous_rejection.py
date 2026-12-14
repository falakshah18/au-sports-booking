"""The approver sees why a re-applying student was turned down before (decision G16, #43).

A rejected or stopped student who sends new photos is ``PENDING`` again and no longer sees the
rejection on ``/me``, but the ID checks item carries it, read-only, as ``previous_rejection``
(the "Last time: ..." line of the review panel) until an approval clears it.
"""

from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import today_ist
from app.models.enums import Role, VerificationStatus
from app.models.user import User
from app.services.terms import TERMS_VERSION
from tests import imaging
from tests.conftest import ClientAs, make_test_config
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus


@pytest.fixture
def test_config(tmp_path: Path) -> AppConfig:
    storage = tmp_path / "id-cards"
    storage.mkdir()
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def _upload(client: httpx.AsyncClient, student: User) -> httpx.Response:
    return await client.post(
        "/api/v1/me/onboarding",
        data={
            "program_id": str(student.program_id),
            "admission_year": str(today_ist().year - 1),
            "graduation_year": str(today_ist().year + 3),
            "consent": "true",
            "terms_accepted": "true",
            "terms_version": TERMS_VERSION,
        },
        files={
            "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
            "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
        },
    )


async def _item(staff: httpx.AsyncClient, student: User) -> dict[str, Any]:
    resp = await staff.get(f"/api/v1/admin/users/{student.id}")
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


async def _queue_item(staff: httpx.AsyncClient, student: User) -> dict[str, Any]:
    resp = await staff.get("/api/v1/admin/users", params={"status": "PENDING"})
    assert resp.status_code == 200, resp.text
    (item,) = [i for i in resp.json()["items"] if i["id"] == str(student.id)]
    body: dict[str, Any] = item
    return body


async def test_a_rejected_student_who_re_applies_shows_the_earlier_reason(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    approver = await make_staff(db_session, role=Role.RECEPTION_ADMIN, full_name="Pooja Desai")
    staff = client_as(approver)
    student = await make_student(db_session, status=S.PENDING)
    reason = "The back photo is blurry. Please retake it."
    rejected = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "REVOKED", "reason_code": "PHOTO_UNCLEAR", "reason": reason},
    )
    assert rejected.status_code == 200, rejected.text
    assert rejected.json()["previous_rejection"] is None  # the rejection is the current one

    sent = await _upload(client_as(student), student)

    assert sent.status_code == 200, sent.text
    assert sent.json()["rejection"] is None  # the student no longer sees it
    item = await _queue_item(staff, student)
    assert item["verification_status"] == "PENDING"
    assert item["rejection"] is None
    previous = item["previous_rejection"]
    assert previous["message"] == reason
    assert previous["reason_code"] == "PHOTO_UNCLEAR"
    assert previous["rejected_by"] == {"id": str(approver.id), "full_name": "Pooja Desai"}
    assert previous["allow_reupload"] is True
    assert previous["rejected_at"] is not None
    assert (await _item(staff, student))["previous_rejection"] == previous


async def test_a_stopped_student_allowed_to_re_apply_shows_the_stop_reason(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.APPROVED)
    stopped = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={
            "status": "REVOKED",
            "reason": "Your ID card has expired. Send photos of the new one.",
            "allow_reupload": True,
        },
    )
    assert stopped.status_code == 200, stopped.text

    assert (await _upload(client_as(student), student)).status_code == 200

    previous = (await _queue_item(staff, student))["previous_rejection"]
    assert previous["message"] == "Your ID card has expired. Send photos of the new one."
    assert previous["reason_code"] == "OTHER"


async def test_approving_the_new_photos_clears_it(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.PENDING)
    await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={
            "status": "REVOKED",
            "reason_code": "NOT_AU_ID",
            "reason": "This isn't an AU ID card.",
        },
    )
    assert (await _upload(client_as(student), student)).status_code == 200

    approved = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED"}
    )

    assert approved.status_code == 200, approved.text
    assert approved.json()["previous_rejection"] is None
    await db_session.refresh(student)
    assert (student.rejection_code, student.rejection_message, student.rejected_by) == (
        None,
        None,
        None,
    )


async def test_rejected_again_shows_only_the_new_reason(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.PENDING)
    await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={
            "status": "REVOKED",
            "reason_code": "NOT_AU_ID",
            "reason": "This isn't an AU ID card.",
        },
    )
    assert (await _upload(client_as(student), student)).status_code == 200

    again = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "REVOKED", "reason": "Still the wrong card. Please visit us."},
    )

    assert again.status_code == 200, again.text
    assert again.json()["rejection"]["message"] == "Still the wrong card. Please visit us."
    assert again.json()["previous_rejection"] is None


@pytest.mark.parametrize("status", [S.PENDING, S.APPROVED, S.EXPIRED])
async def test_never_rejected_students_have_none(
    db_session: AsyncSession, client_as: ClientAs, status: S
) -> None:
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=status)

    assert (await _item(staff, student))["previous_rejection"] is None


async def test_an_expired_student_re_checking_after_an_approval_has_none(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Approval cleared any older rejection, so renewal carries no "Last time"."""
    staff = client_as(await make_staff(db_session))
    student = await make_student(db_session, status=S.EXPIRED)

    assert (await _upload(client_as(student), student)).status_code == 200

    item = await _queue_item(staff, student)
    assert item["previous_rejection"] is None


async def test_the_student_never_sees_the_earlier_reason_or_who_gave_it(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    staff = client_as(await make_staff(db_session, full_name="Pooja Desai"))
    student = await make_student(db_session, status=S.PENDING)
    await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "REVOKED", "reason": "A private note for the office."},
    )
    me_client = client_as(student)
    assert (await _upload(me_client, student)).status_code == 200

    me = await me_client.get("/api/v1/me")

    assert me.status_code == 200
    assert "previous_rejection" not in me.json()
    assert "A private note" not in me.text and "Pooja" not in me.text


async def test_a_waiting_student_reset_without_a_rejection_shows_none_in_the_list(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The list loads the rejecter with the rows: many re-applied students, one query each page."""
    staff_user = await make_staff(db_session, full_name="Ravi Kumar")
    staff = client_as(staff_user)
    students = [await make_student(db_session, status=S.PENDING) for _ in range(3)]
    for student in students[:2]:
        await staff.patch(
            f"/api/v1/admin/users/{student.id}/status",
            json={
                "status": "REVOKED",
                "reason_code": "NOT_AU_ID",
                "reason": "This isn't an AU ID card.",
            },
        )
        assert (await _upload(client_as(student), student)).status_code == 200

    resp = await staff.get("/api/v1/admin/users", params={"status": "PENDING"})

    by_id = {item["id"]: item for item in resp.json()["items"]}
    assert [by_id[str(s.id)]["previous_rejection"] is not None for s in students] == [
        True,
        True,
        False,
    ]
    assert by_id[str(students[0].id)]["previous_rejection"]["rejected_by"]["full_name"] == (
        "Ravi Kumar"
    )
