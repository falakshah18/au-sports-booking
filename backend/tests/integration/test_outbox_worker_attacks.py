"""Attacks on the email outbox worker against real PostgreSQL (#74).

Hostile sender errors, crashes and hangs mid-send, the throttle windows to the microsecond, real
signals and log contents. Every test commits for real (``committed_db``); the sender is a fake.
"""

from datetime import UTC, datetime

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.repositories.email_outbox import enqueue_email
from app.services.email.sender import (
    PermanentEmailError,
    QuotaExceededError,
    TemporaryEmailError,
)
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
