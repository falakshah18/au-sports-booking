"""``app.e2e_fixtures`` (#91) on the migrated PostgreSQL: what ``reset`` and ``seed-booking`` leave.

The Playwright specs rely on this data, so each spec can run after any other (or twice) and
still start from the same state.
"""

from datetime import UTC, datetime, time, timedelta
from pathlib import Path

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.e2e_fixtures import COURTS, USERS, reset, seed_booking, seed_failed_email
from app.models import Booking, EmailOutbox, Program, User, Venue
from app.models.enums import (
    BookingStatus,
    EmailStatus,
    EmailTemplate,
    Role,
    VerificationStatus,
)
from app.models.privacy_version import PrivacyVersion
from app.models.rate_limit_counter import RateLimitCounter
from app.repositories.system_settings import get_system_settings
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.formatting import first_name
from app.services.email.render import render as render_email
from app.services.email_outbox_admin import get_summary, summarize_error
from tests.factories import make_settings

pytestmark = pytest.mark.db

NOW = datetime(2026, 12, 15, 10, 30, tzinfo=IST)


@pytest.fixture(autouse=True)
async def _settings_row(db_session: AsyncSession) -> None:
    await make_settings(db_session)  # migrate seeds it in the stack (python -m app.seed)


async def _count(session: AsyncSession, table: str) -> int:
    return int((await session.execute(text(f"SELECT count(*) FROM {table}"))).scalar_one())  # noqa: S608


