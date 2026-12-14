"""Seed (and remove) the data for the 8 AM booking-rush load test (#102, ``loadtest/README.md``).

Creates the sport "Load test" with 5 whole courts, 500 ``APPROVED`` students
(``loadtest.s001@ahduni.edu.in`` ...), 5 staff, and writes one session JWT plus CSRF value per
user (signed with this environment's ``JWT_SECRET`` by the app's own token function) for k6.

Refuses unless ``--confirm-non-production`` is given and every existing student's email starts with
``loadtest.``. ``--cleanup`` deletes everything this script creates. Logs counts only.
The tokens file holds live sessions: never commit it, delete it after the run.
"""

import argparse
import asyncio
import json
import logging
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, Final

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.auth.session import create_session_token, new_csrf_token
from app.core.config import AppConfig, get_config
from app.core.time import now_utc, today_ist
from app.models.booking import Booking
from app.models.enums import Role, VerificationStatus
from app.models.program import Program
from app.models.sport import Sport, Venue
from app.models.user import User
from app.services.terms import TERMS_VERSION
from app.storage.id_cards import new_relative_path

logger = logging.getLogger("scripts.loadtest_seed")

PREFIX: Final = "loadtest."
DOMAIN: Final = "@ahduni.edu.in"
SPORT_NAME: Final = "Load test"
PROGRAM_NAME: Final = "Load test programme"
COURTS: Final = 5
STUDENTS: Final = 500
TOKEN_HOURS: Final = 3
STAFF_ROLES: Final = (
    (Role.SUPER_ADMIN, 1),
    (Role.RECEPTION_ADMIN, 2),
    (Role.VIEW_ONLY, 2),
)


class RefusedError(Exception):
    """The guard said no; nothing was written."""


def student_email(n: int) -> str:
    return f"{PREFIX}s{n:03d}{DOMAIN}"


def staff_email(role: Role, n: int) -> str:
    return f"{PREFIX}{role.value.replace('_', '')}{n}{DOMAIN}"


async def check_guard(session: AsyncSession) -> None:
    """Refuse when any student's email does not start with ``loadtest.``."""
    real = await session.scalar(
        select(func.count())
        .select_from(User)
        .where(User.role == Role.STUDENT, ~User.email.startswith(PREFIX))
    )
    if real:
        raise RefusedError(f"{real} student(s) without the {PREFIX!r} prefix exist")


@dataclass(frozen=True)
class SeedResult:
    sport_id: int
    venue_ids: list[int]
    tokens: list[dict[str, Any]]


def _token_row(user: User, config: AppConfig) -> dict[str, Any]:
    token, jti = create_session_token(user.id, config)
    return {
        "email": user.email,
        "role": user.role.value,
        "user_id": str(user.id),
        "token": token,
        "csrf": new_csrf_token(jti, config),
    }


