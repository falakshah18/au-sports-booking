"""Activity log exports through the app's real ``get_session`` (no test override), committed rows.

The CSV and Excel bodies are produced after the route returns, from the request's session, and
every 500-row batch looks up its targets' names on that same session while the server-side cursor
is still open. This checks both work outside the test transaction and that every row arrives with
a live label.
"""

import csv
import io
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from openpyxl import load_workbook
from sqlalchemy.ext.asyncio import AsyncEngine, async_sessionmaker

from app.auth.session import SESSION_COOKIE, create_session_token
from app.core.config import AppConfig
from app.main import create_app
from app.models import AuditLog
from app.models.enums import AuditAction, AuditTarget, Role
from tests.conftest import TEST_BASE_URL, TEST_COOKIE_DOMAIN, CommittedDb
from tests.factories import make_settings, make_sport, make_staff

pytestmark = [pytest.mark.db, pytest.mark.slow]

PATH = "/api/v1/admin/audit-logs"
BASE = datetime(2026, 12, 11, 10, 30, tzinfo=UTC)
ROWS = 1_234  # more than two 500-row batches of the server-side cursor


@pytest.mark.parametrize("fmt", ["csv", "xlsx"])
async def test_an_export_streams_every_row_from_the_real_session(
    committed_db: CommittedDb, migrated_engine: AsyncEngine, test_config: AppConfig, fmt: str
) -> None:
    async with committed_db.session() as session:
        await make_settings(session)
        admin = await make_staff(session, role=Role.ADMIN, full_name="Ravi Kumar")
        sports = [await make_sport(session, name=f"Sport {n:02d}") for n in range(7)]
        session.add_all(
            AuditLog(
                actor_id=admin.id,
                actor_role=Role.ADMIN.value,
                action_type=AuditAction.SPORT_CREATED.value,
                target_type=AuditTarget.SPORT.value,
                target_id=str(sports[n % len(sports)].id),
                details={},
                created_at=BASE - timedelta(seconds=n),
            )
            for n in range(ROWS)
        )
        await session.commit()
        admin_id = admin.id

    app = create_app(test_config)
    app.state.config = test_config
    app.state.session_factory = async_sessionmaker(migrated_engine, expire_on_commit=False)
    token, _ = create_session_token(admin_id, test_config)
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url=TEST_BASE_URL
    ) as client:
        client.cookies.set(SESSION_COOKIE, token, domain=TEST_COOKIE_DOMAIN)
        response = await client.get(PATH, params={"format": fmt})

    assert response.status_code == 200, response.text
    rows: list[list[object]]
    if fmt == "csv":
        rows = [list(r) for r in csv.reader(io.StringIO(response.content.decode("utf-8-sig")))]
    else:
        sheet = load_workbook(io.BytesIO(response.content)).active
        assert sheet is not None
        rows = [list(r) for r in sheet.iter_rows(values_only=True)]
    assert len(rows) == ROWS + 1
    for row in rows[1:]:
        assert row[1:3] == ["Ravi Kumar", "Admin"]
        assert str(row[3]).startswith("Ravi Kumar added the sport Sport 0"), row[3]
