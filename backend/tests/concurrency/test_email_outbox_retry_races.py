"""The email retry (#81) against the worker, a second retry, a failed audit write and the CLI.

A row lock held in a separate transaction stands in for the worker sending that email (it holds
the row ``FOR UPDATE`` while the send runs); PostgreSQL reports the waiter in
``pg_stat_activity``, so nothing relies on timing.
"""

import asyncio
import uuid
from datetime import UTC, datetime

import pytest
from pydantic import SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, EmailOutbox
from app.models.enums import AuditAction, EmailStatus, EmailTemplate
from app.services import email_outbox_admin as service
from app.worker import outbox_cli
from tests.concurrency.harness import wait_until_lock_waiters
from tests.conftest import CommittedDb, db_test_url, make_test_config, run_concurrently

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

NOW = datetime(2026, 12, 14, 6, 30, tzinfo=UTC)  # 12:00 IST
LOCK_ROW = text("SELECT id FROM email_outbox WHERE id = :id FOR UPDATE")


async def _row(db: CommittedDb, status: EmailStatus, *, created: datetime = NOW) -> uuid.UUID:
    async with db.session() as session:
        row = EmailOutbox(
            to_email="riya@ahduni.edu.in",
            template=EmailTemplate.VERIFICATION_APPROVED,
            payload={"first_name": "Riya"},
            status=status,
            attempts=8 if status is EmailStatus.FAILED else 3,
            last_error="TemporaryEmailError: down" if status is EmailStatus.FAILED else None,
            created_at=created,
        )
        session.add(row)
        await session.commit()
        return row.id


async def _state(db: CommittedDb, email_id: uuid.UUID) -> tuple[EmailStatus, int, int]:
    async with db.session() as session:
        row = await session.get(EmailOutbox, email_id)
        assert row is not None
        audits = await session.scalar(
            select(func.count())
            .select_from(AuditLog)
            .where(AuditLog.action_type == AuditAction.EMAIL_RETRIED)
        )
        return row.status, row.attempts, int(audits or 0)


async def _retry(db: CommittedDb, email_id: uuid.UUID) -> EmailStatus:
    async with db.session() as session:
        item = await service.retry_email(session, actor=None, email_id=email_id, now=NOW)
        return item.status


async def test_two_retries_at_once_reset_the_row_once_and_write_one_audit_row(
    committed_db: CommittedDb,
) -> None:
    email_id = await _row(committed_db, EmailStatus.FAILED)

    results = await run_concurrently(*(_retry(committed_db, email_id) for _ in range(5)))

    assert results == [EmailStatus.PENDING] * 5
    assert await _state(committed_db, email_id) == (EmailStatus.PENDING, 0, 1)


@pytest.mark.parametrize(
    ("worker_outcome", "expected"),
    [
        # The send went out while the Super admin clicked: nothing to retry, no audit row.
        (EmailStatus.SENT, (EmailStatus.SENT, 4, 0)),
        # The last attempt failed while the Super admin clicked: the retry sees FAILED and resets.
        (EmailStatus.FAILED, (EmailStatus.PENDING, 0, 1)),
    ],
)
async def test_a_retry_waits_for_the_email_the_worker_is_sending(
    committed_db: CommittedDb,
    worker_outcome: EmailStatus,
    expected: tuple[EmailStatus, int, int],
) -> None:
    email_id = await _row(committed_db, EmailStatus.PENDING)
    worker: AsyncSession
    async with committed_db.session() as worker:
        await worker.execute(LOCK_ROW, {"id": email_id})
        retry = asyncio.create_task(_retry(committed_db, email_id))
        await wait_until_lock_waiters(committed_db.engine, 1)
        assert not retry.done()
        row = await worker.get(EmailOutbox, email_id)
        assert row is not None
        row.status = worker_outcome
        row.attempts += 1
        if worker_outcome is EmailStatus.SENT:
            row.sent_at = NOW
        await worker.commit()

    assert await asyncio.wait_for(retry, timeout=10) == expected[0]
    assert await _state(committed_db, email_id) == expected


async def test_a_failed_audit_write_leaves_the_email_failed(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The reset and its audit row commit together, or not at all."""
    email_id = await _row(committed_db, EmailStatus.FAILED)

    async def broken_audit(*args: object, **kwargs: object) -> None:
        raise RuntimeError("audit_logs is unavailable")

    monkeypatch.setattr(service, "record_audit", broken_audit)

    with pytest.raises(RuntimeError):
        await _retry(committed_db, email_id)
    with pytest.raises(RuntimeError):
        async with committed_db.session() as session:
            await service.retry_failed(session, since=None, now=NOW)

    assert await _state(committed_db, email_id) == (EmailStatus.FAILED, 8, 0)


@pytest.fixture
def _cli_uses_the_test_database(monkeypatch: pytest.MonkeyPatch) -> None:
    config = make_test_config(DATABASE_URL=SecretStr(db_test_url()))
    monkeypatch.setattr(outbox_cli, "get_config", lambda: config)


@pytest.mark.usefixtures("_cli_uses_the_test_database")
async def test_the_cli_takes_the_first_day_python_knows(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    created = datetime(2001, 1, 1, tzinfo=UTC)
    email_id = await _row(committed_db, EmailStatus.FAILED, created=created)

    parse = outbox_cli.build_parser().parse_args
    assert await outbox_cli._run(parse(["list", "--since", "0001-01-01"])) == 0
    assert "1 of 1 emails" in capsys.readouterr().out
    assert await outbox_cli._run(parse(["retry", "--all-failed", "--since", "0001-01-01"])) == 0
    assert "Retried 1 failed emails." in capsys.readouterr().out
    assert await outbox_cli._run(parse(["list", "--since", "9999-12-31"])) == 0
    assert "0 of 0 emails" in capsys.readouterr().out

    assert await _state(committed_db, email_id) == (EmailStatus.PENDING, 0, 1)


@pytest.mark.usefixtures("_cli_uses_the_test_database")
async def test_the_cli_retries_a_flood_of_failures_one_audit_row_each(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    async with committed_db.session() as session:
        session.add_all(
            EmailOutbox(
                to_email=f"s{n}@ahduni.edu.in",
                template=EmailTemplate.VERIFICATION_APPROVED,
                payload={},
                status=EmailStatus.FAILED,
                attempts=8,
                created_at=NOW,
            )
            for n in range(300)
        )
        await session.commit()

    parse = outbox_cli.build_parser().parse_args
    assert await outbox_cli._run(parse(["retry", "--all-failed", "--since", "2026-12-14"])) == 0
    assert "Retried 300 failed emails." in capsys.readouterr().out
    assert await outbox_cli._run(parse(["retry", "--all-failed", "--since", "2026-12-14"])) == 0
    assert "Retried 0 failed emails." in capsys.readouterr().out

    async with committed_db.session() as session:
        statuses = (await session.execute(select(EmailOutbox.status).distinct())).scalars().all()
        audits = await session.scalar(select(func.count()).select_from(AuditLog))
    assert statuses == [EmailStatus.PENDING]
    assert audits == 300
