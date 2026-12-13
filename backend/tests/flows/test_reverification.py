"""Re-verification flows end to end (#43): rejected, expired and staff-extended students.

Business rules Rule 5 "Renewal", user-flows.md Flow 1 step 6 and Flow 4, ADR-012. Each test drives
the HTTP API as the student and as staff, against PostgreSQL, with a frozen clock (the
``frozen_time`` fixture overrides ``app.core.time``). A real Google sign-in is covered by
``tests/integration/test_google_sign_in.py``; here the student starts as a freshly signed-in row.
"""

from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import IST
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.models.user import User
from tests import imaging
from tests.conftest import ClientAs, FreezeTime, make_test_config
from tests.factories import (
    make_booking,
    make_program,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

S = VerificationStatus
NOW = "2026-12-14T07:00:00+05:30"
ONBOARDING = "/api/v1/me/onboarding"
ME = "/api/v1/me"


@pytest.fixture
def storage_root(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


@pytest.fixture
def test_config(storage_root: Path) -> AppConfig:
    return make_test_config(ID_CARD_STORAGE_DIR=storage_root)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession, frozen_time: FreezeTime) -> None:
    frozen_time(NOW)
    await make_settings(db_session)  # 6-month validity (ADR-012)


def _photos() -> dict[str, tuple[str, bytes, str]]:
    return {
        "front_image": ("front.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
        "back_image": ("back.png", imaging.encode((640, 480), "PNG"), "image/png"),
    }


async def _send(client: httpx.AsyncClient, program_id: int, admission_year: int) -> httpx.Response:
    data = {
        "program_id": str(program_id),
        "admission_year": str(admission_year),
        "graduation_year": str(admission_year + 4),
        "consent": "true",
    }
    return await client.post(ONBOARDING, data=data, files=_photos())


async def _me(client: httpx.AsyncClient) -> dict[str, Any]:
    resp = await client.get(ME)
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


async def _approve(staff: httpx.AsyncClient, student: User, **fields: Any) -> httpx.Response:
    return await staff.patch(
        f"/api/v1/admin/users/{student.id}/status", json={"status": "APPROVED", **fields}
    )


async def _queue_ids(staff: httpx.AsyncClient) -> list[str]:
    resp = await staff.get("/api/v1/admin/users", params={"status": "PENDING"})
    assert resp.status_code == 200, resp.text
    return [item["id"] for item in resp.json()["items"]]


def _book_at(venue_id: int, start: datetime) -> dict[str, Any]:
    return {
        "venue_id": venue_id,
        "start_time": start.isoformat(),
        "end_time": (start + timedelta(hours=1)).isoformat(),
    }


def _files(root: Path) -> set[Path]:
    return {path for path in root.rglob("*") if path.is_file()}


async def test_a_rejected_student_re_uploads_returns_to_the_queue_and_is_approved(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    storage_root: Path,
) -> None:
    program = await make_program(db_session)
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    reception = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    staff = client_as(reception)
    student = await make_student(db_session, status=S.PENDING, with_id_card=False)
    me_client = client_as(student)
    other = await make_student(db_session, status=S.PENDING)  # already waiting

    # Onboarding: first submission.
    first = await _send(me_client, program.id, 2024)
    assert first.status_code == 200, first.text
    first_files = _files(storage_root)
    assert len(first_files) == 2
    first_uploaded_at = (await _me(me_client))["id_card_uploaded_at"]

    # Reject with a reason; /me shows the message and keeps the programme and year filled.
    frozen_time("2026-12-14T09:00:00+05:30")
    rejected = await staff.patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={
            "status": "REVOKED",
            "reason_code": "PHOTO_UNCLEAR",
            "reason": "The photo is blurry. Please retake it.",
        },
    )
    assert rejected.status_code == 200, rejected.text
    me = await _me(me_client)
    assert me["verification_status"] == "REVOKED"
    assert me["rejection"]["reason_code"] == "PHOTO_UNCLEAR"
    assert me["rejection"]["message"] == "The photo is blurry. Please retake it."
    assert me["program"] == {"id": program.id, "name": program.name}
    assert me["admission_year"] == 2024
    assert me["expired_on"] is None
    assert me["cancelled_after_expiry_count"] == 0

    # Re-upload: back to PENDING, rejection cleared, old files gone, behind the other student.
    frozen_time("2026-12-14T10:00:00+05:30")
    again = await _send(me_client, program.id, 2024)
    assert again.status_code == 200, again.text
    me = await _me(me_client)
    assert me["verification_status"] == "PENDING"
    assert me["rejection"] is None
    assert me["id_card_uploaded_at"] != first_uploaded_at
    new_files = _files(storage_root)
    assert len(new_files) == 2
    assert new_files.isdisjoint(first_files)
    assert await _queue_ids(staff) == [str(other.id), str(student.id)]

    # Approve: the student can book.
    approved = await _approve(staff, student)
    assert approved.status_code == 200, approved.text
    assert approved.json()["verified_until"] == "2027-06-14"
    booked = await me_client.post(
        "/api/v1/bookings", json=_book_at(venue.id, datetime(2026, 12, 14, 11, tzinfo=IST))
    )
    assert booked.status_code == 201, booked.text


async def test_an_expired_student_is_refused_until_re_approved_for_six_months_from_approval(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    program = await make_program(db_session)
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.RECEPTION_ADMIN))
    student = await make_student(
        db_session,
        status=S.APPROVED,
        program=program,
        admission_year=2024,
        verified_until=date(2026, 12, 20),
        expiry_reminder_sent_at=datetime(2026, 11, 20, tzinfo=IST),
    )
    # A booking after the end date that the (not yet built) sweep would cancel.
    await make_booking(
        db_session,
        student,
        venue,
        datetime(2026, 12, 23, 9, tzinfo=IST),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="VERIFICATION_EXPIRED",
    )
    me_client = client_as(student)
    assert (await _me(me_client))["verification_status"] == "APPROVED"

    # The day after verified_until, before any sweep: EXPIRED, with the date, and no booking.
    frozen_time("2026-12-21T07:00:00+05:30")
    me = await _me(me_client)
    assert me["verification_status"] == "EXPIRED"
    assert me["expired_on"] == "2026-12-20"
    assert me["cancelled_after_expiry_count"] == 1
    assert me["program"] == {"id": program.id, "name": program.name}
    assert me["admission_year"] == 2024
    refused = await me_client.post(
        "/api/v1/bookings", json=_book_at(venue.id, datetime(2026, 12, 21, 9, tzinfo=IST))
    )
    assert refused.status_code == 403
    assert refused.json()["error_code"] == "ACCOUNT_UNVERIFIED"

    # Re-upload with a different admission year: PENDING, the year changed.
    sent = await _send(me_client, program.id, 2025)
    assert sent.status_code == 200, sent.text
    me = await _me(me_client)
    assert me["verification_status"] == "PENDING"
    assert me["admission_year"] == 2025
    assert me["expired_on"] is None

    # Approve: today + 6 months, whatever the year says; a new reminder is due.
    approved = await _approve(staff, student)
    assert approved.status_code == 200, approved.text
    assert approved.json()["verified_until"] == "2027-06-21"
    await db_session.refresh(student)
    assert student.expiry_reminder_sent_at is None
    me = await _me(me_client)
    assert (me["verification_status"], me["verified_until"]) == ("APPROVED", "2027-06-21")
    assert (me["expired_on"], me["cancelled_after_expiry_count"]) == (None, 0)
    booked = await me_client.post(
        "/api/v1/bookings", json=_book_at(venue.id, datetime(2026, 12, 21, 9, tzinfo=IST))
    )
    assert booked.status_code == 201, booked.text


