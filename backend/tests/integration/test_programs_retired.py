"""Programmes are no longer collected (sports office feedback, migration 0014).

``GET /api/v1/programs`` is gone; the ``programs`` table stays for old data but nothing in the API
reads it.
"""

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import VerificationStatus
from tests.conftest import ClientAs
from tests.factories import make_program, make_staff, make_student

pytestmark = pytest.mark.db


async def test_the_programme_list_route_is_gone(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_program(db_session, name="BTech")
    student = await make_student(db_session, status=VerificationStatus.PENDING, with_id_card=False)
    staff = await make_staff(db_session)

    for user in (student, staff):
        resp = await client_as(user).get("/api/v1/programs")
        assert resp.status_code == 404
        assert "BTech" not in resp.text
