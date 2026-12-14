"""The ops CLI and the retry-then-send path against real PostgreSQL (#81)."""

import uuid
from datetime import UTC, datetime

import pytest
from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.models import AuditLog, EmailOutbox
from app.models.enums import AuditAction, EmailStatus, EmailTemplate
from app.services.email_outbox_admin import retry_email
from app.worker import outbox_cli
from app.worker.outbox import OutboxWorker
from tests.conftest import CommittedDb, db_test_url, make_test_config
from tests.fake_email import FakeClock, FakeEmailSender, make_settings, stub_renderers  # noqa: F401

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.usefixtures("stub_renderers")]

T0 = datetime(2026, 12, 14, 12, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def _cli_uses_the_test_database(monkeypatch: pytest.MonkeyPatch) -> None:
    config = make_test_config(DATABASE_URL=SecretStr(db_test_url()))
    monkeypatch.setattr(outbox_cli, "get_config", lambda: config)


async def _seed(db: CommittedDb) -> dict[str, uuid.UUID]:
    ids: dict[str, uuid.UUID] = {}
    async with db.session() as session:
        for name, status, created in (
            ("old_failed", EmailStatus.FAILED, datetime(2026, 11, 1, tzinfo=UTC)),
            ("new_failed", EmailStatus.FAILED, datetime(2026, 12, 10, tzinfo=UTC)),
            ("sent", EmailStatus.SENT, datetime(2026, 12, 10, tzinfo=UTC)),
        ):
            row = EmailOutbox(
                to_email=f"{name}@ahduni.edu.in",
                template=EmailTemplate.VERIFICATION_APPROVED,
                payload={"first_name": "Riya"},
                status=status,
                attempts=8 if status == EmailStatus.FAILED else 1,
                last_error="PermanentEmailError smtp_code=550: nope"
                if status == EmailStatus.FAILED
                else None,
                created_at=created,
            )
            session.add(row)
            await session.flush()
            ids[name] = row.id
        await session.commit()
    return ids


async def _statuses(db: CommittedDb) -> dict[str, EmailStatus]:
    async with db.session() as session:
        rows = (await session.execute(select(EmailOutbox))).scalars()
        return {row.to_email.split("@")[0]: row.status for row in rows}


async def _run(*argv: str) -> int:
    return await outbox_cli._run(outbox_cli.build_parser().parse_args(argv))


async def test_list_masks_recipients_unless_asked(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    await _seed(committed_db)

    assert await _run("list", "--status", "FAILED") == 0
    masked = capsys.readouterr().out
    assert "n***@ahduni.edu.in" in masked
    assert "new_failed@" not in masked
    assert "The mail server didn't accept this address" in masked
    assert "nope" not in masked
    assert "Riya" not in masked
    assert "2 of 2 emails" in masked

    assert await _run("list", "--status", "FAILED", "--since", "2026-12-01", "--show-emails") == 0
    shown = capsys.readouterr().out
    assert "new_failed@ahduni.edu.in" in shown
    assert "old_failed" not in shown


async def test_stats_prints_the_summary_numbers(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    await _seed(committed_db)

    assert await _run("stats") == 0

    out = capsys.readouterr().out
    assert "failed_last_7_days:" in out
    assert "sent_last_24h: 0 of 400" in out


async def test_retry_one_then_the_worker_sends_it(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    ids = await _seed(committed_db)

    assert await _run("retry", str(ids["new_failed"])) == 0
    assert await _run("retry", str(ids["sent"])) == 0

    out = capsys.readouterr().out
    assert f"{ids['new_failed']} is PENDING (attempts=0)" in out
    assert f"{ids['sent']} is SENT (attempts=1)" in out
    statuses = await _statuses(committed_db)
    assert (statuses["new_failed"], statuses["old_failed"], statuses["sent"]) == (
        EmailStatus.PENDING,
        EmailStatus.FAILED,
        EmailStatus.SENT,
    )
    sender = FakeEmailSender()
    worker = OutboxWorker(
        async_sessionmaker(committed_db.engine, expire_on_commit=False),
        sender,
        make_settings(),
        clock=FakeClock(datetime(2099, 1, 1, tzinfo=UTC)),
    )
    await worker.tick()
    assert sender.recipients == ["new_failed@ahduni.edu.in"]
    async with committed_db.session() as session:
        [audit] = (await session.execute(select(AuditLog))).scalars()
    assert audit.action_type == AuditAction.EMAIL_RETRIED
    assert audit.actor_id is None
    assert audit.details["source"] == "cli"


async def test_retry_all_failed_since_a_date(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    await _seed(committed_db)

    assert await _run("retry", "--all-failed", "--since", "2026-12-01") == 0

    assert "Retried 1 failed emails." in capsys.readouterr().out
    statuses = await _statuses(committed_db)
    assert (statuses["new_failed"], statuses["old_failed"]) == (
        EmailStatus.PENDING,
        EmailStatus.FAILED,
    )


async def test_retry_of_an_unknown_id_exits_1(
    committed_db: CommittedDb, capsys: pytest.CaptureFixture[str]
) -> None:
    assert await _run("retry", str(uuid.uuid4())) == 1
    assert "No email with id" in capsys.readouterr().err


def test_retry_arguments_are_checked_before_touching_the_database() -> None:
    for argv in (
        ["retry"],
        ["retry", "--all-failed"],
        [
            "retry",
            str(uuid.uuid4()),
            "--all-failed",
            "--since",
            "2026-12-01",
        ],
    ):
        with pytest.raises(SystemExit) as raised:
            outbox_cli.main(argv)
        assert raised.value.code == 2


async def test_the_service_retry_commits_for_the_cli_path(committed_db: CommittedDb) -> None:
    ids = await _seed(committed_db)
    async with committed_db.session() as session:
        item = await retry_email(session, actor=None, email_id=ids["old_failed"], now=T0)
    assert item.status == EmailStatus.PENDING
    assert (await _statuses(committed_db))["old_failed"] == EmailStatus.PENDING