async def seed(session: AsyncSession, config: AppConfig) -> SeedResult:
    """Create what is missing (re-runs are safe) and sign a fresh token for every user.

    Flushes but never commits.
    """
    longer = config.model_copy(update={"JWT_EXPIRE_MINUTES": TOKEN_HOURS * 60})
    sport = await session.scalar(select(Sport).where(Sport.name == SPORT_NAME))
    if sport is None:
        sport = Sport(name=SPORT_NAME)
        session.add(sport)
        await session.flush()
    have = set(await session.scalars(select(Venue.name).where(Venue.sport_id == sport.id)))
    for i in range(1, COURTS + 1):
        if f"Load test court {i}" not in have:
            session.add(Venue(sport_id=sport.id, name=f"Load test court {i}", capacity=1))
    program = await session.scalar(select(Program).where(Program.name == PROGRAM_NAME))
    if program is None:
        program = Program(name=PROGRAM_NAME, is_active=True)
        session.add(program)
    await session.flush()

    wanted: list[tuple[str, Role, int]] = [
        (student_email(n), Role.STUDENT, n) for n in range(1, STUDENTS + 1)
    ]
    for role, count in STAFF_ROLES:
        wanted += [(staff_email(role, n), role, n) for n in range(1, count + 1)]
    existing = {
        u.email: u for u in await session.scalars(select(User).where(User.email.startswith(PREFIX)))
    }
    now = now_utc()
    year = today_ist().year
    users: list[User] = []
    for email, role, n in wanted:
        user = existing.get(email)
        if user is None:
            values: dict[str, Any] = {
                "email": email,
                "full_name": f"Load Test {role.value} {n:03d}",
                "role": role,
                "verification_status": VerificationStatus.APPROVED,
                "last_sign_in_at": now,
            }
            if role == Role.STUDENT:
                values |= {
                    "verified_until": today_ist() + timedelta(days=30),
                    "program_id": program.id,
                    "admission_year": year - 1,
                    "graduation_year": year + 3,
                    # Dummy paths: no photo files exist, which is fine until staff open a photo.
                    "id_card_front_path": new_relative_path(),
                    "id_card_back_path": new_relative_path(),
                    "id_card_uploaded_at": now,
                    "id_card_consent_at": now,
                    "terms_accepted_at": now,
                    "terms_version": TERMS_VERSION,
                }
            user = User(**values)
            session.add(user)
        users.append(user)
    await session.flush()
    venue_ids = list(
        await session.scalars(select(Venue.id).where(Venue.sport_id == sport.id).order_by(Venue.id))
    )
    return SeedResult(sport.id, venue_ids, [_token_row(u, longer) for u in users])


async def cleanup(session: AsyncSession) -> dict[str, int]:
    """Delete the load-test bookings, users, courts, sport and programme. Never commits."""
    ids = select(User.id).where(User.email.startswith(PREFIX))
    venues = select(Venue.id).join(Sport).where(Sport.name == SPORT_NAME)
    counts: dict[str, int] = {}
    # Bookings first (RESTRICT foreign keys); on the load-test courts or by load-test users.
    r = await session.execute(
        delete(Booking).where(Booking.user_id.in_(ids) | Booking.venue_id.in_(venues))
    )
    counts["bookings"] = r.rowcount  # type: ignore[attr-defined]
    for name, stmt in (
        ("users", delete(User).where(User.email.startswith(PREFIX))),
        ("venues", delete(Venue).where(Venue.id.in_(venues))),
        ("sports", delete(Sport).where(Sport.name == SPORT_NAME)),
        ("programs", delete(Program).where(Program.name == PROGRAM_NAME)),
    ):
        counts[name] = (await session.execute(stmt)).rowcount  # type: ignore[attr-defined]
    return counts


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m scripts.loadtest_seed", description=__doc__)
    parser.add_argument("--confirm-non-production", action="store_true")
    parser.add_argument("--cleanup", action="store_true", help="delete the load-test data")
    parser.add_argument(
        "--tokens-out",
        default="tokens.json",
        help="where to write tokens ('-' = stdout, for `compose run -T ... > tokens.json`)",
    )
    return parser


async def run(args: argparse.Namespace, config: AppConfig) -> str | None:
    """Seed or clean up; return the tokens file's JSON text (None for cleanup)."""
    engine = create_async_engine(
        config.DATABASE_URL.get_secret_value(), poolclass=NullPool, hide_parameters=True
    )
    try:
        async with AsyncSession(engine, expire_on_commit=False) as session, session.begin():
            await check_guard(session)
            if args.cleanup:
                logger.info("cleanup: deleted %s", await cleanup(session))
                return None
            result = await seed(session, config)
        payload = {
            "sport_id": result.sport_id,
            "venue_ids": result.venue_ids,
            "users": result.tokens,
        }
        logger.info("seeded %d users, %d courts", len(result.tokens), len(result.venue_ids))
        return json.dumps(payload)
    finally:
        await engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(message)s")
    if not args.confirm_non_production:
        logger.error("refused: pass --confirm-non-production (never on production)")
        return 2
    try:
        text = asyncio.run(run(args, get_config()))
    except RefusedError as exc:
        logger.error("refused: %s; nothing was written", exc)
        return 2
    if text is not None:
        if args.tokens_out == "-":
            sys.stdout.write(text)
        else:
            Path(args.tokens_out).write_text(text, encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
