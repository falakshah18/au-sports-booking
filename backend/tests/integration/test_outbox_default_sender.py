"""The outbox worker with the default sender settings against a fake SMTP server (#154).

With no ``SMTP_FROM`` / ``SMTP_REPLY_TO`` set (the Mailpit defaults), an email queued through the
real outbox reaches the server from the neutral placeholder sender, with no Reply-To and the
footer that says nobody reads replies; with a Reply-To set, the header and the other footer
appear. The ``EMAIL_DAILY_LIMIT`` default (400) is proved at its boundary, with the rolling
window letting the waiting emails out later.
"""

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import AppConfig
from app.models import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.repositories.email_outbox import enqueue_email
from app.services.email.smtp import SmtpEmailSender, SmtpSettings
from app.worker.outbox import OutboxSettings, OutboxWorker
from tests.conftest import CommittedDb, make_test_config
from tests.fake_email import APPROVED_PAYLOAD, FakeClock, stub_renderers  # noqa: F401
from tests.fake_smtp import FakeSmtpServer

pytestmark = [pytest.mark.db, pytest.mark.slow]

T0 = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)
DEFAULT_FROM = AppConfig.model_fields["SMTP_FROM"].default
DAILY_DEFAULT = AppConfig.model_fields["EMAIL_DAILY_LIMIT"].default


@pytest.fixture
def mailpit_like_server() -> Iterator[FakeSmtpServer]:
    """No login and no TLS, like Mailpit: what the default settings expect."""
    server = FakeSmtpServer(require_auth=False)
    server.start()
    yield server
    server.stop()


def _default_config(server: FakeSmtpServer, **overrides: object) -> AppConfig:
    # Only where the server is changes; every sender and limit setting stays the default.
    # The two minute / batch limits are lifted so the tests below are about the daily limit.
    return make_test_config(SMTP_HOST="127.0.0.1", SMTP_PORT=server.port, **overrides)


def _worker(db: CommittedDb, config: AppConfig, clock: FakeClock) -> OutboxWorker:
    return OutboxWorker(
        async_sessionmaker(db.engine, expire_on_commit=False),
        SmtpEmailSender(SmtpSettings.from_config(config)),
        OutboxSettings.from_config(config),
        clock=clock,
    )


async def _queue(db: CommittedDb, count: int, *, prefix: str = "student") -> None:
    async with db.session() as session:
        for i in range(count):
            email = await enqueue_email(
                session,
                to_email=f"{prefix}{i}@ahduni.edu.in",
                template=EmailTemplate.VERIFICATION_APPROVED,
                payload=APPROVED_PAYLOAD,
            )
            email.next_attempt_at = T0
            email.created_at = T0 + timedelta(seconds=i)
        await session.commit()


async def _insert_sent(db: CommittedDb, count: int, *, sent_at: datetime) -> None:
    async with db.session() as session:
        await session.execute(
            text(
                "INSERT INTO email_outbox "
                "(to_email, template, status, attempts, sent_at, next_attempt_at) "
                "SELECT 'old-' || g || '@ahduni.edu.in', 'VERIFICATION_APPROVED', 'SENT', 1, "
                ":sent_at, :later FROM generate_series(1, :n) AS g"
            ),
            {"n": count, "sent_at": sent_at, "later": T0 + timedelta(days=1)},
        )
        await session.commit()


async def _count(db: CommittedDb, status: EmailStatus) -> int:
    async with db.session() as session:
        return int(
            await session.scalar(
                select(func.count()).select_from(EmailOutbox).where(EmailOutbox.status == status)
            )
            or 0
        )


# --- the default sender through the real outbox ------------------------------------------------


async def test_a_queued_email_goes_out_from_the_neutral_default_with_no_reply_to(
    committed_db: CommittedDb, mailpit_like_server: FakeSmtpServer
) -> None:
    config = _default_config(mailpit_like_server)
    assert config.SMTP_FROM == DEFAULT_FROM and config.SMTP_REPLY_TO is None
    await _queue(committed_db, 1)

    await _worker(committed_db, config, FakeClock(T0)).tick()

    (message,) = mailpit_like_server.messages
    (mailbox,) = message["From"].addresses
    assert (mailbox.display_name, mailbox.addr_spec) == (
        "Ahmedabad University Sports Booking",
        "noreply@example.com",
    )
    assert "ahduni" not in str(message["From"]).lower()
    assert message["To"] == "student0@ahduni.edu.in"
    assert message["Reply-To"] is None
    assert mailpit_like_server.envelopes == [("noreply@example.com", ["student0@ahduni.edu.in"])]
    footer = message.get_body(preferencelist=("plain",)).get_content()  # type: ignore[union-attr]
    assert "Please don't reply to this email" in footer
    assert await _count(committed_db, EmailStatus.SENT) == 1


