"""History exports through the app's real ``get_session`` (no test override), committed rows (#70).

The CSV and Excel bodies are produced after the route returns, from the request's session. This
checks that the session is still open while they stream (FastAPI closes request-scoped
dependencies only after the response is sent) and that every row arrives.
"""

import csv
import io
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.api.deps import get_now
from app.auth.session import SESSION_COOKIE, create_session_token
from app.core.config import AppConfig
from app.core.time import IST
from app.main import create_app
from app.models import Booking
from app.models.enums import BookingStatus, Role
from tests.conftest import TEST_BASE_URL, TEST_COOKIE_DOMAIN, CommittedDb
from tests.factories import make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]

PATH = "/api/v1/admin/bookings/history"
NOW = datetime(2026, 12, 11, 11, 35, tzinfo=UTC)
PAST = datetime(2026, 12, 11, 8, 30, tzinfo=UTC)
ROWS = 1_234  # more than two 500-row batches of the server-side cursor


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
async def test_an_export_streams_every_row_from_the_real_session(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig, fmt: str
) -> None:
    async with committed_db.session() as session:
        await make_settings(session)
        admin = await make_staff(session, role=Role.VIEW_ONLY)
        student = await make_student(session)
        court = await make_venue(session)
        session.add_all(
            Booking(
                user_id=student.id,
                venue_id=court.id,
                sport_id=court.sport_id,
                booking_date=PAST.astimezone(IST).date(),
                start_time=PAST + timedelta(seconds=n),
                end_time=PAST + timedelta(hours=1, seconds=n),
                spot_no=1,
                status=BookingStatus.CANCELLED_BY_USER,
            )
            for n in range(ROWS)
        )
        await session.commit()
        admin_id = admin.id

    app = create_app(test_config)
    app.state.config = test_config
    app.state.session_factory = async_sessionmaker(migrated_engine, expire_on_commit=False)
    app.dependency_overrides[get_now] = lambda: NOW.astimezone(IST)
    token, _ = create_session_token(admin_id, test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url=TEST_BASE_URL
    ) as client:
        client.cookies.set(SESSION_COOKIE, token, domain=TEST_COOKIE_DOMAIN)
        response = await client.get(PATH, params={"format": fmt})

    assert response.status_code == 200, response.text
    if fmt == "csv":
        rows = list(csv.reader(io.StringIO(response.content.decode("utf-8-sig"))))
    else:
        sheet = load_workbook(io.BytesIO(response.content)).active
        assert sheet is not None
        rows = [list(r) for r in sheet.iter_rows(values_only=True)]
    assert len(rows) == ROWS + 1
    assert len({row[0] for row in rows[1:]}) == ROWS
