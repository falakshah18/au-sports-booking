"""``manual_book`` and ``book_spot(before_commit=...)`` on PostgreSQL (#284).

The staff manual booking is ``book_spot`` plus three things: the target is looked up (a student,
else ``404``), refusals about the student are worded for the staff member, and one audit row is
written in the booking's own transaction. Everything else (locks, checks, ``spot_no``) is
``book_spot``'s and is covered in ``test_bookings_service.py``. Clock: Monday 2026-12-14 10:00 IST.
"""

import uuid
from collections.abc import Callable, Iterator
from datetime import date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import event, func, select, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import IST
from app.models import AuditLog, Booking, User, Venue
from app.models.enums import AuditAction, Role, VerificationStatus
from app.repositories import users as users_repo
from app.services.bookings import book_spot
from app.services.manual_booking import manual_book
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 14, 10, 0, tzinfo=IST)


def at(hour: int, minute: int = 0, day: int = 20) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def manual(
    session: AsyncSession,
    actor: User,
    student: User | uuid.UUID,
    venue: Venue,
    start: datetime,
    *,
    bypass_quota: bool = False,
    now: datetime = NOW,
) -> Any:
    return await manual_book(
        session,
        actor=actor,
        user_id=student if isinstance(student, uuid.UUID) else student.id,
        venue_id=venue.id,
        start=start,
        end=start + timedelta(hours=1),
        bypass_quota=bypass_quota,
        now=now,
    )


async def refused(coro: Any, status: int, code: ErrorCode) -> ApiError:
    with pytest.raises(ApiError) as info:
        await coro
    assert (info.value.status_code, info.value.error_code) == (status, code), info.value.message
    return info.value


@pytest.fixture
def statements(migrated_engine: AsyncEngine) -> Iterator[list[str]]:
    sent: list[str] = []

    def record(*args: Any) -> None:
        sent.append(" ".join(str(args[2]).split()))

    event.listen(migrated_engine.sync_engine, "before_cursor_execute", record)
    try:
        yield sent
    finally:
        event.remove(migrated_engine.sync_engine, "before_cursor_execute", record)


def _index(statements: list[str], predicate: Callable[[str], bool]) -> int:
    matches = [i for i, sql in enumerate(statements) if predicate(sql)]
    assert len(matches) == 1, matches
    return matches[0]


# --- What it writes ---------------------------------------------------------------------------


async def test_books_beyond_the_advance_window_and_writes_one_audit_row(
    db_session: AsyncSession,
) -> None:
    admin = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session)
    venue = await make_venue(db_session, capacity=2)

    out = await manual(db_session, admin, student, venue, at(9))

    assert out.booking_date == date(2026, 12, 20)
    row = (await db_session.execute(select(AuditLog))).scalar_one()
    assert row.action_type == AuditAction.BOOKING_MANUAL_CREATED
    assert (row.actor_id, row.actor_role) == (admin.id, Role.ADMIN)
    assert row.target_id == str(out.id)
    assert row.details["student_id"] == str(student.id)
    assert row.details["after"] == {
        "status": "CONFIRMED",
        "spot_no": out.spot_no,
        "player_count": 1,
    }
    assert row.details["bypass_quota"] is False


async def test_the_audit_row_records_a_bypassed_quota(db_session: AsyncSession) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    sport = await make_sport(db_session)
    first, second = await make_venue(db_session, sport), await make_venue(db_session, sport)
    await make_booking(db_session, student, first, at(9))

    await manual(db_session, admin, student, second, at(11), bypass_quota=True)

    row = (await db_session.execute(select(AuditLog))).scalar_one()
    assert row.details["bypass_quota"] is True


