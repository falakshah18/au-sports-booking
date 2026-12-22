"""Test data for the Playwright suite (#91): ``python -m app.e2e_fixtures reset | seed-booking |
seed-failed-email | clock``.

Run inside the stack: ``docker compose exec -T api python -m app.e2e_fixtures reset``. Refuses to
do anything unless ``APP_ENV=test`` (checked before it connects). Fixture people have made-up
names; no real student data.

``reset`` empties bookings, blocks, outbox, audit logs, rate-limit counters, users, courts and
programmes (as the owner role: ``audit_logs`` is append-only for the app role), then seeds three
whole courts, settings that do not depend on the time of day, and the twelve fixture users.
``seed-booking`` books through the booking service, so ``spot_no`` and quotas stay correct.
``seed-failed-email`` leaves one ``FAILED`` "You can now book" email for a fixture student, for the
Activity log's email problems banner and its Try again (#90).
``clock`` prints the server's "now" (moved back by ``TEST_CLOCK_OFFSET_SECONDS``), which the
Playwright browsers copy so the page and the API agree on the time.
"""

import argparse
import asyncio
import os
import re
import sys
from collections.abc import Sequence
from datetime import datetime, time, timedelta
from pathlib import Path
from typing import Final

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.time import IST, now_ist, now_utc
from app.db.migration_url import migration_database_url, normalize_async_url
from app.models import Sport, User, Venue
from app.models.enums import EmailStatus, RejectionCode, Role, VerificationStatus
from app.repositories.system_settings import get_system_settings
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.seed.photos import placeholder_id_card
from app.seed.slots import Slot, day_slots
from app.services.bookings import book_spot
from app.services.notifications import enqueue_verification_approved
from app.services.terms import TERMS_VERSION
from app.services.verification import set_verified_until
from app.storage.id_cards import write_id_card

EXIT_OK: Final = 0
EXIT_ERROR: Final = 1
EXIT_REFUSED: Final = 2

COURTS: Final = (
    ("Badminton", "Badminton Court 1"),
    ("Table tennis", "Table tennis Table 1"),
    ("Tennis", "Tennis Court"),
)
EMAIL_DOMAIN: Final = "@ahduni.edu.in"

# (email, full name, role, state): students are "approved", "new" (signed up, nothing sent), or
# "pending", "rejected", "expired" (photos sent, then waiting / not accepted / access ended); the
# last three exist for the accessibility scan of every student page (#92); the two extra pending
# students are approved or rejected by the ID check email spec (#88).
USERS: Final = (
    ("ananya.shah@ahduni.edu.in", "Ananya Shah", Role.STUDENT, "approved"),
    ("rohan.mehta@ahduni.edu.in", "Rohan Mehta", Role.STUDENT, "approved"),
    ("kavya.nair@ahduni.edu.in", "Kavya Nair", Role.STUDENT, "approved"),
    ("neel.desai@ahduni.edu.in", "Neel Desai", Role.STUDENT, "new"),
    ("meera.joshi@ahduni.edu.in", "Meera Joshi", Role.STUDENT, "pending"),
    ("dev.patel@ahduni.edu.in", "Dev Patel", Role.STUDENT, "pending"),
    ("isha.kapoor@ahduni.edu.in", "Isha Kapoor", Role.STUDENT, "pending"),
    ("farhan.ali@ahduni.edu.in", "Farhan Ali", Role.STUDENT, "rejected"),
    ("tara.menon@ahduni.edu.in", "Tara Menon", Role.STUDENT, "expired"),
    ("sunita.rao@ahduni.edu.in", "Sunita Rao", Role.SUPER_ADMIN, "staff"),
    ("imran.qureshi@ahduni.edu.in", "Imran Qureshi", Role.ADMIN, "staff"),
    ("leela.iyer@ahduni.edu.in", "Leela Iyer", Role.ADMIN, "staff"),
)

# Emptied by TRUNCATE (they hold the rows that point at users); the rest is deleted in this order.
# Not TRUNCATE ... CASCADE: that would also empty system_settings (updated_by -> users).
# rate_limit_counters: every verified sign-in counts per email (10 per 10 minutes, #30) and the
# specs sign the same people in again and again: counts left by earlier specs or runs give 429.
# privacy_versions: a notice a spec published would replace the built-in one in later specs.
_TRUNCATE = (
    "bookings, admin_blocks, email_outbox, audit_logs, rate_limit_counters, privacy_versions"
)
_DELETE = ("users", "venues", "sports", "programs")
_TOMORROW_AT = re.compile(r"tomorrow-([01]\d|2[0-3]):[0-5]\d")
# What a send that never reached the mail server leaves in ``last_error`` (the worker's format).
SEEDED_EMAIL_ERROR: Final = "TemporaryEmailError: connection refused (seeded by e2e_fixtures)"


