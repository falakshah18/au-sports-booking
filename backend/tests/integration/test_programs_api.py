"""``GET /api/v1/programs`` (#34): the programme list for onboarding and ID-check corrections."""

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Program
from app.models.enums import VerificationStatus
from app.services.programs import list_active_programs
from tests.conftest import ClientAs
from tests.factories import make_program, make_staff, make_student

pytestmark = pytest.mark.db

PATH = "/api/v1/programs"


async def test_lists_active_programmes_by_name(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    imba = await make_program(db_session, name="IMBA", duration_years=5)
    btech = await make_program(db_session, name="BTech")
    await make_program(db_session, name="BArch (closed)", is_active=False)
    student = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)

    resp = await client_as(student).get(PATH)

    assert resp.status_code == 200
    assert resp.headers["cache-control"] == "private, max-age=60"
    assert resp.json() == [
        {"id": btech.id, "name": "BTech", "duration_years": 4},
        {"id": imba.id, "name": "IMBA", "duration_years": 5},
    ]


async def test_no_programmes_is_an_empty_list(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    resp = await client_as(await make_staff(db_session)).get(PATH)

    assert resp.status_code == 200
    assert resp.json() == []


async def test_signed_out_caller_gets_401(
    db_session: AsyncSession, client: httpx.AsyncClient
) -> None:
    await make_program(db_session, name="BTech")

    resp = await client.get(PATH)

    assert resp.status_code == 401
    assert resp.json()["error_code"] == "UNAUTHENTICATED"
    assert "BTech" not in resp.text


async def test_service_returns_orm_rows(db_session: AsyncSession) -> None:
    program = await make_program(db_session, name="BSc")
    await make_program(db_session, name="BCom", is_active=False)

    programs = await list_active_programs(db_session)

    assert programs == [program]
    assert all(isinstance(row, Program) for row in programs)
