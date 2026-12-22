"""The daily expiry-reminder job (#80): endpoints that change the date, the email it renders, the
scheduler at IST midnight, two workers, locked rows and a whole cohort, against real PostgreSQL."""

import asyncio
from datetime import date, timedelta

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import now_utc
from app.models import EmailOutbox, JobRun, User
from app.models.enums import EmailTemplate, JobRunStatus, Role, VerificationStatus
from app.services.bootstrap import grant_super_admin
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.render import render
from app.services.verification import set_verified_until
from app.worker.jobs import SEND_EXPIRY_REMINDERS, build_jobs, send_expiry_reminders
from app.worker.scheduler import Scheduler
from tests.conftest import ClientAs, CommittedDb, FreezeTime, run_concurrently
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

S = VerificationStatus
TODAY = date(2026, 12, 14)
N = 30


async def _emails(session: AsyncSession, student: User | None = None) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).order_by(EmailOutbox.created_at, EmailOutbox.id)
    if student is not None:
        stmt = stmt.where(EmailOutbox.to_email == student.email)
    return list((await session.scalars(stmt)).all())


# --- "Once per verified_until" ----------------------------------------------------------------


async def test_setting_the_same_date_again_keeps_the_stamp(db_session: AsyncSession) -> None:
    # The issue: "email each student once ... and again only if their date changes".
    await make_settings(db_session, expiry_reminder_days=N)
    until = TODAY + timedelta(days=5)
    student = await make_student(db_session, verified_until=until)
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 1
    stamp = student.expiry_reminder_sent_at

    set_verified_until(student, until)

    assert student.expiry_reminder_sent_at == stamp
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 0
    assert len(await _emails(db_session, student)) == 1


async def test_shortening_into_the_window_reminds_again_with_the_new_date(
    db_session: AsyncSession,
) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    student = await make_student(db_session, verified_until=TODAY + timedelta(days=20))
    await send_expiry_reminders(db_session, TODAY)

    set_verified_until(student, TODAY + timedelta(days=3))

    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 1
    first, second = await _emails(db_session, student)
    assert (first.payload["days_left"], second.payload["days_left"]) == (20, 3)


async def test_a_single_re_approval_clears_an_old_stamp_and_reminds_for_the_new_date(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-14T10:00:00+05:30")
    await make_settings(db_session, expiry_reminder_days=N)
    admin = await make_staff(db_session, role=Role.ADMIN)
    # Re-verifying after their access ended: still stamped from the reminder for the old date.
    student = await make_student(
        db_session,
        status=S.PENDING,
        verified_until=TODAY - timedelta(days=3),
        expiry_reminder_sent_at=now_utc() - timedelta(days=33),
    )
    new_date = TODAY + timedelta(days=10)

    resp = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/status",
        json={"status": "APPROVED", "verified_until": new_date.isoformat()},
    )

    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    assert (student.verified_until, student.expiry_reminder_sent_at) == (new_date, None)
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 1
    [email] = [
        e
        for e in await _emails(db_session, student)
        if e.template == EmailTemplate.VERIFICATION_EXPIRING
    ]
    assert email.payload["verified_until"] == new_date.isoformat()