async def test_reset_seeds_the_fixture_people_courts_and_settings(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await reset(db_session, tmp_path, NOW)

    users = {user.email: user for user in (await db_session.scalars(select(User))).all()}
    assert set(users) == {email for email, *_ in USERS}
    for email, full_name, role, state in USERS:
        user = users[email]
        assert (user.full_name, user.role) == (full_name, role)
        if state == "new":
            assert user.verification_status is VerificationStatus.PENDING
            assert user.id_card_front_path is None and user.terms_accepted_at is None
        elif state == "pending":
            assert user.verification_status is VerificationStatus.PENDING
            assert user.onboarding_complete and user.verified_until is None
        elif state == "rejected":
            assert user.verification_status is VerificationStatus.REVOKED
            assert user.rejection_code is not None and user.onboarding_complete
        elif state == "expired":
            assert user.verification_status is VerificationStatus.EXPIRED
            assert user.verified_until is not None and user.verified_until < NOW.date()
        else:
            assert user.verification_status is VerificationStatus.APPROVED
        if state == "approved":
            assert user.verified_until == NOW.date() + timedelta(days=180)
            assert user.id_card_front_path and (tmp_path / user.id_card_front_path).is_file()
    assert {u.role for u in users.values()} >= {
        Role.SUPER_ADMIN,
        Role.ADMIN,
    }

    venues = (await db_session.scalars(select(Venue))).all()
    assert sorted(v.name for v in venues) == sorted(court for _, court in COURTS)
    assert {v.capacity for v in venues} == {1}
    assert await db_session.scalar(select(func.count()).select_from(Program)) == 0

    settings = await get_system_settings(db_session)
    assert (settings.opening_time, settings.closing_time) == (time(0, 0), time(23, 59))
    assert settings.walk_in_cutoff_mins == 0
    assert settings.default_daily_quota == 2 and settings.advance_booking_days == 1


async def test_reset_twice_gives_the_same_data_and_empties_what_the_specs_made(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await reset(db_session, tmp_path, NOW)
    await seed_booking(
        db_session,
        student_email=USERS[0][0],
        venue_name=COURTS[0][1],
        slot_name="current",
        now=NOW,
    )
    assert await _count(db_session, "bookings") == 1

    await reset(db_session, tmp_path, NOW)

    for table in ("bookings", "admin_blocks", "email_outbox", "audit_logs"):
        assert await _count(db_session, table) == 0, table
    assert await _count(db_session, "users") == len(USERS)
    assert await _count(db_session, "venues") == len(COURTS)


async def test_reset_clears_the_rate_limit_counters(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    # Every verified sign-in counts per email (10 per 10 minutes, #30) and the specs sign the
    # same fixture people in again and again: a counter left from the last run (or the last
    # spec) turns a later sign-in into 429 RATE_LIMITED.
    db_session.add(
        RateLimitCounter(key="auth_google_email:abc", window_start=datetime.now(UTC), count=10)
    )
    await db_session.flush()

    await reset(db_session, tmp_path, NOW)

    assert await _count(db_session, "rate_limit_counters") == 0


async def test_reset_clears_published_privacy_notices(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    # A spec publishes a privacy notice as the Super admin; left over, it would replace the
    # built-in notice in every later spec and run (the e2e privacy spec found this).
    db_session.add(PrivacyVersion(version="2026-12-22", body="Left over by an earlier run."))
    await db_session.flush()

    await reset(db_session, tmp_path, NOW)

    assert await _count(db_session, "privacy_versions") == 0


@pytest.mark.parametrize(
    ("slot_name", "start"),
    [
        ("current", datetime(2026, 12, 15, 10, tzinfo=IST)),
        ("next", datetime(2026, 12, 15, 11, tzinfo=IST)),
        ("tomorrow-10:00", datetime(2026, 12, 16, 10, tzinfo=IST)),
        ("tomorrow-12:00", datetime(2026, 12, 16, 12, tzinfo=IST)),
    ],
)
async def test_seed_booking_books_spot_one_through_the_booking_service(
    db_session: AsyncSession, tmp_path: Path, slot_name: str, start: datetime
) -> None:
    await reset(db_session, tmp_path, NOW)

    await seed_booking(
        db_session,
        student_email=USERS[1][0].upper(),  # emails are matched case-insensitively
        venue_name=COURTS[1][1],
        slot_name=slot_name,
        now=NOW,
    )

    booking = (await db_session.scalars(select(Booking))).one()
    assert booking.status is BookingStatus.CONFIRMED and booking.spot_no == 1
    assert booking.start_time == start
    assert booking.end_time == start + timedelta(hours=1)


async def test_seed_booking_refuses_an_unknown_student_or_court(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await reset(db_session, tmp_path, NOW)

    for student, court in ((USERS[0][0], "No such court"), ("nobody@ahduni.edu.in", COURTS[0][1])):
        with pytest.raises(LookupError):
            await seed_booking(
                db_session, student_email=student, venue_name=court, slot_name="next", now=NOW
            )
    assert await _count(db_session, "bookings") == 0


async def test_seed_failed_email_leaves_one_failed_approval_email_for_the_student(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await reset(db_session, tmp_path, NOW)
    email, full_name, *_ = USERS[0]

    await seed_failed_email(db_session, to_email=email.upper(), now=NOW)

    row = (await db_session.scalars(select(EmailOutbox))).one()
    assert row.to_email == email
    assert row.template is EmailTemplate.VERIFICATION_APPROVED
    assert row.status is EmailStatus.FAILED
    assert row.attempts >= 1 and row.sent_at is None
    # The Activity log shows a plain sentence for it, and the worker can render it on retry.
    assert summarize_error(row.last_error) == "Couldn't reach the mail server"
    rendered = render_email(row.template, row.payload)
    assert first_name(full_name) in rendered.text
    summary = await get_summary(db_session, now=NOW, daily_limit=100)
    assert summary.failed_last_7_days == 1


async def test_seed_failed_email_refuses_an_unknown_or_staff_address(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    await reset(db_session, tmp_path, NOW)
    staff = next(email for email, _, role, _ in USERS if role is not Role.STUDENT)

    for to_email in ("nobody@ahduni.edu.in", staff):
        with pytest.raises(LookupError):
            await seed_failed_email(db_session, to_email=to_email, now=NOW)
    assert await _count(db_session, "email_outbox") == 0
