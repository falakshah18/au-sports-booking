"""ID decision emails with real transactions and the real worker (#76).

An email is queued in the transaction that decides, so a decision that rolls back never sends;
two clicks or two staff approving at once send one email; a bulk approval of a full page sends
one email per approved student and none for the skipped ones. The worker renders with the real
templates and hands the sender a message with the inline logo.
"""

import asyncio
import uuid
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.errors import ApiError
from app.models import EmailOutbox, User
from app.models.enums import EmailStatus, VerificationStatus
from app.repositories import users as users_repo
from app.repositories.system_settings import get_system_settings
from app.schemas.admin_users import BulkApproveStudent
from app.services import admin_users as admin_users_service
from app.services.email import layout
from app.services.email.smtp import SmtpSettings, build_message
from app.worker.outbox import OutboxWorker
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import make_settings as make_system_settings
from tests.factories import make_staff, make_student
from tests.fake_email import FakeClock, FakeEmailSender, make_settings

pytestmark = [pytest.mark.db, pytest.mark.slow]

PENDING = VerificationStatus.PENDING


async def _setup(db: CommittedDb, **student: Any) -> tuple[uuid.UUID, uuid.UUID]:
    async with db.session() as session:
        await make_system_settings(session, verification_validity_months=6)
        admin = await make_staff(session)
        target = await make_student(session, status=PENDING, **student)
        await session.commit()
        return admin.id, target.id


async def _outbox(db: CommittedDb) -> list[EmailOutbox]:
    async with db.session() as session:
        return list((await session.scalars(select(EmailOutbox))).all())


def _worker(db: CommittedDb, sender: FakeEmailSender) -> OutboxWorker:
    factory = async_sessionmaker(db.engine, expire_on_commit=False)
    clock = FakeClock(datetime.now(UTC) + timedelta(minutes=1))
    return OutboxWorker(factory, sender, make_settings(), clock=clock)


async def _status(db: CommittedDb, user_id: uuid.UUID) -> VerificationStatus:
    async with db.session() as session:
        user = await session.get(User, user_id)
        assert user is not None
        return user.verification_status


@pytest.mark.parametrize("decision", ["approve", "reject"])
async def test_a_decision_rolled_back_after_queueing_never_sends(
    committed_db: CommittedDb, decision: str
) -> None:
    admin_id, student_id = await _setup(committed_db)
    async with committed_db.session() as session:
        admin = await session.get(User, admin_id)
        assert admin is not None
        student = await users_repo.get_student_for_no_key_update(session, student_id)
        assert student is not None
        if decision == "approve":
            await admin_users_service.approve_locked_student(
                session,
                actor=admin,
                student=student,
                settings=await get_system_settings(session),
                today=datetime.now(UTC).date(),
            )
        else:
            await admin_users_service.reject_locked_student(
                session,
                actor=admin,
                student=student,
                today=datetime.now(UTC).date(),
                reason_code=None,
                reason="Please retake the photo.",
            )
        queued = await session.scalar(select(func.count()).select_from(EmailOutbox))
        assert queued == 1  # queued inside the transaction...
        await session.rollback()  # ...which then fails

    sender = FakeEmailSender()
    result = await _worker(committed_db, sender).tick()

    assert result.processed == 0 and sender.sent == []
    assert await _outbox(committed_db) == []
    assert await _status(committed_db, student_id) == PENDING


