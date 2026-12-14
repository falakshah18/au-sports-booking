"""The ``expire_verifications`` daily job against real PostgreSQL with a frozen clock (#79).

Every test commits for real (``committed_db``): the job commits per batch. Clock: Monday
2026-12-14 00:05 IST, so ``verified_until`` 2026-12-13 is "yesterday" and 2026-12-14 is "today".
"""

from datetime import date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import func, select

from app.core.errors import ApiError, ErrorCode
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, JobRun, User, Venue
from app.models.enums import BookingStatus, JobRunStatus, Role, VerificationStatus
from app.services.bookings import book_spot
from app.services.verification_expiry import run_expiry_sweep
from app.worker.expire_verifications import expire_verifications
from app.worker.jobs import EXPIRE_VERIFICATIONS, build_jobs
from app.worker.scheduler import Scheduler
from tests.conftest import CommittedDb, FreezeTime, run_concurrently
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]

TODAY = date(2026, 12, 14)
YESTERDAY = TODAY - timedelta(days=1)


def at(hour: int, day: int = 14) -> datetime:
    return datetime(2026, 12, day, hour, tzinfo=IST)


async def setup_court(db: CommittedDb) -> Venue:
    async with db.session() as session:
        await make_settings(session)
        court = await make_venue(session, capacity=4)
        await session.commit()
        return court


async def run_job(db: CommittedDb) -> dict[str, Any]:
    async with db.session() as session:
        return await expire_verifications(session, TODAY)


async def status_of(db: CommittedDb, user: User) -> VerificationStatus:
    async with db.session() as session:
        row = await session.get(User, user.id, populate_existing=True)
        assert row is not None
        return row.verification_status


async def booking_state(db: CommittedDb, booking: Booking) -> tuple[BookingStatus, str | None]:
    async with db.session() as session:
        row = await session.get(Booking, booking.id, populate_existing=True)
        assert row is not None
        return row.status, row.cancellation_reason


async def count(db: CommittedDb, model: Any) -> int:
    async with db.session() as session:
        return int(await session.scalar(select(func.count()).select_from(model)) or 0)