async def test_a_bulk_re_approval_clears_an_old_stamp_and_reminds_for_the_new_date(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-14T10:00:00+05:30")
    await make_settings(db_session, expiry_reminder_days=N)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    students = [
        await make_student(
            db_session,
            status=S.PENDING,
            verified_until=TODAY - timedelta(days=1),
            expiry_reminder_sent_at=now_utc() - timedelta(days=31),
        )
        for _ in range(2)
    ]
    new_date = TODAY + timedelta(days=N)

    resp = await client_as(admin).post(
        "/api/v1/admin/users/bulk-approve",
        json={
            "students": [
                {
                    "user_id": str(s.id),
                    "expected_id_card_uploaded_at": s.id_card_uploaded_at.isoformat(),  # type: ignore[union-attr]
                }
                for s in students
            ],
            "verified_until": new_date.isoformat(),
        },
    )

    assert resp.status_code == 200, resp.text
    for student in students:
        await db_session.refresh(student)
        assert (student.verified_until, student.expiry_reminder_sent_at) == (new_date, None)
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 2


async def test_the_cli_super_admin_grant_clears_the_stamp_with_the_date(
    db_session: AsyncSession,
) -> None:
    # Every path that changes verified_until goes through set_verified_until (#80).
    student = await make_student(db_session, expiry_reminder_sent_at=now_utc())
    await grant_super_admin(db_session, student.email)
    await db_session.refresh(student)
    assert (student.role, student.verified_until) == (Role.SUPER_ADMIN, None)
    assert student.expiry_reminder_sent_at is None


# --- What the student receives (#77 renderer, F7 wording) -------------------------------------


@pytest.mark.parametrize("months", [3, 6, 12])
async def test_the_queued_reminder_renders_with_the_configured_renewal_period(
    db_session: AsyncSession, months: int
) -> None:
    await make_settings(db_session, expiry_reminder_days=N, verification_validity_months=months)
    student = await make_student(
        db_session, verified_until=TODAY + timedelta(days=N), full_name="Asha Patel"
    )
    await send_expiry_reminders(db_session, TODAY)
    [email] = await _emails(db_session, student)

    rendered = render(email.template, email.payload)

    assert rendered.subject == (
        "Your sports booking access at Ahmedabad University ends on 13 Jan 2027"
    )
    assert "Hi Asha," in rendered.text
    assert f"every {months} months" in rendered.text
    assert "6 months" not in rendered.text or months == 6
    assert "within a few days" in rendered.text
    assert "If this date looks wrong, visit the sports office." in rendered.text
    assert "in 30 days" in rendered.text
    assert student.email not in rendered.text and student.email not in str(email.payload)


async def test_a_student_without_a_name_and_one_ending_today_still_get_a_valid_email(
    db_session: AsyncSession,
) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    student = await make_student(db_session, verified_until=TODAY, full_name=None)
    await send_expiry_reminders(db_session, TODAY)
    [email] = await _emails(db_session, student)
    rendered = render(email.template, email.payload)
    assert "Hi there," in rendered.text
    assert "(that's today)" in rendered.text


@pytest.mark.parametrize(("days", "inside"), [(180, True), (181, False)])
async def test_the_largest_allowed_window(
    db_session: AsyncSession, days: int, inside: bool
) -> None:
    await make_settings(db_session, expiry_reminder_days=180)
    await make_student(db_session, verified_until=TODAY + timedelta(days=days))
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == int(inside)


async def test_a_whole_cohort_sharing_one_end_date_is_queued_in_one_run(
    db_session: AsyncSession,
) -> None:
    await make_settings(db_session, expiry_reminder_days=N)
    until = TODAY + timedelta(days=N)
    cohort = [await make_student(db_session, verified_until=until) for _ in range(150)]

    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 150
    assert (await send_expiry_reminders(db_session, TODAY))["queued"] == 0
    assert {e.to_email for e in await _emails(db_session)} == {s.email for s in cohort}


# --- Through the scheduler: IST midnight, two workers, a locked row ---------------------------


def _reminder_scheduler(db: CommittedDb) -> Scheduler:
    """A scheduler with the registered reminder job only (the others have their own tests)."""
    [job] = [j for j in build_jobs() if j.name == SEND_EXPIRY_REMINDERS]
    return Scheduler(db.engine, [job], heartbeat_path=None)


@pytest.mark.slow
async def test_the_day_is_the_ist_day_at_0005(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    clock = frozen_time("2026-12-14T00:04:59+05:30")  # still 13 Dec in UTC either way
    async with committed_db.session() as session:
        await make_settings(session, expiry_reminder_days=N)
        yesterday = await make_student(session, verified_until=TODAY - timedelta(days=1))
        today = await make_student(session, verified_until=TODAY)
        await session.commit()
    sched = _reminder_scheduler(committed_db)

    assert SEND_EXPIRY_REMINDERS not in await sched.tick()
    clock.shift(timedelta(seconds=1))
    assert SEND_EXPIRY_REMINDERS in await sched.tick()

    async with committed_db.session() as session:
        emails = await _emails(session)
        run = await session.scalar(select(JobRun).where(JobRun.job_name == SEND_EXPIRY_REMINDERS))
    assert [e.to_email for e in emails] == [today.email]
    assert emails[0].payload["days_left"] == 0
    assert yesterday.email not in {e.to_email for e in emails}
    assert run is not None and run.run_date == TODAY and run.status == JobRunStatus.SUCCEEDED
    assert run.stats == {"queued": 1, "reminder_days": N}


@pytest.mark.slow
async def test_two_workers_queue_one_reminder_per_student(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-14T00:05:00+05:30")
    async with committed_db.session() as session:
        await make_settings(session, expiry_reminder_days=N)
        for days in (0, 7, N):
            await make_student(session, verified_until=TODAY + timedelta(days=days))
        await session.commit()
    first, second = _reminder_scheduler(committed_db), _reminder_scheduler(committed_db)

    results = await run_concurrently(first.tick(), second.tick())

    assert [r for r in results if isinstance(r, BaseException)] == []
    async with committed_db.session() as session:
        assert len(await _emails(session)) == 3
        [run] = (
            await session.scalars(select(JobRun).where(JobRun.job_name == SEND_EXPIRY_REMINDERS))
        ).all()
    assert (run.status, run.attempts) == (JobRunStatus.SUCCEEDED, 1)


@pytest.mark.slow
async def test_a_row_locked_by_a_booking_is_skipped_without_waiting_and_caught_up_later(
    committed_db: CommittedDb,
) -> None:
    async with committed_db.session() as session:
        await make_settings(session, expiry_reminder_days=N)
        busy = await make_student(session, verified_until=TODAY + timedelta(days=4))
        free = await make_student(session, verified_until=TODAY + timedelta(days=4))
        await session.commit()

    async with committed_db.engine.connect() as booking:
        # A booking transaction holds the student's row (booking-engine.md section 2).
        await booking.execute(
            text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": busy.id}
        )
        async with committed_db.session() as session:
            stats = await asyncio.wait_for(send_expiry_reminders(session, TODAY), timeout=5)
            await session.commit()
        await booking.rollback()

    assert stats["queued"] == 1
    async with committed_db.session() as session:
        assert [e.to_email for e in await _emails(session)] == [free.email]
        stats = await send_expiry_reminders(session, TODAY + timedelta(days=1))
        await session.commit()
        assert stats["queued"] == 1
        assert {e.to_email for e in await _emails(session)} == {free.email, busy.email}
