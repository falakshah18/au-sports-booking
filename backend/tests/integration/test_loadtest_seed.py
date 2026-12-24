"""``scripts.loadtest_seed`` (#102): the guard, the seeded rows, the tokens and ``--cleanup``."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.session import decode_session_token, verify_csrf_token
from app.core.config import AppConfig
from app.core.time import now_utc, today_ist
from app.db.session import get_session
from app.main import create_app
from app.models import Booking, Program, Sport, User, Venue
from app.models.enums import Role, VerificationStatus
from scripts import loadtest_seed as seed
from tests.conftest import TEST_BASE_URL, FreezeTime, make_test_config
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

INVARIANTS = Path(__file__).resolve().parents[3] / "loadtest" / "sql" / "invariants.sql"

pytestmark = pytest.mark.db


async def _count(session: AsyncSession, model: type) -> int:
    return await session.scalar(select(func.count()).select_from(model)) or 0


async def test_guard_refuses_a_real_student(db_session: AsyncSession) -> None:
    await make_student(db_session)  # student.N@ahduni.edu.in: no loadtest. prefix
    with pytest.raises(seed.RefusedError):
        await seed.check_guard(db_session)


async def test_guard_allows_loadtest_students_and_real_staff(db_session: AsyncSession) -> None:
    await make_student(db_session, email="loadtest.s001@ahduni.edu.in")
    await make_staff(db_session)
    await seed.check_guard(db_session)


def test_main_refuses_without_the_flag() -> None:
    assert seed.main([]) == 2
    assert seed.main(["--cleanup"]) == 2


async def test_seed_creates_everything_and_signs_tokens(
    db_session: AsyncSession, test_config: AppConfig
) -> None:
    result = await seed.seed(db_session, test_config)
    assert len(result.venue_ids) == 5 and len(result.tokens) == 505
    sport = await db_session.scalar(select(Sport).where(Sport.name == "Load test"))
    assert sport is not None
    venues = list(await db_session.scalars(select(Venue).where(Venue.sport_id == sport.id)))
    assert [v.capacity for v in venues] == [1] * 5
    students = list(await db_session.scalars(select(User).where(User.role == Role.STUDENT)))
    assert len(students) == 500
    assert all(
        s.verification_status == VerificationStatus.APPROVED
        and s.verified_until == today_ist() + timedelta(days=30)
        and s.email.startswith("loadtest.s")
        for s in students
    )
    roles = await db_session.scalars(select(User.role).where(User.role != Role.STUDENT))
    assert sorted(roles) == sorted([Role.SUPER_ADMIN, *[Role.ADMIN] * 4])
    row = result.tokens[0]
    claims = decode_session_token(row["token"], test_config)
    assert claims is not None and str(claims.user_id) == row["user_id"]
    assert claims.expires_at - now_utc() > timedelta(hours=2, minutes=55)
    assert verify_csrf_token(row["csrf"], claims.jti, test_config)


async def test_seed_twice_creates_no_duplicates(
    db_session: AsyncSession, test_config: AppConfig
) -> None:
    await seed.seed(db_session, test_config)
    await seed.seed(db_session, test_config)
    assert await _count(db_session, User) == 505
    assert await _count(db_session, Venue) == 5


async def test_cleanup_removes_everything_it_created(
    db_session: AsyncSession, test_config: AppConfig
) -> None:
    result = await seed.seed(db_session, test_config)
    venue = await db_session.get(Venue, result.venue_ids[0])
    user = await db_session.scalar(select(User).where(User.email == seed.student_email(1)))
    assert venue is not None and user is not None
    await make_booking(db_session, user, venue, now_utc() + timedelta(days=1))
    other = await make_venue(db_session)  # unrelated court must survive
    counts = await seed.cleanup(db_session)
    assert counts["users"] == 505 and counts["bookings"] == 1 and counts["venues"] == 5
    assert await _count(db_session, User) == 0
    assert await _count(db_session, Booking) == 0
    assert await _count(db_session, Program) == 0
    assert await db_session.get(Venue, other.id) is not None
    assert await db_session.scalar(select(Sport).where(Sport.name == "Load test")) is None


# --- Attacks: the guard, cleanup, the tokens against the real app, the invariant SQL ----------


@pytest.mark.parametrize(
    "email",
    ["loadtestfan@ahduni.edu.in", "real.loadtest.s001@ahduni.edu.in", "s001@ahduni.edu.in"],
)
async def test_guard_refuses_lookalike_student_emails(db_session: AsyncSession, email: str) -> None:
    await make_student(db_session, email=email)
    with pytest.raises(seed.RefusedError):
        await seed.check_guard(db_session)


async def test_cleanup_leaves_real_staff_and_their_courts_alone(
    db_session: AsyncSession, test_config: AppConfig
) -> None:
    await seed.seed(db_session, test_config)
    staff = await make_staff(db_session, email="office.manager@ahduni.edu.in")
    court = await make_venue(db_session)

    await seed.cleanup(db_session)

    assert await db_session.get(User, staff.id) is not None
    assert await db_session.get(Venue, court.id) is not None
    assert await _count(db_session, User) == 1


@asynccontextmanager
async def _app_client(
    session: AsyncSession, row: dict[str, Any]
) -> AsyncIterator[httpx.AsyncClient]:
    """A client for the app with every limit on, carrying a seeded session like k6 does."""
    config = make_test_config(RATE_LIMIT_ENABLED=True)
    app = create_app(config)

    async def _session() -> AsyncIterator[AsyncSession]:
        yield session

    app.dependency_overrides[get_session] = _session
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url=TEST_BASE_URL,
        headers={"Origin": config.CORS_ORIGINS[0], "X-CSRF-Token": row["csrf"]},
        cookies={"__session": row["token"], "csrf_token": row["csrf"]},
    ) as client:
        yield client


async def test_seeded_tokens_book_like_k6_and_three_attempts_never_hit_a_limit(
    db_session: AsyncSession, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-14T08:00:00+05:30")
    await make_settings(db_session)
    result = await seed.seed(db_session, make_test_config(RATE_LIMIT_ENABLED=True))
    student = next(r for r in result.tokens if r["role"] == "student")
    staff = next(r for r in result.tokens if r["role"] == "admin")

    async with _app_client(db_session, student) as client:
        grid = (await client.get(f"/api/v1/slots?sport_id={result.sport_id}")).json()
        target = next(
            {
                "venue_id": v["venue_id"],
                "start_time": s["start"],
                "end_time": s["end"],
                "companions": 0,
            }
            for v in grid["venues"]
            for s in v["slots"]
            if s["state"] == "open" and "T16:00" in s["start"]
        )
        statuses = [
            (await client.post("/api/v1/bookings", json=target)).status_code for _ in range(3)
        ]
    async with _app_client(db_session, staff) as client:
        board = await client.get("/api/v1/admin/bookings/today")

    assert statuses == [201, 409, 409]
    assert board.status_code == 200


def _invariant_queries(expected: int) -> list[str]:
    sql = "\n".join(
        line
        for line in INVARIANTS.read_text(encoding="utf-8").splitlines()
        if not line.startswith("\\echo") and not line.startswith("--")
    )
    return [q.strip() for q in sql.replace(":expected", str(expected)).split(";") if q.strip()]


async def _violations(session: AsyncSession, expected: int) -> list[int]:
    found = []
    for number, query in enumerate(_invariant_queries(expected), start=1):
        if (await session.execute(text(query))).first() is not None:
            found.append(number)
    return found


async def test_the_invariant_queries_catch_an_over_booking_and_a_count_mismatch(
    db_session: AsyncSession, test_config: AppConfig
) -> None:
    result = await seed.seed(db_session, test_config)
    court = await db_session.get(Venue, result.venue_ids[0])
    first = await db_session.scalar(select(User).where(User.email == seed.student_email(1)))
    second = await db_session.scalar(select(User).where(User.email == seed.student_email(2)))
    assert court is not None and first is not None and second is not None
    # The database clock decides "today" in invariant 6, so use the real IST date.
    start = await db_session.scalar(
        text(
            "SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date + time '16:00') "
            "AT TIME ZONE 'Asia/Kolkata'"
        )
    )
    await make_booking(db_session, first, court, start)
    assert len(_invariant_queries(1)) == 6
    assert await _violations(db_session, expected=1) == []
    assert await _violations(db_session, expected=0) == [6]

    await make_booking(db_session, second, court, start, spot_no=2)  # capacity 1: over-booked

    assert await _violations(db_session, expected=2) == [1, 2]