async def test_expires_yesterday_keeps_today_and_cancels_only_later_bookings(
    committed_db: CommittedDb,
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        lapsed = await make_student(s, verified_until=YESTERDAY)
        last_day = await make_student(s, verified_until=TODAY)
        on_last_day = await make_booking(s, lapsed, court, at(9, 13))
        after = await make_booking(s, lapsed, court, at(9, 15))
        later = await make_booking(s, lapsed, court, at(10, 20))
        already = await make_booking(
            s, lapsed, court, at(11, 15), status=BookingStatus.CANCELLED_BY_USER
        )
        kept = await make_booking(s, last_day, court, at(9, 15))
        await s.commit()

    stats = await run_job(committed_db)

    assert stats == {"expired_users": 1, "cancelled_bookings": 2}
    assert await status_of(committed_db, lapsed) is VerificationStatus.EXPIRED
    assert await status_of(committed_db, last_day) is VerificationStatus.APPROVED
    assert await booking_state(committed_db, on_last_day) == (BookingStatus.CONFIRMED, None)
    for booking in (after, later):
        assert await booking_state(committed_db, booking) == (
            BookingStatus.CANCELLED_BY_ADMIN,
            "VERIFICATION_EXPIRED",
        )
    assert (await booking_state(committed_db, already))[0] is BookingStatus.CANCELLED_BY_USER
    assert (await booking_state(committed_db, kept))[0] is BookingStatus.CONFIRMED
    # No email and no audit row (Rule 7, not a staff action).
    assert await count(committed_db, EmailOutbox) == 0
    assert await count(committed_db, AuditLog) == 0


async def test_leaves_staff_and_other_statuses_alone_and_is_idempotent(
    committed_db: CommittedDb,
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        staff = await make_staff(s, role=Role.RECEPTION_ADMIN)
        pending = await make_student(s, status=VerificationStatus.PENDING)
        revoked = await make_student(s, status=VerificationStatus.REVOKED, verified_until=YESTERDAY)
        revoked_booking = await make_booking(s, revoked, court, at(9, 20))
        staff_booking = await make_booking(s, staff, court, at(9, 20))
        student = await make_student(s, verified_until=YESTERDAY)
        await make_booking(s, student, court, at(12, 20))
        await s.commit()

    first = await run_job(committed_db)
    second = await run_job(committed_db)

    assert first == {"expired_users": 1, "cancelled_bookings": 1}
    assert second == {"expired_users": 0, "cancelled_bookings": 0}
    assert await status_of(committed_db, pending) is VerificationStatus.PENDING
    assert await status_of(committed_db, revoked) is VerificationStatus.REVOKED
    assert await status_of(committed_db, staff) is VerificationStatus.APPROVED
    assert (await booking_state(committed_db, revoked_booking))[0] is BookingStatus.CONFIRMED
    assert (await booking_state(committed_db, staff_booking))[0] is BookingStatus.CONFIRMED
    assert await count(committed_db, EmailOutbox) == 0


async def test_self_heals_an_expired_student_a_previous_run_missed(
    committed_db: CommittedDb,
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        expired = await make_student(
            s, status=VerificationStatus.EXPIRED, verified_until=TODAY - timedelta(days=30)
        )
        stray = await make_booking(s, expired, court, at(9, 20))
        await s.commit()

    assert await run_job(committed_db) == {"expired_users": 0, "cancelled_bookings": 1}
    assert await booking_state(committed_db, stray) == (
        BookingStatus.CANCELLED_BY_ADMIN,
        "VERIFICATION_EXPIRED",
    )


async def test_processes_students_in_batches(committed_db: CommittedDb) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        students = [await make_student(s, verified_until=YESTERDAY) for _ in range(5)]
        for i, student in enumerate(students):
            await make_booking(s, student, court, at(9 + i, 20))
        await s.commit()

    commits = 0
    async with committed_db.session() as session:

        async def commit() -> None:
            nonlocal commits
            commits += 1
            await session.commit()

        stats = await run_expiry_sweep(session, TODAY, commit, batch_size=2)

    assert (stats.expired_users, stats.cancelled_bookings) == (5, 5)
    assert commits >= 3  # three batches of 2, 2 and 1
    for student in students:
        assert await status_of(committed_db, student) is VerificationStatus.EXPIRED


async def test_job_racing_a_booking_never_deadlocks_and_stays_consistent(
    committed_db: CommittedDb,
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        # Last booking day was yesterday; the booking runs on that day, the job on the next.
        student = await make_student(s, verified_until=YESTERDAY)
        await s.commit()
    now = datetime(2026, 12, 13, 8, tzinfo=IST)

    async def book(day: int) -> Any:
        async with committed_db.session() as session:
            return await book_spot(
                session,
                student=student,
                venue_id=court.id,
                start=at(14, day),
                end=at(15, day),
                now=now,
            )

    async def job() -> dict[str, Any]:
        return await run_job(committed_db)

    outcomes = await run_concurrently(book(13), job(), book(14))

    booked, stats, beyond = outcomes
    assert not isinstance(stats, BaseException)
    assert stats["expired_users"] == 1
    # Either order is fine, as long as the outcome is consistent: a booking on verified_until
    # that got in is never cancelled; one that lost the race is refused and leaves no row.
    won = not isinstance(booked, BaseException)
    if not won:
        assert isinstance(booked, ApiError) and booked.error_code is ErrorCode.ACCOUNT_UNVERIFIED
    assert isinstance(beyond, ApiError) and beyond.error_code is ErrorCode.ACCOUNT_UNVERIFIED
    async with committed_db.session() as session:
        rows = (await session.scalars(select(Booking))).all()
        assert [(b.booking_date.day, b.status) for b in rows] == (
            [(13, BookingStatus.CONFIRMED)] if won else []
        )


async def test_registered_at_0005_and_the_scheduler_runs_it_once(
    committed_db: CommittedDb, frozen_time: FreezeTime
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        student = await make_student(s, verified_until=YESTERDAY)
        await make_booking(s, student, court, at(9, 20))
        await s.commit()
    [job] = [j for j in build_jobs() if j.name == EXPIRE_VERIFICATIONS]
    assert (job.run_at.hour, job.run_at.minute, job.commits_in_batches) == (0, 5, True)
    frozen_time("2026-12-14T00:05:00+05:30")
    sched = Scheduler(committed_db.engine, [job], heartbeat_path=None)

    assert await sched.tick() == [EXPIRE_VERIFICATIONS]
    assert await sched.tick() == []

    async with committed_db.session() as session:
        run = (await session.scalars(select(JobRun))).one()
    assert run.status is JobRunStatus.SUCCEEDED
    assert run.stats == {"expired_users": 1, "cancelled_bookings": 1}
    assert await status_of(committed_db, student) is VerificationStatus.EXPIRED
