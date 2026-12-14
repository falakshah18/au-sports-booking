"""Ops CLI for email problems (#81): ``docker compose exec worker python -m app.worker.outbox_cli``.

- ``list [--status FAILED] [--since YYYY-MM-DD] [--show-emails]``: newest first, at most
  ``--limit`` (default 50) rows.
- ``retry <id>``: put one ``FAILED`` email back to ``PENDING``.
- ``retry --all-failed --since YYYY-MM-DD``: the same for every ``FAILED`` email created on or
  after that IST date (``--since`` is required, so a typo cannot resend everything).
- ``stats``: the numbers of ``GET /admin/email-outbox/summary``.

Recipients are masked (``r***@ahduni.edu.in``) unless ``--show-emails`` is given. Payloads, bodies
and the raw error text are never printed. Retries write ``EMAIL_RETRIED`` audit rows with no
actor and ``details.source = "cli"``. It needs shell access to the server.
"""

import argparse
import asyncio
import sys
import uuid
from collections.abc import Sequence
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config
from app.core.errors import ApiError
from app.core.time import now_ist
from app.db.session import create_engine, create_session_factory
from app.models.enums import EmailStatus
from app.services import email_outbox_admin as service

EXIT_OK = 0
EXIT_FAILED = 1
DEFAULT_LIMIT = 50


def mask_email(address: str) -> str:
    """``riya.shah@ahduni.edu.in`` -> ``r***@ahduni.edu.in``."""
    local, at, domain = address.partition("@")
    return f"{local[:1]}***{at}{domain}"


def _out(text: str) -> None:
    sys.stdout.write(text + "\n")


async def run_list(
    session: AsyncSession,
    *,
    status: EmailStatus | None,
    since: date | None,
    show_emails: bool,
    limit: int = DEFAULT_LIMIT,
) -> int:
    """Print one line per email."""
    page = await service.list_emails(
        session, status=status, from_date=since, page=1, page_size=limit
    )
    for item in page.items:
        to_email = item.to_email if show_emails else mask_email(item.to_email)
        _out(
            f"{item.id}  {item.status.value:<7}  {item.template.value}  attempts={item.attempts}"
            f"  created={item.created_at:%Y-%m-%d %H:%M}  to={to_email}"
            f"  error={item.last_error_summary or '-'}"
        )
    _out(f"{len(page.items)} of {page.total} emails")
    return EXIT_OK


async def run_retry(session: AsyncSession, email_id: uuid.UUID) -> int:
    """Retry one email and say what happened."""
    try:
        item = await service.retry_email(session, actor=None, email_id=email_id, now=now_ist())
    except ApiError:
        sys.stderr.write(f"No email with id {email_id}.\n")
        return EXIT_FAILED
    _out(f"{item.id} is {item.status.value} (attempts={item.attempts})")
    return EXIT_OK


async def run_retry_all(session: AsyncSession, since: date) -> int:
    """Retry every ``FAILED`` email created on or after ``since``."""
    count = await service.retry_failed(session, since=since, now=now_ist())
    _out(f"Retried {count} failed emails.")
    return EXIT_OK


async def run_stats(session: AsyncSession) -> int:
    """Print the summary numbers."""
    summary = await service.get_summary(
        session, now=now_ist(), daily_limit=get_config().EMAIL_DAILY_LIMIT
    )
    _out(f"pending: {summary.pending}")
    _out(f"due_now: {summary.due_now}")
    _out(f"oldest_due_at: {summary.oldest_due_at.isoformat() if summary.oldest_due_at else '-'}")
    _out(f"sent_last_24h: {summary.sent_last_24h} of {summary.daily_limit}")
    _out(f"failed_last_7_days: {summary.failed_last_7_days}")
    for job in summary.jobs:
        finished = job.finished_at.isoformat() if job.finished_at else "-"
        _out(f"job {job.job_name}: {job.status} on {job.last_run_date}, finished {finished}")
    return EXIT_OK


def _date(text: str) -> date:
    try:
        return date.fromisoformat(text)
    except ValueError:
        raise argparse.ArgumentTypeError("use YYYY-MM-DD") from None


def build_parser() -> argparse.ArgumentParser:
    """The argument parser for ``python -m app.worker.outbox_cli``."""
    parser = argparse.ArgumentParser(prog="python -m app.worker.outbox_cli", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    listing = commands.add_parser("list", help="list emails, newest first")
    listing.add_argument("--status", type=EmailStatus, choices=list(EmailStatus))
    listing.add_argument("--since", type=_date, help="created on or after this IST date")
    listing.add_argument("--show-emails", action="store_true", help="do not mask recipients")
    listing.add_argument("--limit", type=int, default=DEFAULT_LIMIT)
    retry = commands.add_parser("retry", help="retry FAILED emails")
    retry.add_argument("id", nargs="?", type=uuid.UUID, help="one email's id")
    retry.add_argument("--all-failed", action="store_true")
    retry.add_argument("--since", type=_date, help="with --all-failed: created on or after")
    commands.add_parser("stats", help="queue numbers and the last run of each daily job")
    return parser


async def _run(args: argparse.Namespace) -> int:
    engine = create_engine(get_config().DATABASE_URL.get_secret_value())
    try:
        async with create_session_factory(engine)() as session:
            if args.command == "list":
                return await run_list(
                    session,
                    status=args.status,
                    since=args.since,
                    show_emails=args.show_emails,
                    limit=args.limit,
                )
            if args.command == "stats":
                return await run_stats(session)
            if args.all_failed:
                return await run_retry_all(session, args.since)
            return await run_retry(session, args.id)
    finally:
        await engine.dispose()


def main(argv: Sequence[str] | None = None) -> int:
    """Run one command and return the process exit code."""
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.command == "retry":
        if args.all_failed and (args.id is not None or args.since is None):
            parser.error("--all-failed takes --since and no id")
        if not args.all_failed and (args.id is None or args.since is not None):
            parser.error("give one id, or --all-failed --since YYYY-MM-DD")
    if args.command == "list" and not 1 <= args.limit <= 1000:
        parser.error("--limit must be 1-1000")
    return asyncio.run(_run(args))


if __name__ == "__main__":
    raise SystemExit(main())
