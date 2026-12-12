"""Attacks on the email outbox worker against real PostgreSQL (#74).

Hostile sender errors, crashes and hangs mid-send, the throttle windows to the microsecond, real
signals and log contents. Every test commits for real (``committed_db``); the sender is a fake.
"""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.models import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.repositories.email_outbox import enqueue_email
from app.services.email.sender import (
    PermanentEmailError,
    QuotaExceededError,
    TemporaryEmailError,
)
from app.worker import outbox as outbox_module
from app.worker.outbox import OutboxWorker
from tests.conftest import CommittedDb
from tests.fake_email import FakeClock, FakeEmailSender, make_settings, stub_renderers  # noqa: F401

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.usefixtures("stub_renderers")]

T0 = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


def _factory(db: CommittedDb) -> async_sessionmaker[AsyncSession]:
    return async_sessionmaker(db.engine, expire_on_commit=False)


async def _queue(db: CommittedDb, *, count: int = 1, prefix: str = "student") -> list[str]:
    addresses = [f"{prefix}{i}@ahduni.edu.in" for i in range(count)]
    async with db.session() as session:
        for i, address in enumerate(addresses):
            email = await enqueue_email(
                session,
                to_email=address,
                template=EmailTemplate.VERIFICATION_APPROVED,
                payload={"first_name": "Privatename"},
            )
            email.next_attempt_at = T0
            email.created_at = T0.replace(microsecond=i)
        await session.commit()
    return addresses


async def _rows(db: CommittedDb) -> list[EmailOutbox]:
    async with db.session() as session:
        result = await session.execute(select(EmailOutbox).order_by(EmailOutbox.created_at))
        return list(result.scalars())


def _worker(
    db: CommittedDb, sender: FakeEmailSender, clock: FakeClock, **settings: object
) -> OutboxWorker:
    return OutboxWorker(_factory(db), sender, make_settings(**settings), clock=clock)


# --- hostile error text ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "status", "attempts"),
    [
        (PermanentEmailError("5.1.1 bad\x00reply", smtp_code=550), EmailStatus.FAILED, 1),
        (TemporaryEmailError("4.3.0 try\x00later", smtp_code=451), EmailStatus.PENDING, 1),
        (QuotaExceededError("5.4.5 quota\x00", smtp_code=550), EmailStatus.PENDING, 0),
    ],
    ids=["permanent", "temporary", "quota"],
)
async def test_a_nul_in_the_server_reply_is_recorded_not_a_poison_row(
    committed_db: CommittedDb, error: Exception, status: EmailStatus, attempts: int
) -> None:
    # PostgreSQL TEXT cannot hold NUL. If last_error kept it, the row update would fail, the
    # row would stay due with its attempts unchanged and be sent again on every tick, forever.
    await _queue(committed_db)
    sender = FakeEmailSender([error])

    result = await _worker(committed_db, sender, FakeClock(T0)).tick()

    assert result.processed == 1
    (row,) = await _rows(committed_db)
    assert (row.status, row.attempts) == (status, attempts)
    assert row.last_error is not None
    assert "\x00" not in row.last_error


# --- a send that outlasts the claim transaction ----------------------------------------------


async def test_a_send_slower_than_the_idle_transaction_timeout_is_a_counted_temporary_failure(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The worker connects as the app role, whose idle_in_transaction_session_timeout is 30 s
    # (security.md), and the claim transaction sits idle while the email is sent. A send that
    # outlasted it would lose the row update: no attempt counted, and the email sent again on
    # every tick. Scaled down here: the database gives up after 1.5 s, the send needs 3 s.
    monkeypatch.setattr(outbox_module, "SEND_TIMEOUT_SECONDS", 0.5)
    await _queue(committed_db)
    engine = create_async_engine(
        committed_db.engine.url,
        poolclass=NullPool,
        connect_args={"server_settings": {"idle_in_transaction_session_timeout": "1500"}},
    )
    sender = FakeEmailSender(delay=3)
    worker = OutboxWorker(
        async_sessionmaker(engine, expire_on_commit=False),
        sender,
        make_settings(),
        clock=FakeClock(T0),
    )
    try:
        result = await worker.tick()
    finally:
        await engine.dispose()

    assert result.processed == 1
    (row,) = await _rows(committed_db)
    assert (row.status, row.attempts) == (EmailStatus.PENDING, 1)
    assert row.last_error == "TemporaryEmailError: The send did not finish within 0.5 seconds."
    assert row.next_attempt_at > T0  # backoff applies like any temporary failure
    assert sender.sent == []  # the fake was cut off before it finished
