"""AU's real sports and courts in the production seed (open item 21, answered 19 Dec 2026).

``python -m app.seed`` (the ``migrate`` job, every deploy) adds the sports office's list while the
database has no sports at all, and never touches the Super admin's Sports & courts after that.
Lawn tennis and pickleball share 2 courts, so they are one sport (open item 33, product owner,
19 Dec 2026). Expected rows are written out here, not imported from the seed.
"""

from datetime import datetime
from pathlib import Path

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import IST
from app.models import AuditLog, EmailOutbox, Sport, User, Venue
from app.models.enums import Role
from app.repositories.sports import SPORT_NAMES_LOCK_KEY
from app.seed.cli import run_seed
from app.seed.courts import AuSportsSeedResult, seed_au_sports
from app.services.bookings import book_spot
from app.services.sports_admin import create_sport, update_sport
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 21, 10, 0, tzinfo=IST)

EXPECTED = {
    "Badminton": ["Court 1", "Court 2", "Court 3", "Court 4", "Court 5"],
    "Basketball": ["Court 1"],
    "Cricket": ["Net 1", "Net 2"],
    "Football": ["Ground 1"],
    "Futsal": ["Court 1"],
    "Squash": ["Court 1", "Court 2"],
    "Table Tennis": ["Table 1", "Table 2"],
    "Tennis / Pickleball": ["Court 1", "Court 2"],
    "Volleyball": ["Court 1", "Court 2"],
}


async def _sports(session: AsyncSession) -> dict[str, list[str]]:
    """Every sport by name with its open courts, lowest number first."""
    rows = await session.execute(
        select(Sport.name, Venue.name)
        .join(Venue, Venue.sport_id == Sport.id)
        .where(Venue.is_active.is_(True))
        .order_by(Sport.name, Venue.id)
    )
    found: dict[str, list[str]] = {}
    for sport, court in rows:
        found.setdefault(sport, []).append(court)
    return found


async def _snapshot(session: AsyncSession) -> list[tuple[object, ...]]:
    rows = await session.execute(
        select(Sport.id, Sport.name, Sport.is_active, Venue.id, Venue.name, Venue.is_active)
        .join(Venue, Venue.sport_id == Sport.id)
        .order_by(Sport.id, Venue.id)
    )
    return [tuple(row) for row in rows]


async def test_an_empty_database_gets_exactly_the_paper_list(db_session: AsyncSession) -> None:
    result = await seed_au_sports(db_session)

    assert result == AuSportsSeedResult(sports_created=9, courts_created=18)
    assert result.changed
    assert await _sports(db_session) == EXPECTED
    sports = list(await db_session.scalars(select(Sport)))
    assert all(s.is_active for s in sports)
    # Every sport uses the booking rules' defaults, like one added on the page.
    assert all(s.daily_quota_override is None and s.slot_duration_override is None for s in sports)
    venues = list(await db_session.scalars(select(Venue)))
    assert len(venues) == 18
    assert all(v.capacity == 1 and v.is_whole_court and v.is_active for v in venues)
    # No actor, so no audit rows; and nobody is emailed.
    assert await db_session.scalar(select(func.count()).select_from(AuditLog)) == 0
    assert await db_session.scalar(select(func.count()).select_from(EmailOutbox)) == 0


async def test_a_second_run_adds_nothing(db_session: AsyncSession) -> None:
    await seed_au_sports(db_session)
    before = await _snapshot(db_session)

    result = await seed_au_sports(db_session)

    assert result == AuSportsSeedResult()
    assert not result.changed
    assert await _snapshot(db_session) == before


async def test_any_existing_sport_means_hands_off(db_session: AsyncSession) -> None:
    # A Super admin added one sport before this seed first ran: the list is never merged in.
    db_session.add(Sport(name="Hockey", is_active=True, venues=[Venue(name="Court 1")]))
    await db_session.flush()

    result = await seed_au_sports(db_session)

    assert result == AuSportsSeedResult()
    assert await _sports(db_session) == {"Hockey": ["Court 1"]}


async def test_a_closed_sport_also_means_hands_off(db_session: AsyncSession) -> None:
    db_session.add(Sport(name="Squash", is_active=False, venues=[Venue(name="Court 1")]))
    await db_session.flush()

    assert await seed_au_sports(db_session) == AuSportsSeedResult()
    assert await db_session.scalar(select(func.count()).select_from(Sport)) == 1


async def test_super_admin_changes_survive_every_later_deploy(db_session: AsyncSession) -> None:
    await seed_au_sports(db_session)
    await db_session.commit()
    actor = await make_staff(db_session, role=Role.SUPER_ADMIN)
    ids = {s.name: s.id for s in await db_session.scalars(select(Sport))}
    # Rename one sport, retire a badminton court, close volleyball, add a third cricket net.
    await update_sport(
        db_session,
        actor=actor,
        sport_id=ids["Futsal"],
        changes={"name": "Futsal (indoor)"},
        preview=False,
        now=NOW,
    )
    await update_sport(
        db_session,
        actor=actor,
        sport_id=ids["Badminton"],
        changes={"court_count": 4},
        preview=False,
        now=NOW,
    )
    await update_sport(
        db_session,
        actor=actor,
        sport_id=ids["Volleyball"],
        changes={"is_active": False},
        preview=False,
        now=NOW,
    )
    await update_sport(
        db_session,
        actor=actor,
        sport_id=ids["Cricket"],
        changes={"court_count": 3},
        preview=False,
        now=NOW,
    )
    before = await _snapshot(db_session)

    assert await seed_au_sports(db_session) == AuSportsSeedResult()

    assert await _snapshot(db_session) == before
    found = await _sports(db_session)
    assert "Futsal" not in found and found["Futsal (indoor)"] == ["Court 1"]
    assert found["Badminton"] == ["Court 1", "Court 2", "Court 3", "Court 4"]
    assert found["Cricket"] == ["Net 1", "Net 2", "Net 3"]
    closed = await db_session.scalar(select(Sport).where(Sport.name == "Volleyball"))
    assert closed is not None and not closed.is_active