async def test_a_commit_that_fails_sends_nothing(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin_id, student_id = await _setup(committed_db)

    async def _failing_commit(self: AsyncSession) -> None:
        raise ConnectionResetError("lost the connection at commit")

    async with committed_db.session() as session:
        admin = await session.get(User, admin_id)
        assert admin is not None
        monkeypatch.setattr(AsyncSession, "commit", _failing_commit)
        with pytest.raises(ConnectionResetError):
            await admin_users_service.approve_student(session, actor=admin, user_id=student_id)
        monkeypatch.undo()

    sender = FakeEmailSender()
    await _worker(committed_db, sender).tick()
    assert sender.sent == [] and await _outbox(committed_db) == []
    assert await _status(committed_db, student_id) == PENDING


async def test_a_double_click_on_approve_sends_one_email(committed_db: CommittedDb) -> None:
    admin_id, student_id = await _setup(committed_db)
    barrier = asyncio.Barrier(2)

    async def _click() -> Any:
        async with committed_db.session() as session:
            admin = await session.get(User, admin_id)
            assert admin is not None
            await barrier.wait()
            return await admin_users_service.approve_student(
                session, actor=admin, user_id=student_id, expected_status=PENDING
            )

    results = await run_concurrently(_click(), _click())

    errors = [r for r in results if isinstance(r, BaseException)]
    assert len(errors) == 1 and isinstance(errors[0], ApiError)
    assert errors[0].status_code == 409
    rows = await _outbox(committed_db)
    assert [r.template for r in rows] == ["VERIFICATION_APPROVED"]
    sender = FakeEmailSender()
    await _worker(committed_db, sender).tick()
    assert len(sender.sent) == 1


async def test_a_full_page_bulk_approval_sends_one_email_each_and_none_for_skipped(
    committed_db: CommittedDb,
) -> None:
    async with committed_db.session() as session:
        await make_system_settings(session, verification_validity_months=6)
        admin = await make_staff(session)
        eligible = [
            await make_student(session, status=PENDING, full_name=f"Student{n} Surname")
            for n in range(94)
        ]
        incomplete = [
            await make_student(session, status=PENDING, with_id_card=False) for _ in range(2)
        ]
        changed = [await make_student(session, status=PENDING) for _ in range(2)]
        approved = await make_student(session, status=VerificationStatus.APPROVED)
        revoked = await make_student(session, status=VerificationStatus.REVOKED)
        await session.commit()
        admin_id = admin.id
    seen = datetime(2026, 1, 1, tzinfo=UTC)
    entries = [
        BulkApproveStudent(user_id=s.id, expected_id_card_uploaded_at=s.id_card_uploaded_at or seen)
        for s in eligible
    ]
    entries += [
        BulkApproveStudent(user_id=s.id, expected_id_card_uploaded_at=seen)
        for s in [*incomplete, *changed, approved, revoked]
    ]
    assert len(entries) == 100

    async with committed_db.session() as session:
        actor = await session.get(User, admin_id)
        assert actor is not None
        result = await admin_users_service.bulk_approve_students(
            session, actor=actor, students=entries
        )

    assert result.approved_count == 94 and len(result.skipped) == 6
    rows = await _outbox(committed_db)
    assert sorted(r.to_email for r in rows) == sorted(s.email for s in eligible)
    assert {r.template for r in rows} == {"VERIFICATION_APPROVED"}
    by_email = {s.email: s for s in eligible}
    for row in rows:
        assert row.payload["full_name"] == by_email[row.to_email].full_name

    sender = FakeEmailSender()
    worker = _worker(committed_db, sender)
    while (await worker.tick()).processed:
        pass
    assert len(sender.sent) == 94
    for to_email, message in sender.sent:
        first = by_email[to_email].full_name.split()[0]  # type: ignore[union-attr]
        assert message.text.startswith(f"Hi {first},\n")
        assert "Surname" not in message.text


async def test_the_worker_sends_the_rendered_email_with_the_inline_logo(
    committed_db: CommittedDb,
) -> None:
    admin_id, student_id = await _setup(committed_db, full_name="Asha Rao")
    async with committed_db.session() as session:
        admin = await session.get(User, admin_id)
        assert admin is not None
        await admin_users_service.reject_student(
            session, actor=admin, user_id=student_id, reason="<b>Retake</b> the photo."
        )

    sender = FakeEmailSender()
    await _worker(committed_db, sender).tick()

    ((to_email, message),) = sender.sent
    (row,) = await _outbox(committed_db)
    assert row.status is EmailStatus.SENT and to_email == row.to_email
    assert message.subject == "Please send your AU ID photos again"
    assert '"<b>Retake</b> the photo."' in message.text
    assert message.html is not None and "&lt;b&gt;Retake&lt;/b&gt;" in message.html
    mime = build_message(
        SmtpSettings(host="mailpit", port=1025, security="none", from_address="a@b.example"),
        to_email,
        message,
    )
    assert isinstance(mime, EmailMessage)
    assert mime.get_content_type() == "multipart/alternative"
    text_part = mime.get_body(preferencelist=("plain",))
    assert text_part is not None and "Retake" in text_part.get_content()
    related = [p for p in mime.walk() if p.get_content_type() == "multipart/related"]
    assert len(related) == 1
    (logo,) = [p for p in mime.walk() if p.get_content_type() == "image/png"]
    assert logo["Content-ID"] == f"<{layout.LOGO_CONTENT_ID}>"
    assert "Reply-To" not in mime
