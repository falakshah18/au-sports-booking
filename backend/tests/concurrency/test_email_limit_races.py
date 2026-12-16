"""Several outbox workers at once never pass the daily or the per-minute limit (#154).

Every worker reads how many emails were sent, works out its budget, then sends. Read at the same
moment, two workers each see room for the last email and both send it, unless the budget is
checked again under a lock that the sends also hold. Each worker here has its own database
connection and its own (slow) sender, so their sends overlap.
"""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.models import EmailOutbox
from app.models.enums import EmailStatus, EmailTemplate
from app.repositories.email_outbox import enqueue_email
from app.worker.outbox import OutboxWorker
from tests.conftest import CommittedDb, run_concurrently
from tests.fake_email import (  # noqa: F401
    APPROVED_PAYLOAD,
    FakeClock,
    FakeEmailSender,
    make_settings,
    stub_renderers,
)

pytestmark = [
    pytest.mark.db,
    pytest.mark.slow,
    pytest.mark.concurrency,
    pytest.mark.concurrency_fast,
    pytest.mark.usefixtures("stub_renderers"),
]

T0 = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


async def _queue(db: CommittedDb, count: int) -> None:
    async with db.session() as session:
        for i in range(count):
            email = await enqueue_email(
                session,
                to_email=f"student{i}@ahduni.edu.in",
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


async def _sent_count(db: CommittedDb) -> int:
    async with db.session() as session:
        return int(
            await session.scalar(
                select(func.count())
                .select_from(EmailOutbox)
                .where(EmailOutbox.status == EmailStatus.SENT)
            )
            or 0
        )


async def _run_workers(
    db: CommittedDb, workers: int, **limits: int
) -> tuple[list[FakeEmailSender], list[object]]:
    senders = [FakeEmailSender(delay=0.05) for _ in range(workers)]
    clock = FakeClock(T0)
    ticks = [
        OutboxWorker(
            async_sessionmaker(db.engine, expire_on_commit=False),
            sender,
            make_settings(batch_size=100, **limits),
            clock=clock,
        ).tick()
        for sender in senders
    ]
    return senders, await run_concurrently(*ticks)


@pytest.mark.parametrize(
    ("workers", "daily_limit", "already_sent", "expected_new"),
    [
        (2, 5, 4, 1),  # one email of room, two workers see it
        (2, 5, 0, 5),
        (3, 400, 399, 1),  # the default limit at its edge
        (3, 5, 5, 0),
    ],
)
async def test_workers_together_never_pass_the_daily_limit(
    committed_db: CommittedDb,
    workers: int,
    daily_limit: int,
    already_sent: int,
    expected_new: int,
) -> None:
    await _insert_sent(committed_db, already_sent, sent_at=T0 - timedelta(hours=1))
    await _queue(committed_db, 20)

    senders, outcomes = await _run_workers(committed_db, workers, daily_limit=daily_limit)

    assert not [o for o in outcomes if isinstance(o, BaseException)], outcomes
    recipients = [to for sender in senders for to in sender.recipients]
    assert len(recipients) == len(set(recipients)) == expected_new  # none sent twice
    assert (
        await _sent_count(committed_db)
        == already_sent + expected_new
        <= max(daily_limit, already_sent)
    )


async def test_workers_together_never_pass_the_per_minute_limit(committed_db: CommittedDb) -> None:
    await _queue(committed_db, 20)

    senders, outcomes = await _run_workers(committed_db, 3, max_per_minute=4)

    assert not [o for o in outcomes if isinstance(o, BaseException)], outcomes
    assert sum(len(sender.sent) for sender in senders) == 4
    assert await _sent_count(committed_db) == 4


async def test_after_the_window_the_waiting_emails_are_sent_by_any_worker(
    committed_db: CommittedDb,
) -> None:
    await _queue(committed_db, 6)
    senders, _ = await _run_workers(committed_db, 2, daily_limit=4)
    assert sum(len(s.sent) for s in senders) == 4

    later = FakeClock(T0 + timedelta(hours=24, seconds=1))
    sender = FakeEmailSender()
    result = await OutboxWorker(
        async_sessionmaker(committed_db.engine, expire_on_commit=False),
        sender,
        make_settings(daily_limit=4),
        clock=later,
    ).tick()

    assert result.processed == len(sender.sent) == 2
    assert await _sent_count(committed_db) == 6
