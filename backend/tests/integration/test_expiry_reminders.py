"""The daily expiry-reminder job against real PostgreSQL (#80)."""

from datetime import date, timedelta

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import EmailOutbox
from app.models.enums import EmailTemplate, VerificationStatus
from app.services.verification import set_verified_until
from app.worker.jobs import SEND_EXPIRY_REMINDERS, build_jobs, send_expiry_reminders
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

TODAY = date(2026, 12, 14)
N = 30


async def _emails(session: AsyncSession) -> list[EmailOutbox]:
    result = await session.execute(select(EmailOutbox).order_by(EmailOutbox.created_at))
    return list(result.scalars())


async def test_registered_at_0005_after_nothing_else_required() -> None:
    job = next(j for j in build_jobs() if j.name == SEND_EXPIRY_REMINDERS)
    assert (job.run_at.hour, job.run_at.minute) == (0, 5)


async def test_window_boundaries_and_days_left(db_session: AsyncSession) -> None:
    await make_settings(db_session, expiry_reminder_days=N, verification_validity_months=12)
    today_s = await make_student(db_session, verified_until=TODAY)
    last_s = await make_student(db_session, verified_until=TODAY + timedelta(days=N))
    out_s = await make_student(db_session, verified_until=TODAY + timedelta(days=N + 1))
    past_s = await make_student(db_session, verified_until=TODAY - timedelta(days=1))

    stats = await send_expiry_reminders(db_session, TODAY)

    assert stats == {"queued": 2, "reminder_days": N}
    emails = {e.to_email: e for e in await _emails(db_session)}
    assert set(emails) == {today_s.email, last_s.email}
    assert emails[today_s.email].template == EmailTemplate.VERIFICATION_EXPIRING
    assert emails[today_s.email].payload["days_left"] == 0
    assert emails[last_s.email].payload["days_left"] == N
    assert emails[last_s.email].payload["verified_until"] == (TODAY + timedelta(days=N)).isoformat()
    assert emails[last_s.email].payload["renewal_months"] == 12
    assert set(emails[last_s.email].payload) == {
        "full_name",
        "verified_until",
        "days_left",
        "renewal_months",
    }
    assert today_s.expiry_reminder_sent_at is not None
    assert out_s.expiry_reminder_sent_at is None
    assert past_s.expiry_reminder_sent_at is None


async def test_exactly_one_reminder_across_runs_and_days(db_session: AsyncSession) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    await make_student(db_session, verified_until=TODAY + timedelta(days=10))

    first = await send_expiry_reminders(db_session, TODAY)
    again = await send_expiry_reminders(db_session, TODAY)
    next_day = await send_expiry_reminders(db_session, TODAY + timedelta(days=1))

    assert (first["queued"], again["queued"], next_day["queued"]) == (1, 0, 0)
    assert len(await _emails(db_session)) == 1


async def test_catches_up_after_missed_days(db_session: AsyncSession) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    # Would have been reminded 3 days ago (exact match), the worker was down.
    student = await make_student(db_session, verified_until=TODAY + timedelta(days=N - 3))

    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 1
    assert student.expiry_reminder_sent_at is not None


async def test_changing_the_date_clears_the_stamp_and_reminds_again(
    db_session: AsyncSession,
) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    student = await make_student(db_session, verified_until=TODAY + timedelta(days=5))
    await send_expiry_reminders(db_session, TODAY)

    set_verified_until(student, TODAY + timedelta(days=100))
    assert student.expiry_reminder_sent_at is None
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 0

    later = TODAY + timedelta(days=75)  # 25 days before the new date: inside the window
    assert (await send_expiry_reminders(db_session, later))["queued"] == 1
    assert len(await _emails(db_session)) == 2


async def test_only_approved_students_are_reminded(db_session: AsyncSession) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    soon = TODAY + timedelta(days=3)
    await make_staff(db_session)
    for status in (
        VerificationStatus.PENDING,
        VerificationStatus.REVOKED,
        VerificationStatus.EXPIRED,
    ):
        await make_student(db_session, status=status, verified_until=soon)

    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 0
    assert await _emails(db_session) == []


async def test_reminder_days_below_one_does_nothing(
    db_session: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    await make_settings(db_session, expiry_reminder_days=0)
    await make_student(db_session, verified_until=TODAY)

    with caplog.at_level("WARNING"):
        stats = await send_expiry_reminders(db_session, TODAY)

    assert stats["queued"] == 0
    assert await _emails(db_session) == []
    assert any(r.message == "expiry_reminders.disabled" for r in caplog.records)