def refuse_unless_test_env() -> None:
    """Raise ``PermissionError`` unless ``APP_ENV`` is explicitly ``test``."""
    if os.environ.get("APP_ENV") != "test":
        raise PermissionError("e2e_fixtures runs only with APP_ENV=test.")


def slot_arg(value: str) -> str:
    """argparse type of ``--slot``: ``current``, ``next`` or ``tomorrow-HH:MM`` (24-hour)."""
    if value in ("current", "next") or _TOMORROW_AT.fullmatch(value):
        return value
    raise argparse.ArgumentTypeError("use current, next or tomorrow-HH:MM (00:00 to 23:59)")


def pick_slot(slots: Sequence[Slot], which: str, now: datetime) -> Slot:
    """``current`` (contains ``now``), ``next`` (the one after) or ``tomorrow-HH:MM``."""
    if which.startswith("tomorrow-"):
        hhmm = which.removeprefix("tomorrow-")
        hour, minute = map(int, hhmm.split(":"))
        wanted = datetime.combine(now.date() + timedelta(days=1), time(hour, minute), tzinfo=IST)
        for slot in slots:
            if slot.start == wanted:
                return slot
        raise ValueError(f"No slot starts at tomorrow {hhmm}.")
    for index, slot in enumerate(slots):
        if slot.start <= now < slot.end:
            if which == "current":
                return slot
            if index + 1 < len(slots):
                return slots[index + 1]
            break
    raise ValueError(f"No {which} slot (it is outside opening hours).")


async def reset(session: AsyncSession, storage_dir: Path, now: datetime) -> None:
    """Empty the data tables and seed the fixtures. Commits."""
    await session.execute(text("UPDATE system_settings SET updated_by = NULL"))
    await session.execute(text(f"TRUNCATE {_TRUNCATE} RESTART IDENTITY"))
    for table in _DELETE:
        await session.execute(text(f"DELETE FROM {table}"))  # noqa: S608
    for sport_name, court_name in COURTS:
        session.add(
            Sport(name=sport_name, is_active=True, venues=[Venue(name=court_name, capacity=1)])
        )
    settings = await get_system_settings(session)
    settings.opening_time = time(0, 0)
    settings.closing_time = time(23, 59)
    settings.slot_duration_mins = 60
    settings.walk_in_cutoff_mins = 0
    settings.default_daily_quota = 2
    settings.advance_booking_days = 1  # "tomorrow" bookings and the clash check need it
    await session.flush()
    card = placeholder_id_card("front")
    for email, full_name, role, state in USERS:
        user = User(
            email=email,
            full_name=full_name,
            role=role,
            verification_status=VerificationStatus.PENDING,
            last_sign_in_at=now,
        )
        if role is not Role.STUDENT:
            user.verification_status = VerificationStatus.APPROVED
        elif state != "new":
            user.verification_status = VerificationStatus.APPROVED
            set_verified_until(user, now.date() + timedelta(days=180))
            user.id_card_front_path = write_id_card(card, storage_dir)
            user.id_card_back_path = write_id_card(card, storage_dir)
            user.id_card_uploaded_at = user.id_card_consent_at = now
            user.approved_at = now
            # Everyone with photos accepted the terms before sending them (ADR-014): a rejected
            # or expired student has to accept again before sending new ones.
            user.terms_accepted_at = now - timedelta(minutes=10)
            user.terms_version = TERMS_VERSION
            # The same step agrees to the privacy notice (22 Dec 2026).
            user.privacy_accepted_at = user.terms_accepted_at
            user.privacy_version = BUILT_IN_PRIVACY_VERSION
            if state == "pending":
                user.verification_status = VerificationStatus.PENDING
                set_verified_until(user, None)
                user.approved_at = None
            elif state == "rejected":
                user.verification_status = VerificationStatus.REVOKED
                set_verified_until(user, None)
                user.approved_at = None
                user.rejection_code = RejectionCode.PHOTO_UNCLEAR
                user.rejected_at = now
            elif state == "expired":
                user.verification_status = VerificationStatus.EXPIRED
                set_verified_until(user, now.date() - timedelta(days=1))
        session.add(user)
    await session.commit()


