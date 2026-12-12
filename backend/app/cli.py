"""Operations commands: ``python -m app.cli <command>`` (``docker compose exec api ...``).

``grant-super-admin <email>`` is the break-glass way back in when every Super admin is gone
(docs/03-architecture/auth.md "Operations"). It needs shell access to the server and writes an
audit row every time.
"""

import argparse
import asyncio
import sys
from collections.abc import Sequence

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config
from app.db.session import create_engine, create_session_factory
from app.services.bootstrap import GrantOutcome, InvalidAuEmailError, grant_super_admin

EXIT_OK = 0
EXIT_REFUSED = 2


async def run_grant_super_admin(session: AsyncSession, email: str) -> int:
    """Grant ``super_admin`` to ``email``, print what changed and return the exit code."""
    try:
        result = await grant_super_admin(session, email)
    except InvalidAuEmailError as exc:
        sys.stderr.write(f"Refused: {exc}\n")
        return EXIT_REFUSED
    if result.outcome == GrantOutcome.CREATED:
        sys.stdout.write(f"Created {result.user.email} as super_admin (not signed in yet).\n")
    elif result.outcome == GrantOutcome.PROMOTED:
        sys.stdout.write(f"Updated {result.user.email}:\n")
        for field, new_value in result.after.items():
            old_value = result.before.get(field)
            if old_value != new_value:
                sys.stdout.write(f"  {field}: {old_value} -> {new_value}\n")
    else:
        sys.stdout.write(f"{result.user.email} is already super_admin; nothing changed.\n")
    sys.stdout.write("Audit row SUPER_ADMIN_GRANTED_CLI written.\n")
    return EXIT_OK


async def _grant_super_admin_command(email: str) -> int:
    engine = create_engine(get_config().DATABASE_URL.get_secret_value())
    try:
        async with create_session_factory(engine)() as session:
            return await run_grant_super_admin(session, email)
    finally:
        await engine.dispose()


def build_parser() -> argparse.ArgumentParser:
    """The argument parser for ``python -m app.cli``."""
    parser = argparse.ArgumentParser(prog="python -m app.cli", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    grant = commands.add_parser(
        "grant-super-admin",
        help="make an @ahduni.edu.in email a Super admin (creates the row if needed)",
    )
    grant.add_argument("email", help="the @ahduni.edu.in address")
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Run one command and return the process exit code."""
    args = build_parser().parse_args(argv)
    if args.command == "grant-super-admin":
        return asyncio.run(_grant_super_admin_command(args.email))
    raise AssertionError(f"unhandled command {args.command!r}")  # pragma: no cover


if __name__ == "__main__":
    raise SystemExit(main())
