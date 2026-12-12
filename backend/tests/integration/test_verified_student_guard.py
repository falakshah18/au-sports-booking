"""``require_verified_student`` and ``assert_can_book`` against real users and sessions (#37)."""

from datetime import timedelta

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.verified import VerifiedStudent
from app.core.errors import ApiError
from app.core.time import today_ist
from app.models.enums import Role, VerificationStatus
from app.services.verification import assert_can_book
from tests.conftest import TEST_BASE_URL, ClientAs
from tests.factories import make_staff, make_student

pytestmark = pytest.mark.db

GUARDED_PATH = "/api/v1/_test/verified-student"
UNVERIFIED_MESSAGE = "Your ID check isn't approved yet."


@pytest.fixture(autouse=True)
def _guarded_route(test_app: FastAPI) -> None:
    @test_app.get(GUARDED_PATH)
    async def _guarded(student: VerifiedStudent) -> dict[str, str]:
        return {"id": str(student.id)}


async def test_an_approved_complete_student_passes(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)

    resp = await client_as(student).get(GUARDED_PATH)

    assert resp.status_code == 200
    assert resp.json() == {"id": str(student.id)}


@pytest.mark.parametrize("status", [VerificationStatus.PENDING, VerificationStatus.REVOKED])
async def test_pending_and_revoked_students_get_account_unverified(
    db_session: AsyncSession, client_as: ClientAs, status: VerificationStatus
) -> None:
    student = await make_student(db_session, status=status)

    resp = await client_as(student).get(GUARDED_PATH)

    assert resp.status_code == 403
    assert resp.json() == {"error_code": "ACCOUNT_UNVERIFIED", "message": UNVERIFIED_MESSAGE}


async def test_an_incomplete_approved_student_gets_account_unverified(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(
        db_session, with_id_card=False, verified_until=today_ist() + timedelta(days=30)
    )

    resp = await client_as(student).get(GUARDED_PATH)

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "ACCOUNT_UNVERIFIED"


async def test_a_lapsed_approval_is_refused_before_the_nightly_sweep(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    yesterday = today_ist() - timedelta(days=1)
    student = await make_student(
        db_session, status=VerificationStatus.APPROVED, verified_until=yesterday
    )

    resp = await client_as(student).get(GUARDED_PATH)

    assert resp.status_code == 403
    assert resp.json() == {
        "error_code": "ACCOUNT_UNVERIFIED",
        "message": f"Your access ended on {yesterday.day} {yesterday:%B %Y}.",
    }


async def test_verified_until_today_still_passes(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session, verified_until=today_ist())

    assert (await client_as(student).get(GUARDED_PATH)).status_code == 200


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_staff_are_refused_with_forbidden_role(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)

    resp = await client_as(staff).get(GUARDED_PATH)

    assert resp.status_code == 403
    assert resp.json()["error_code"] == "FORBIDDEN_ROLE"


async def test_no_session_is_unauthenticated(test_app: FastAPI) -> None:
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=test_app), base_url=TEST_BASE_URL
    ) as anonymous:
        resp = await anonymous.get(GUARDED_PATH)

    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"


async def test_a_status_change_applies_on_the_next_request(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    student = await make_student(db_session)
    client = client_as(student)
    assert (await client.get(GUARDED_PATH)).status_code == 200

    student.verification_status = VerificationStatus.REVOKED
    await db_session.flush()

    assert (await client.get(GUARDED_PATH)).status_code == 403


async def test_assert_can_book_uses_the_row_loaded_from_the_database(
    db_session: AsyncSession,
) -> None:
    until = today_ist() + timedelta(days=10)
    student = await make_student(db_session, verified_until=until)

    assert_can_book(student, until)
    with pytest.raises(ApiError) as caught:
        assert_can_book(student, until + timedelta(days=1))

    assert caught.value.status_code == 403
    assert caught.value.error_code == "ACCOUNT_UNVERIFIED"