async def seed_booking(
    session: AsyncSession, *, student_email: str, venue_name: str, slot_name: str, now: datetime
) -> None:
    """Create one ``CONFIRMED`` booking through ``book_spot`` (commits)."""
    student = await session.scalar(select(User).where(User.email == student_email.lower()))
    venue = await session.scalar(select(Venue).where(Venue.name == venue_name))
    if student is None or venue is None:
        raise LookupError("Unknown student or court.")
    settings = await get_system_settings(session)
    slots: list[Slot] = []
    for day in (now.date(), now.date() + timedelta(days=1)):
        slots += day_slots(
            day,
            opening=settings.opening_time,
            closing=settings.closing_time,
            slot_mins=settings.slot_duration_mins,
            walk_in_cutoff_mins=settings.walk_in_cutoff_mins,
        )
    slot = pick_slot(slots, slot_name, now)
    await book_spot(
        session,
        student=student,
        venue_id=venue.id,
        start=slot.start,
        end=slot.end,
        now=now,
        enforce_window=False,
    )


async def seed_failed_email(session: AsyncSession, *, to_email: str, now: datetime) -> None:
    """Queue the "You can now book" email for a fixture student and leave it ``FAILED`` as the
    worker does after a send that never reached the mail server (commits).

    Created ``now``, so it counts in the summary's ``failed_last_7_days`` (the Activity log banner);
    the payload is a real one, so **Try again** sends it.
    """
    student = await session.scalar(select(User).where(User.email == to_email.strip().lower()))
    if student is None or student.role is not Role.STUDENT:
        raise LookupError("Unknown student.")
    if student.verified_until is None:
        raise ValueError("The student has no ID check end date to put in the email.")
    email = await enqueue_verification_approved(session, student, student.verified_until)
    email.created_at = now
    email.status = EmailStatus.FAILED
    email.attempts = 1
    email.last_error = SEEDED_EMAIL_ERROR
    await session.commit()


def build_parser() -> argparse.ArgumentParser:
    """Command line of ``python -m app.e2e_fixtures``."""
    parser = argparse.ArgumentParser(prog="python -m app.e2e_fixtures")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("reset", help="empty the data and seed the fixtures")
    commands.add_parser("clock", help="print the server's now (ISO 8601, with the test offset)")
    book = commands.add_parser("seed-booking", help="create one CONFIRMED booking")
    book.add_argument("--student", required=True, help="the student's email")
    book.add_argument("--venue", required=True, help="the court's name")
    book.add_argument(
        "--slot", required=True, type=slot_arg, help="current, next or tomorrow-HH:MM (24-hour)"
    )
    failed = commands.add_parser(
        "seed-failed-email", help="leave one FAILED approval email for a fixture student"
    )
    failed.add_argument("--to", required=True, help="the student's email")
    return parser


async def _run(args: argparse.Namespace) -> None:
    storage_dir = Path(os.environ.get("ID_CARD_STORAGE_DIR", "/data/id-cards"))
    # reset truncates, which the app role may not do; the seed commands run as the app role.
    if args.command == "reset":
        url = migration_database_url(purpose="resetting the E2E data")
    else:
        url = normalize_async_url(os.environ["DATABASE_URL"])
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            if args.command == "reset":
                await reset(session, storage_dir, now_ist())
            elif args.command == "seed-failed-email":
                await seed_failed_email(session, to_email=args.to, now=now_utc())
            else:
                await seed_booking(
                    session,
                    student_email=args.student,
                    venue_name=args.venue,
                    slot_name=args.slot,
                    now=now_ist(),
                )
    finally:
        await engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    """Run one command; ``2`` when refused or misused, ``1`` on any other failure."""
    args = build_parser().parse_args(argv)
    try:
        refuse_unless_test_env()
    except PermissionError as exc:
        sys.stderr.write(f"{exc}\n")
        return EXIT_REFUSED
    if args.command == "clock":  # the browser's clock follows this (frontend/e2e/global-setup.ts)
        sys.stdout.write(f"{now_utc().isoformat()}\n")
        return EXIT_OK
    try:
        asyncio.run(_run(args))
    except Exception as exc:
        sys.stderr.write(f"e2e_fixtures failed: {type(exc).__name__}: {exc}\n")
        return EXIT_ERROR
    return EXIT_OK


if __name__ == "__main__":
    raise SystemExit(main())
