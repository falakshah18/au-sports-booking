"""Attacks on the outbox worker with the real SMTP sender and an in-process SMTP server (#145)."""

from collections.abc import Mapping
from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.models import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.repositories.email_outbox import enqueue_email
from app.services.email import render as render_module
from app.services.email.render import RenderedEmail
from app.services.email.smtp import SmtpEmailSender, SmtpSettings
from app.worker.outbox import OutboxWorker
from tests.conftest import CommittedDb
from tests.fake_email import FakeClock, make_settings
from tests.fake_smtp import GOOD_PASSWORD, GOOD_USERNAME, FakeSmtpServer, smtp_server  # noqa: F401

pytestmark = [
    pytest.mark.db,
    pytest.mark.slow,
    pytest.mark.filterwarnings("ignore:Requiring AUTH:UserWarning"),
]

T0 = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def _worker(
    db: CommittedDb, server: FakeSmtpServer, clock: FakeClock, **settings: object
) -> OutboxWorker:
    sender = SmtpEmailSender(
        SmtpSettings(
            host="127.0.0.1",
            port=server.port,
            security="none",
            from_address="AU Sports Booking <sender@example.test>",
            username=GOOD_USERNAME,
            password=GOOD_PASSWORD,
            timeout=5,
        )
    )
    return OutboxWorker(
        async_sessionmaker(db.engine, expire_on_commit=False),
        sender,
        make_settings(redact=(GOOD_PASSWORD,), **settings),
        clock=clock,
    )


async def _queue(db: CommittedDb, to_email: str = "student@ahduni.edu.in") -> None:
    async with db.session() as session:
        email = await enqueue_email(
            session,
            to_email=to_email,
            template=EmailTemplate.VERIFICATION_APPROVED,
            payload={"first_name": "Asha"},
        )
        email.next_attempt_at = T0
        await session.commit()


async def _row(db: CommittedDb) -> EmailOutbox:
    async with db.session() as session:
        return (await session.execute(select(EmailOutbox))).scalar_one()


def _render_with(monkeypatch: pytest.MonkeyPatch, rendered: RenderedEmail) -> None:
    def renderer(_payload: Mapping[str, object]) -> RenderedEmail:
        return rendered

    monkeypatch.setattr(
        render_module, "_RENDERERS", {EmailTemplate.VERIFICATION_APPROVED: renderer}
    )


# --- header injection ------------------------------------------------------------------------


async def test_a_rendered_subject_with_a_line_break_fails_the_row_at_once(
    committed_db: CommittedDb,
    smtp_server: FakeSmtpServer,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The subject carries staff-typed text one day (a court name, a reason); a line break in it
    # must neither inject a header nor burn EMAIL_MAX_ATTEMPTS retries over an hour.
    _render_with(monkeypatch, RenderedEmail("Cancelled\r\nBcc: attacker@evil.test", "body"))
    await _queue(committed_db)

    await _worker(committed_db, smtp_server, FakeClock(T0)).tick()

    row = await _row(committed_db)
    assert (row.status, row.attempts) == (EmailStatus.FAILED, 1)
    assert row.last_error is not None
    assert row.last_error.startswith("PermanentEmailError")
    assert "attacker" not in row.last_error
    assert smtp_server.messages == []


# --- recipient injection ---------------------------------------------------------------------


async def test_a_row_addressed_to_a_list_fails_and_reaches_nobody(
    committed_db: CommittedDb,
    smtp_server: FakeSmtpServer,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # enqueue_email only lowercases the address, so a row can hold anything up to 320 chars.
    _render_with(monkeypatch, RenderedEmail("Approved", "body"))
    await _queue(committed_db, to_email="victim@ahduni.edu.in, attacker@evil.test")

    await _worker(committed_db, smtp_server, FakeClock(T0)).tick()

    row = await _row(committed_db)
    assert (row.status, row.attempts) == (EmailStatus.FAILED, 1)
    assert smtp_server.envelopes == []