async def test_the_audit_row_is_written_after_the_locks_and_the_insert(
    db_session: AsyncSession, statements: list[str]
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    venue = await make_venue(db_session, capacity=2)
    statements.clear()

    await manual(db_session, admin, student, venue, at(9))

    user_lock = _index(statements, lambda s: "FROM users" in s and "FOR NO KEY UPDATE" in s)
    sport_lock = _index(statements, lambda s: "FROM sports" in s and s.endswith("FOR SHARE"))
    venue_lock = _index(statements, lambda s: "FROM venues" in s and s.endswith("FOR UPDATE"))
    booking_insert = _index(statements, lambda s: s.startswith("INSERT INTO bookings"))
    audit_insert = _index(statements, lambda s: s.startswith("INSERT INTO audit_logs"))
    assert user_lock < sport_lock < venue_lock < booking_insert < audit_insert
    # The staff member's own row is never locked, so no staff change can wait on it (§2).
    assert not any("FROM users" in s and s.endswith(" FOR UPDATE") for s in statements)
    assert sum("FROM users" in s and "FOR NO KEY UPDATE" in s for s in statements) == 1


async def test_a_refusal_writes_no_audit_row(db_session: AsyncSession) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    venue = await make_venue(db_session, capacity=1)
    await make_booking(db_session, await make_student(db_session), venue, at(9))

    await refused(manual(db_session, admin, student, venue, at(9)), 409, ErrorCode.SLOT_FULL)

    assert await db_session.scalar(select(func.count()).select_from(AuditLog)) == 0


# --- Who the target may be --------------------------------------------------------------------


async def test_an_unknown_id_and_a_staff_member_are_404(db_session: AsyncSession) -> None:
    admin = await make_staff(db_session)
    venue = await make_venue(db_session)

    await refused(manual(db_session, admin, uuid.uuid4(), venue, at(9)), 404, ErrorCode.NOT_FOUND)
    await refused(manual(db_session, admin, admin, venue, at(9)), 404, ErrorCode.NOT_FOUND)
    await refused(
        manual(db_session, admin, await make_staff(db_session), venue, at(9)),
        404,
        ErrorCode.NOT_FOUND,
    )


@pytest.mark.parametrize(
    ("kwargs", "fragment"),
    [
        ({"status": VerificationStatus.PENDING}, "ID check isn't approved"),
        ({"status": VerificationStatus.REVOKED}, "ID check isn't approved"),
        ({"with_id_card": False}, "ID check isn't approved"),
        ({"status": VerificationStatus.EXPIRED}, "access ended on"),
        ({"verified_until": date(2026, 12, 13)}, "access ended on 13 December 2026"),
        ({"verified_until": date(2026, 12, 19)}, "access ends on 19 December 2026"),
    ],
)
async def test_the_reasons_a_student_cannot_be_booked_are_worded_for_staff(
    db_session: AsyncSession, kwargs: dict[str, Any], fragment: str
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session, **kwargs)
    venue = await make_venue(db_session)

    err = await refused(
        manual(db_session, admin, student, venue, at(9)), 403, ErrorCode.ACCOUNT_UNVERIFIED
    )

    assert fragment in err.message
    assert "Your" not in err.message
    assert "This student" in err.message


@pytest.mark.parametrize(
    "terms",
    [
        {"terms_accepted_at": None, "terms_version": None},
        {"terms_version": "2026-01-01"},
    ],
    ids=["never-accepted", "older-version"],
)
async def test_a_desk_booking_skips_the_accepted_terms_check(
    db_session: AsyncSession, terms: dict[str, Any]
) -> None:
    """Decided 18 Dec 2026 (api-design.md, manual booking): the terms are not checked."""
    admin = await make_staff(db_session)
    student = await make_student(db_session, **terms)
    venue = await make_venue(db_session)

    out = await manual(db_session, admin, student, venue, at(9))

    assert out.user_id == student.id
    row = (await db_session.execute(select(AuditLog))).scalar_one()
    assert row.action_type == AuditAction.BOOKING_MANUAL_CREATED
    assert row.details["student_id"] == str(student.id)


async def test_the_students_own_booking_still_needs_the_terms_accepted(
    db_session: AsyncSession,
) -> None:
    """``enforce_terms`` defaults to True: only the desk path skips it."""
    student = await make_student(db_session, terms_accepted_at=None, terms_version=None)
    venue = await make_venue(db_session)

    await refused(
        book_spot(
            db_session,
            student=student,
            venue_id=venue.id,
            start=at(9, day=14),
            end=at(10, day=14),
            now=NOW,
        ),
        403,
        ErrorCode.TERMS_NOT_ACCEPTED,
    )


async def test_skipping_the_terms_still_refuses_an_unverified_student(
    db_session: AsyncSession,
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(
        db_session, status=VerificationStatus.PENDING, terms_accepted_at=None
    )
    venue = await make_venue(db_session)

    await refused(
        manual(db_session, admin, student, venue, at(9)), 403, ErrorCode.ACCOUNT_UNVERIFIED
    )
    assert (await db_session.execute(select(AuditLog))).first() is None


async def test_a_student_promoted_to_staff_after_the_read_is_refused_under_the_lock(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The role is read again under the ``users`` lock, as ``verification_status`` is."""
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    venue = await make_venue(db_session)
    real = users_repo.get_user_by_id

    async def read_then_promote(session: AsyncSession, user_id: uuid.UUID) -> User | None:
        found = await real(session, user_id)
        change = update(User).where(User.id == user_id)
        # The other transaction's change: the session's copy does not see it until the lock.
        await session.execute(
            change.values(role=Role.ADMIN, verified_until=None).execution_options(
                synchronize_session=False
            )
        )
        return found

    monkeypatch.setattr(users_repo, "get_user_by_id", read_then_promote)

    await refused(
        manual(db_session, admin, student, venue, at(9)), 403, ErrorCode.ACCOUNT_UNVERIFIED
    )

    assert await db_session.scalar(select(func.count()).select_from(Booking)) == 0


async def test_a_student_deleted_after_the_read_is_404_never_a_401_that_signs_staff_out(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    venue = await make_venue(db_session)

    async def gone(*_args: object) -> None:
        return None

    monkeypatch.setattr(users_repo, "get_for_update", gone)

    await refused(manual(db_session, admin, student, venue, at(9)), 404, ErrorCode.NOT_FOUND)


async def test_a_student_revoked_after_the_read_is_refused_under_the_lock(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = await make_staff(db_session)
    student = await make_student(db_session)
    venue = await make_venue(db_session)
    real = users_repo.get_user_by_id

    async def read_then_revoke(session: AsyncSession, user_id: uuid.UUID) -> User | None:
        found = await real(session, user_id)
        revoke = update(User).where(User.id == user_id)
        await session.execute(
            revoke.values(verification_status="REVOKED").execution_options(
                synchronize_session=False
            )
        )
        return found

    monkeypatch.setattr(users_repo, "get_user_by_id", read_then_revoke)

    err = await refused(
        manual(db_session, admin, student, venue, at(9)), 403, ErrorCode.ACCOUNT_UNVERIFIED
    )

    assert "ID check" in err.message
    assert await db_session.scalar(select(func.count()).select_from(Booking)) == 0


# --- The hook in book_spot --------------------------------------------------------------------


async def test_before_commit_runs_once_with_the_new_booking_and_not_on_a_refusal(
    db_session: AsyncSession,
) -> None:
    student = await make_student(db_session)
    venue = await make_venue(db_session, capacity=1)
    seen: list[Booking] = []

    async def hook(booking: Booking) -> None:
        seen.append(booking)

    out = await book_spot(
        db_session,
        student=student,
        venue_id=venue.id,
        start=at(9),
        end=at(10),
        now=NOW,
        enforce_window=False,
        before_commit=hook,
    )
    other = await make_student(db_session)
    with pytest.raises(ApiError):
        await book_spot(
            db_session,
            student=other,
            venue_id=venue.id,
            start=at(9),
            end=at(10),
            now=NOW,
            enforce_window=False,
            before_commit=hook,
        )

    assert [b.id for b in seen] == [out.id]
