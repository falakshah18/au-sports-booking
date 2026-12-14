"""``scripts.loadtest_seed`` (#102): the guard, the seeded rows, the tokens and ``--cleanup``."""

from datetime import timedelta

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.session import decode_session_token, verify_csrf_token
from app.core.config import AppConfig
from app.core.time import now_utc, today_ist
from app.models import Booking, Program, Sport, User, Venue
from app.models.enums import Role, VerificationStatus
from scripts import loadtest_seed as seed
from tests.factories import make_booking, make_staff, make_student, make_venue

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
    assert sorted(roles) == sorted(
        [Role.SUPER_ADMIN, *[Role.RECEPTION_ADMIN] * 2, *[Role.VIEW_ONLY] * 2]
    )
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