async def test_an_expired_student_extended_by_staff_can_book_without_re_uploading(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    sport = await make_sport(db_session)
    venue = await make_venue(db_session, sport)
    staff = client_as(await make_staff(db_session, role=Role.SUPER_ADMIN))
    student = await make_student(db_session, status=S.EXPIRED, verified_until=date(2026, 12, 10))
    photos_before = (student.id_card_front_path, student.id_card_back_path)
    uploaded_before = student.id_card_uploaded_at
    me_client = client_as(student)
    assert (await _me(me_client))["expired_on"] == "2026-12-10"

    # Staff extend: approving an EXPIRED student with the photos on file (#39). The dedicated
    # extend endpoint is #42 and has not merged; swap this call when it does.
    extended = await _approve(staff, student, verified_until="2027-01-31")
    assert extended.status_code == 200, extended.text

    me = await _me(me_client)
    assert (me["verification_status"], me["verified_until"]) == ("APPROVED", "2027-01-31")
    assert me["expired_on"] is None
    await db_session.refresh(student)
    assert (student.id_card_front_path, student.id_card_back_path) == photos_before
    assert student.id_card_uploaded_at == uploaded_before
    booked = await me_client.post(
        "/api/v1/bookings", json=_book_at(venue.id, datetime(2026, 12, 14, 9, tzinfo=IST))
    )
    assert booked.status_code == 201, booked.text