async def test_super_admin_can_add_another_sport_after_the_seed(db_session: AsyncSession) -> None:
    await seed_au_sports(db_session)
    actor = await make_staff(db_session, role=Role.SUPER_ADMIN)
    await db_session.commit()

    # A seeded name is taken in any case, exactly as for a sport added on the page.
    with pytest.raises(ApiError) as clash:
        await create_sport(db_session, actor=actor, name="cricket", court_count=1)
    assert clash.value.status_code == 409
    actor_id = actor.id
    await db_session.rollback()
    again = await db_session.get(User, actor_id)
    assert again is not None
    created = await create_sport(db_session, actor=again, name="Hockey", court_count=1)

    assert created.court_count == 1
    assert await seed_au_sports(db_session) == AuSportsSeedResult()
    assert len(await _sports(db_session)) == 10


@pytest.mark.slow
async def test_a_pickleball_booking_takes_the_court_from_lawn_tennis(
    committed_db: CommittedDb,
) -> None:
    # Open item 33 (product owner, 19 Dec 2026): lawn tennis and pickleball are played on the
    # same 2 courts. Seeded as one sport, a booking of "Tennis / Pickleball · Court 1" for either
    # game is the only booking that court has in that hour; the other court stays free.
    async with committed_db.session() as setup:
        await make_settings(setup)
        await seed_au_sports(setup)
        first = await make_student(setup)
        second = await make_student(setup)
        await setup.commit()
        courts = dict(
            (
                await setup.execute(
                    select(Venue.name, Venue.id)
                    .join(Sport, Sport.id == Venue.sport_id)
                    .where(Sport.name == "Tennis / Pickleball")
                )
            ).all()
        )
    assert sorted(courts) == ["Court 1", "Court 2"]
    start = datetime(2026, 12, 21, 17, 0, tzinfo=IST)
    end = datetime(2026, 12, 21, 18, 0, tzinfo=IST)

    async def book(student: User, court: str) -> object:
        async with committed_db.session() as session:
            return await book_spot(
                session, student=student, venue_id=courts[court], start=start, end=end, now=NOW
            )

    await book(first, "Court 1")
    with pytest.raises(ApiError) as taken:
        await book(second, "Court 1")
    assert taken.value.error_code is ErrorCode.SLOT_FULL
    await book(second, "Court 2")


# --- The real command path, committed -----------------------------------------------------------


@pytest.mark.slow
async def test_the_production_seed_run_adds_the_list_once(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    url = committed_db.engine.url.render_as_string(hide_password=False)

    await run_seed(url, dev=False, storage_dir=tmp_path, now=NOW)
    async with committed_db.session() as check:
        first = await _snapshot(check)
        assert await _sports(check) == EXPECTED
    await run_seed(url, dev=False, storage_dir=tmp_path, now=NOW)

    async with committed_db.session() as check:
        assert await _snapshot(check) == first


@pytest.mark.slow
async def test_the_dev_seed_never_gets_the_real_list(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    # Local development and the tests keep their 6 sample sports and 9 sample courts.
    url = committed_db.engine.url.render_as_string(hide_password=False)

    await run_seed(url, dev=True, storage_dir=tmp_path / "id-cards", now=NOW)

    async with committed_db.session() as check:
        names = set(await check.scalars(select(Sport.name)))
        assert names == {"Badminton", "Table Tennis", "Tennis", "Basketball", "Football", "Hockey"}
        assert await check.scalar(select(func.count()).select_from(Venue)) == 9


@pytest.mark.slow
@pytest.mark.parametrize("name", ["Badminton", "Hockey"])
async def test_a_super_admin_adding_a_sport_during_a_deploy_never_breaks_it(
    committed_db: CommittedDb, tmp_path: Path, name: str
) -> None:
    # Attack: the deploy's seed and a Super admin's "Add a sport" at the same moment. The name
    # lock puts one after the other: either the seed ran first (the list, plus "Hockey", or a 409
    # for a second "Badminton") or the Super admin did (their one sport, and the seed adds none).
    # Never a half list, a duplicate, or a failed migrate job.
    url = committed_db.engine.url.render_as_string(hide_password=False)
    async with committed_db.session() as setup:
        actor = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()

    async def add_on_the_page() -> object:
        async with committed_db.session() as session:
            staff = await session.get(User, actor.id)
            assert staff is not None
            return await create_sport(session, actor=staff, name=name, court_count=1)

    seed_outcome, page_outcome = await run_concurrently(
        run_seed(url, dev=False, storage_dir=tmp_path, now=NOW), add_on_the_page()
    )

    assert seed_outcome is None
    async with committed_db.session() as check:
        found = await _sports(check)
    if isinstance(page_outcome, ApiError):
        assert page_outcome.status_code == 409 and name == "Badminton"
        assert found == EXPECTED
    elif found == {name: ["Court 1"]}:
        pass  # the Super admin was first: the seed added nothing
    else:
        assert name == "Hockey" and found == {**EXPECTED, "Hockey": ["Court 1"]}


async def test_sport_name_lock_is_held_by_the_seed(db_session: AsyncSession) -> None:
    # The seed takes the same advisory lock as "Add a sport" before it looks at the table.
    await seed_au_sports(db_session)
    held = await db_session.scalar(
        text(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND granted "
            "AND pid = pg_backend_pid() AND objid = :key"
        ),
        {"key": SPORT_NAMES_LOCK_KEY},
    )
    assert held == 1