async def test_a_configured_reply_to_is_sent_and_changes_the_footer(
    committed_db: CommittedDb,
    mailpit_like_server: FakeSmtpServer,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reply_to = "Sports Office <desk@example.test>"
    # The footer reads the process settings (get_config), the sender the config it is given: in
    # a deployment both come from the same environment.
    monkeypatch.setenv("SMTP_REPLY_TO", reply_to)
    config = _default_config(mailpit_like_server, SMTP_REPLY_TO=reply_to)
    await _queue(committed_db, 1)

    await _worker(committed_db, config, FakeClock(T0)).tick()

    (message,) = mailpit_like_server.messages
    assert message["From"].addresses[0].addr_spec == "noreply@example.com"  # still the default
    (reply_to,) = message["Reply-To"].addresses
    assert (reply_to.display_name, reply_to.addr_spec) == ("Sports Office", "desk@example.test")
    footer = message.get_body(preferencelist=("plain",)).get_content()  # type: ignore[union-attr]
    assert "Please don't reply" not in footer
    # The envelope sender stays the From address; Reply-To never becomes the return path.
    assert mailpit_like_server.envelopes[0][0] == "noreply@example.com"


async def test_an_explicit_sender_replaces_the_default_on_the_wire(
    committed_db: CommittedDb, mailpit_like_server: FakeSmtpServer
) -> None:
    config = _default_config(
        mailpit_like_server, SMTP_FROM="Sports Booking <team.sports@gmail.com>"
    )
    await _queue(committed_db, 1)

    await _worker(committed_db, config, FakeClock(T0)).tick()

    (message,) = mailpit_like_server.messages
    assert str(message["From"]) == "Sports Booking <team.sports@gmail.com>"
    assert mailpit_like_server.envelopes[0][0] == "team.sports@gmail.com"


# --- the daily limit, at its boundary ----------------------------------------------------------


@pytest.mark.usefixtures("stub_renderers")
@pytest.mark.parametrize(
    ("already_sent", "reaches_server"),
    [(398, 2), (399, 1), (400, 0), (401, 0)],
)
async def test_the_default_daily_limit_of_400_is_never_passed(
    committed_db: CommittedDb,
    mailpit_like_server: FakeSmtpServer,
    already_sent: int,
    reaches_server: int,
) -> None:
    config = _default_config(mailpit_like_server, EMAIL_MAX_PER_MINUTE=10_000, EMAIL_BATCH_SIZE=500)
    assert config.EMAIL_DAILY_LIMIT == DAILY_DEFAULT == 400
    clock = FakeClock(T0)
    worker = _worker(committed_db, config, clock)
    await _insert_sent(committed_db, already_sent, sent_at=T0 - timedelta(hours=1))
    await _queue(committed_db, 3)

    await worker.tick()
    await worker.tick()  # the budget is read again: still nothing more today

    assert len(mailpit_like_server.messages) == reaches_server
    assert await _count(committed_db, EmailStatus.PENDING) == 3 - reaches_server
    async with committed_db.session() as session:
        waiting = (
            await session.scalars(
                select(EmailOutbox).where(EmailOutbox.status == EmailStatus.PENDING)
            )
        ).all()
    assert all(row.attempts == 0 and row.last_error is None for row in waiting)  # wait, not fail

    # The sends that filled the day leave the rolling 24 hours; the waiting emails go out.
    clock.advance(hours=24)
    await worker.tick()

    assert len(mailpit_like_server.messages) == 3
    assert await _count(committed_db, EmailStatus.PENDING) == 0


@pytest.mark.usefixtures("stub_renderers")
async def test_a_full_day_of_default_limit_reaches_the_server_exactly_400_times(
    committed_db: CommittedDb, mailpit_like_server: FakeSmtpServer
) -> None:
    config = _default_config(mailpit_like_server, EMAIL_MAX_PER_MINUTE=10_000, EMAIL_BATCH_SIZE=50)
    clock = FakeClock(T0)
    worker = _worker(committed_db, config, clock)
    await _queue(committed_db, 403)

    while (await worker.tick()).processed:
        clock.advance(seconds=1)

    recipients = [str(m["To"]) for m in mailpit_like_server.messages]
    assert len(recipients) == len(set(recipients)) == 400
    assert await _count(committed_db, EmailStatus.SENT) == 400
    assert await _count(committed_db, EmailStatus.PENDING) == 3

    clock.advance(hours=25)  # the 25 hours pass; nothing else is queued
    while (await worker.tick()).processed:
        pass

    assert len(mailpit_like_server.messages) == 403
    assert await _count(committed_db, EmailStatus.PENDING) == 0
