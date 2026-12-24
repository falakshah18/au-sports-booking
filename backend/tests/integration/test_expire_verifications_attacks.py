"""The ``expire_verifications`` job (#79): the shared cancellation helper, IST midnight, the
student's view afterwards, races with other cancellations, a failed batch and two workers.

Real PostgreSQL with real commits (``committed_db``); clock Monday 2026-12-14 00:05 IST.
"""

import asyncio
import uuid
from collections.abc import AsyncIterator
from datetime import date, datetime, timedelta
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from sqlalchemy import func, select, text

from app.auth.session import CSRF_COOKIE, SESSION_COOKIE, create_session_token, new_csrf_token
from app.core.config import AppConfig
from app.core.time import IST
from app.db.session import get_session
from app.main import create_app
from app.models import Booking, EmailOutbox, JobRun, User, Venue
from app.models.enums import BookingStatus, JobRunStatus, VerificationStatus
from app.services import bookings as bookings_service
from app.services import verification_expiry as expiry_service
from app.worker.expire_verifications import expire_verifications
from app.worker.jobs import EXPIRE_VERIFICATIONS, build_jobs
from app.worker.scheduler import Scheduler
from tests.conftest import (
    TEST_BASE_URL,
    TEST_COOKIE_DOMAIN,
    CommittedDb,
    FreezeTime,
    run_concurrently,
)
from tests.factories import make_booking, make_settings, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]

TODAY = date(2026, 12, 14)
YESTERDAY = TODAY - timedelta(days=1)
REASON = "VERIFICATION_EXPIRED"


def at(hour: int, day: int = 14, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=IST)


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time("2026-12-14T00:05:00+05:30")


async def setup_court(db: CommittedDb, **settings: Any) -> Venue:
    async with db.session() as session:
        await make_settings(session, **settings)
        court = await make_venue(session, capacity=1)
        await session.commit()
        return court


async def run_job(db: CommittedDb) -> dict[str, Any]:
    async with db.session() as session:
        return await expire_verifications(session, TODAY)


async def reload(db: CommittedDb, model: Any, key: Any) -> Any:
    async with db.session() as session:
        return await session.get(model, key, populate_existing=True)


def expiry_scheduler(db: CommittedDb) -> Scheduler:
    [job] = [j for j in build_jobs() if j.name == EXPIRE_VERIFICATIONS]
    return Scheduler(db.engine, [job], heartbeat_path=None)


# --- Decision: the shared helper, no email -----------------------------------------------------


