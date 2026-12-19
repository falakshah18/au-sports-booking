"""``POST /api/v1/internal/tick``: Cloud Scheduler wakes the worker's duties (ADR-016).

The route is on the public Cloud Run URL, so everything rests on the caller check. Without the
two ``TICK_*`` settings (Compose, CI, development: the worker process runs instead) it does not
exist. With them, only a request whose bearer token the caller verifier accepts reaches the
runner; there is no cookie, Origin or CSRF involved, and it is not in the public API schema.
"""

from collections.abc import AsyncIterator
from datetime import UTC, datetime

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.internal import get_scheduler_caller_verifier, get_tick_runner
from app.auth.scheduler_caller import InvalidSchedulerTokenError, SchedulerUnavailableError
from app.core.config import AppConfig
from app.main import create_app
from app.models import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.repositories.email_outbox import enqueue_email
from app.worker.tick import TickReport, build_tick_runner
from tests.conftest import CommittedDb, make_test_config
from tests.fake_email import APPROVED_PAYLOAD, FakeEmailSender, stub_renderers  # noqa: F401

pytestmark = pytest.mark.db

URL = "/api/v1/internal/tick"
AUDIENCE = "https://api-abc-el.a.run.app/api/v1/internal/tick"
CALLER = "sports-scheduler@sportsbooking-ahduni.iam.gserviceaccount.com"


class StubVerifier:
    def __init__(self, error: Exception | None = None) -> None:
        self.error = error
        self.tokens: list[str] = []

    async def verify(self, token: str) -> None:
        self.tokens.append(token)
        if self.error is not None:
            raise self.error


class StubRunner:
    def __init__(self) -> None:
        self.calls = 0

    async def run(self) -> TickReport:
        self.calls += 1
        return TickReport(jobs_run=["sweep_orphan_id_cards"], emails_processed=2)


def tick_config() -> AppConfig:
    return make_test_config(TICK_AUDIENCE=AUDIENCE, TICK_CALLER_EMAIL=CALLER)


@pytest.fixture
async def wired(
    db_session: AsyncSession,
) -> AsyncIterator[tuple[httpx.AsyncClient, StubVerifier, StubRunner, FastAPI]]:
    app = create_app(tick_config())
    verifier, runner = StubVerifier(), StubRunner()
    app.dependency_overrides[get_scheduler_caller_verifier] = lambda: verifier
    app.dependency_overrides[get_tick_runner] = lambda: runner
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        yield client, verifier, runner, app


async def test_runs_one_pass_for_the_scheduler(wired: tuple) -> None:  # type: ignore[type-arg]
    client, verifier, runner, _ = wired
    response = await client.post(URL, headers={"Authorization": "Bearer good"})
    assert response.status_code == 200
    assert response.json() == {
        "jobs_run": ["sweep_orphan_id_cards"],
        "emails_processed": 2,
        "email_paused": False,
        "busy": False,
    }
    assert verifier.tokens == ["good"]
    assert runner.calls == 1
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    "headers",
    [{}, {"Authorization": ""}, {"Authorization": "Basic abc"}, {"Authorization": "Bearer "}],
    ids=["none", "empty", "basic", "bearer without token"],
)
async def test_no_bearer_token_is_401_and_runs_nothing(wired: tuple, headers: dict) -> None:  # type: ignore[type-arg]
    client, verifier, runner, _ = wired
    response = await client.post(URL, headers=headers)
    assert response.status_code == 401
    assert response.json()["error_code"] == "UNAUTHENTICATED"
    assert verifier.tokens == []
    assert runner.calls == 0


async def test_a_token_that_is_not_the_schedulers_is_403(wired: tuple) -> None:  # type: ignore[type-arg]
    client, verifier, runner, _ = wired
    verifier.error = InvalidSchedulerTokenError()
    response = await client.post(URL, headers={"Authorization": "Bearer forged"})
    assert response.status_code == 403
    assert response.json()["error_code"] == "FORBIDDEN"
    assert runner.calls == 0


async def test_google_unreachable_is_503_so_the_scheduler_retries(wired: tuple) -> None:  # type: ignore[type-arg]
    client, verifier, runner, _ = wired
    verifier.error = SchedulerUnavailableError()
    response = await client.post(URL, headers={"Authorization": "Bearer good"})
    assert response.status_code == 503
    assert response.json()["error_code"] == "SERVICE_UNAVAILABLE"
    assert runner.calls == 0


async def test_needs_no_origin_cookie_or_csrf_token_and_ignores_them(wired: tuple) -> None:  # type: ignore[type-arg]
    # Cloud Scheduler sends none of them; the bearer token is the whole check.
    client, _, runner, _ = wired
    client.cookies.set("__session", "not-a-session")
    response = await client.post(
        URL, headers={"Authorization": "Bearer good", "Origin": "https://evil.example"}
    )
    assert response.status_code == 200
    assert runner.calls == 1


@pytest.mark.parametrize("method", ["GET", "PUT", "DELETE"])
async def test_only_post(wired: tuple, method: str) -> None:  # type: ignore[type-arg]
    # Only POST is exempt from the CSRF checks; other mutations without an Origin stop there.
    client, _, runner, _ = wired
    response = await client.request(method, URL, headers={"Authorization": "Bearer good"})
    assert response.status_code == (405 if method == "GET" else 403)
    assert runner.calls == 0


async def test_is_not_in_the_public_api_schema(wired: tuple) -> None:  # type: ignore[type-arg]
    _, _, _, app = wired
    assert "/api/v1/internal/tick" not in app.openapi()["paths"]


async def test_does_not_exist_without_the_tick_settings(db_session: AsyncSession) -> None:
    app = create_app(make_test_config())
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.post(URL, headers={"Authorization": "Bearer anything"})
    assert response.status_code == 404


def test_the_two_settings_come_together() -> None:
    with pytest.raises(ValueError, match="TICK_AUDIENCE and TICK_CALLER_EMAIL"):
        make_test_config(TICK_AUDIENCE=AUDIENCE)
    with pytest.raises(ValueError, match="TICK_AUDIENCE and TICK_CALLER_EMAIL"):
        make_test_config(TICK_CALLER_EMAIL=CALLER)


def test_the_audience_must_be_an_https_url() -> None:
    with pytest.raises(ValueError, match="TICK_AUDIENCE"):
        make_test_config(TICK_AUDIENCE="api-abc.a.run.app", TICK_CALLER_EMAIL=CALLER)


@pytest.mark.slow
@pytest.mark.usefixtures("stub_renderers")
async def test_the_real_runner_sends_a_queued_email_and_runs_the_due_jobs(
    committed_db: CommittedDb,
) -> None:
    async with committed_db.session() as session:
        email = await enqueue_email(
            session,
            to_email="student0@ahduni.edu.in",
            template=EmailTemplate.VERIFICATION_APPROVED,
            payload=APPROVED_PAYLOAD,
        )
        email.next_attempt_at = datetime(2000, 1, 1, tzinfo=UTC)
        await session.commit()

    sender = FakeEmailSender()
    runner = build_tick_runner(committed_db.engine, sender, make_test_config())
    report = await runner.run()

    assert report.emails_processed == 1
    assert sender.recipients == ["student0@ahduni.edu.in"]
    async with committed_db.session() as session:
        status = await session.scalar(select(EmailOutbox.status))
    assert status is EmailStatus.SENT