async def test_cancels_through_the_shared_helper_from_midnight_after_the_last_day(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Decided for #222: expiry cancellations use bookings.cancel_student_bookings (#199); no
    # email, because #79 / Rule 7 send nothing on the expiry day.
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        lapsed = await make_student(s, verified_until=YESTERDAY)
        old = await make_student(
            s, status=VerificationStatus.EXPIRED, verified_until=TODAY - timedelta(days=20)
        )
        await make_booking(s, lapsed, court, at(9, 15))
        await make_booking(s, old, court, at(10, 15))
        await s.commit()
    calls: list[tuple[uuid.UUID, datetime, str]] = []
    real = bookings_service.cancel_student_bookings

    async def spy(session: Any, user: User, *, after: datetime, reason: str) -> list[Booking]:
        calls.append((user.id, after, reason))
        return await real(session, user, after=after, reason=reason)

    monkeypatch.setattr(expiry_service, "cancel_student_bookings", spy)

    assert await run_job(committed_db) == {"expired_users": 1, "cancelled_bookings": 2}

    assert (lapsed.id, at(0, 14), REASON) in calls
    assert (old.id, datetime(2026, 11, 25, tzinfo=IST), REASON) in calls  # verified_until 24 Nov
    async with committed_db.session() as session:
        assert await session.scalar(select(func.count()).select_from(EmailOutbox)) == 0


@pytest.mark.parametrize(
    ("start", "end", "cancelled"),
    [
        (at(23, 13), at(23, 13, minute=59), False),  # the last minute of the last day
        (at(0, 14), at(1, 14), True),  # the first minute after it
    ],
)
async def test_the_cut_is_midnight_ist_after_verified_until(
    committed_db: CommittedDb, start: datetime, end: datetime, cancelled: bool
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        student = await make_student(s, verified_until=YESTERDAY)
        booking = await make_booking(s, student, court, start, end=end)
        await s.commit()

    stats = await run_job(committed_db)

    row = await reload(committed_db, Booking, booking.id)
    assert stats["cancelled_bookings"] == int(cancelled)
    assert (row.status is BookingStatus.CANCELLED_BY_ADMIN) is cancelled


async def test_verified_until_is_kept_as_the_end_of_access(committed_db: CommittedDb) -> None:
    # A2 / G28: the 6-month deletion clock (#151) starts when access ended, which verified_until
    # records whatever night the job catches up on; the job must not overwrite it.
    async with committed_db.session() as s:
        await make_settings(s)
        late = await make_student(s, verified_until=TODAY - timedelta(days=9))  # worker was down
        await s.commit()

    await run_job(committed_db)

    row = await reload(committed_db, User, late.id)
    assert (row.verification_status, row.verified_until) == (
        VerificationStatus.EXPIRED,
        TODAY - timedelta(days=9),
    )


# --- What the student sees afterwards ---------------------------------------------------------


def _client(db: CommittedDb, config: AppConfig, user: User) -> httpx.AsyncClient:
    """A signed-in client of an app whose requests use real, committed sessions."""
    app: FastAPI = create_app(config)

    async def _session() -> AsyncIterator[Any]:
        async with db.session() as session:
            yield session

    app.dependency_overrides[get_session] = _session
    token, jti = create_session_token(user.id, config)
    csrf = new_csrf_token(jti, config)
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=TEST_BASE_URL,
        headers={"Origin": config.CORS_ORIGINS[0], "X-CSRF-Token": csrf},
    )
    client.cookies.set(SESSION_COOKIE, token, domain=TEST_COOKIE_DOMAIN)
    client.cookies.set(CSRF_COOKIE, csrf, domain=TEST_COOKIE_DOMAIN)
    return client


async def test_afterwards_me_says_expired_booking_is_refused_and_the_spot_is_free(
    committed_db: CommittedDb, test_config: AppConfig
) -> None:
    court = await setup_court(committed_db, advance_booking_days=7)
    async with committed_db.session() as s:
        student = await make_student(s, verified_until=YESTERDAY)
        other = await make_student(s, verified_until=TODAY + timedelta(days=90))
        await make_booking(s, student, court, at(10, 15))
        await s.commit()

    await run_job(committed_db)

    async with (
        _client(committed_db, test_config, student) as mine,
        _client(committed_db, test_config, other) as theirs,
    ):
        me = (await mine.get("/api/v1/me")).json()
        refused = await mine.post(
            "/api/v1/bookings",
            json={
                "venue_id": court.id,
                "start_time": at(11, 15).isoformat(),
                "end_time": at(12, 15).isoformat(),
                "companions": 0,
            },
        )
        grid = await theirs.get(
            "/api/v1/slots", params={"sport_id": court.sport_id, "date": "2026-12-15"}
        )
    assert (me["verification_status"], me["verified_until"]) == ("EXPIRED", YESTERDAY.isoformat())
    assert refused.status_code == 403, refused.text
    assert refused.json()["error_code"] == "ACCOUNT_UNVERIFIED"
    assert grid.status_code == 200, grid.text
    [venue] = [v for v in grid.json()["venues"] if v["venue_id"] == court.id]
    [slot] = [s for s in venue["slots"] if s["start"].startswith("2026-12-15T10:00:00")]
    assert (slot["booked_count"], slot["spots_left"], slot["state"]) == (0, 1, "open")


# --- Races --------------------------------------------------------------------------------------


async def _wait_until_blocked(db: CommittedDb, fragment: str) -> None:
    """Until some backend waits on a lock while running a statement containing ``fragment``."""
    async with db.engine.connect() as conn:
        for _ in range(200):
            waiting = await conn.scalar(
                text(
                    "SELECT count(*) FROM pg_stat_activity "
                    "WHERE wait_event_type = 'Lock' AND query LIKE :q"
                ),
                {"q": f"%{fragment}%"},
            )
            await conn.rollback()
            if waiting:
                return
            await asyncio.sleep(0.05)
    raise AssertionError("the job never waited on the booking lock")


async def test_a_self_cancel_committed_while_the_job_waits_is_not_overwritten(
    committed_db: CommittedDb,
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        student = await make_student(s, verified_until=YESTERDAY)
        booking = await make_booking(s, student, court, at(9, 16))
        await s.commit()

    async with committed_db.engine.connect() as other:
        await other.execute(
            text("SELECT id FROM bookings WHERE id = :id FOR UPDATE"), {"id": booking.id}
        )
        job = asyncio.create_task(run_job(committed_db))
        await _wait_until_blocked(committed_db, "bookings")
        await other.execute(
            text("UPDATE bookings SET status = 'CANCELLED_BY_USER' WHERE id = :id"),
            {"id": booking.id},
        )
        await other.commit()
    stats = await asyncio.wait_for(job, timeout=10)

    assert stats == {"expired_users": 1, "cancelled_bookings": 0}
    row = await reload(committed_db, Booking, booking.id)
    assert (row.status, row.cancellation_reason) == (BookingStatus.CANCELLED_BY_USER, None)


async def test_another_bulk_cancellation_locking_in_id_order_never_deadlocks_with_it(
    committed_db: CommittedDb,
) -> None:
    # Two expiring students; the first (by user id) holds the booking with the higher id. A block
    # save (#58) locks both bookings ORDER BY id. Booking locks taken per student would deadlock
    # with it; the job takes the batch's booking locks in one id order (booking-engine.md §4).
    court = await setup_court(committed_db)
    low_user, high_user = sorted([uuid.uuid4(), uuid.uuid4()])
    low_booking, high_booking = sorted([uuid.uuid4(), uuid.uuid4()])
    async with committed_db.session() as s:
        first = await make_student(s, id=low_user, verified_until=YESTERDAY)
        second = await make_student(s, id=high_user, verified_until=YESTERDAY)
        await make_booking(s, first, court, at(9, 16), id=high_booking)
        await make_booking(s, second, court, at(10, 16), id=low_booking)
        await s.commit()

    async with committed_db.engine.connect() as block_save:
        await block_save.execute(text("SET lock_timeout = '5s'"))
        await block_save.execute(
            text("SELECT id FROM bookings WHERE id = :id FOR UPDATE"), {"id": low_booking}
        )
        job = asyncio.create_task(run_job(committed_db))
        await _wait_until_blocked(committed_db, "bookings")
        await block_save.execute(
            text("SELECT id FROM bookings WHERE id = :id FOR UPDATE"), {"id": high_booking}
        )
        await block_save.execute(
            text(
                "UPDATE bookings SET status = 'CANCELLED_BY_ADMIN', "
                "cancellation_reason = 'Repairs' WHERE id = ANY(:ids)"
            ),
            {"ids": [low_booking, high_booking]},
        )
        await block_save.commit()
    stats = await asyncio.wait_for(job, timeout=10)

    assert stats == {"expired_users": 2, "cancelled_bookings": 0}
    for key in (low_booking, high_booking):
        row = await reload(committed_db, Booking, key)
        assert row.cancellation_reason == "Repairs"


async def test_a_failed_batch_keeps_the_committed_ones_and_the_retry_finishes(
    committed_db: CommittedDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        students = [await make_student(s, verified_until=YESTERDAY) for _ in range(4)]
        for i, student in enumerate(students):
            await make_booking(s, student, court, at(9 + i, 16))
        await s.commit()
    commits = 0

    async with committed_db.session() as session:

        async def commit_then_crash() -> None:
            nonlocal commits
            commits += 1
            await session.commit()
            if commits == 1:
                raise ConnectionError("worker lost the database")

        with pytest.raises(ConnectionError):
            await expiry_service.run_expiry_sweep(session, TODAY, commit_then_crash, batch_size=2)

    statuses = [(await reload(committed_db, User, s.id)).verification_status for s in students]
    assert statuses.count(VerificationStatus.EXPIRED) == 2  # the first batch, committed
    stats = await run_job(committed_db)
    assert stats == {"expired_users": 2, "cancelled_bookings": 2}
    async with committed_db.session() as session:
        confirmed = Booking.status == BookingStatus.CONFIRMED
        left = await session.scalar(select(func.count()).select_from(Booking).where(confirmed))
    assert left == 0


async def test_two_workers_run_it_once(committed_db: CommittedDb) -> None:
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        for i in range(3):
            student = await make_student(s, verified_until=YESTERDAY)
            await make_booking(s, student, court, at(9 + i, 16))
        await s.commit()

    results = await run_concurrently(
        expiry_scheduler(committed_db).tick(), expiry_scheduler(committed_db).tick()
    )

    assert [r for r in results if isinstance(r, BaseException)] == []
    assert sorted(results, key=len) == [[], [EXPIRE_VERIFICATIONS]]  # type: ignore[arg-type]
    async with committed_db.session() as session:
        [run] = (await session.scalars(select(JobRun))).all()
    assert (run.status, run.attempts) == (JobRunStatus.SUCCEEDED, 1)
    assert run.stats == {"expired_users": 3, "cancelled_bookings": 3}


async def test_a_booking_row_whose_date_disagrees_with_its_times_cannot_stall_the_job(
    committed_db: CommittedDb,
) -> None:
    # booking_date is always the IST date of start_time when the API writes it, but no CHECK
    # enforces that. A row that says "dated after verified_until" while its times are not must
    # not make the self-healing step pick the same student again forever.
    court = await setup_court(committed_db)
    async with committed_db.session() as s:
        student = await make_student(
            s, status=VerificationStatus.EXPIRED, verified_until=TODAY - timedelta(days=5)
        )
        odd = await make_booking(
            s, student, court, at(9, 8), booking_date=TODAY + timedelta(days=1)
        )
        await s.commit()

    stats = await asyncio.wait_for(run_job(committed_db), timeout=10)

    assert stats["expired_users"] == 0
    assert (await reload(committed_db, Booking, odd.id)).status is BookingStatus.CONFIRMED
