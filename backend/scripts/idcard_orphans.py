"""Read-only check of the ID card volume against the database (#103).

``docker compose exec api python -m scripts.idcard_orphans``

Lists *orphans* (files in ``ID_CARD_STORAGE_DIR`` that no user row points to) and *missing* files
(a stored path with no file). It never deletes, writes or changes anything: orphans older than
1 hour are removed by the worker's daily ID card orphan sweep, so the expected result is 0 and 0.
Exit code 0 = clean, 1 = something found. Output shows file names (random tokens) and counts only,
never a user id, name or email.
"""

import asyncio
import sys
import time
from collections.abc import Sequence
from pathlib import Path
from typing import NamedTuple

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config
from app.db.session import create_engine, create_session_factory
from app.models.user import User
from app.storage.id_cards import is_valid_relative_path

# Files newer than this may belong to an upload that has not committed yet.
GRACE_SECONDS = 3600


class Report(NamedTuple):
    orphans: list[str]
    missing: list[str]


def _stored_files(root: Path) -> dict[str, float]:
    """Relative path -> modified time for every stored-format file under ``root``."""
    found: dict[str, float] = {}
    for path in root.glob("*/*"):
        rel = path.relative_to(root).as_posix()
        if path.is_file() and is_valid_relative_path(rel):
            found[rel] = path.stat().st_mtime
    return found


async def find_problems(session: AsyncSession, root: Path, *, now: float | None = None) -> Report:
    """Compare the files under ``root`` with the paths stored in ``users`` (read-only)."""
    now = time.time() if now is None else now
    rows = await session.execute(
        select(User.id_card_front_path, User.id_card_back_path).where(
            User.id_card_front_path.is_not(None)
        )
    )
    referenced = {path for row in rows for path in row if path is not None}
    files = await asyncio.to_thread(_stored_files, root)
    orphans = sorted(
        p for p, mtime in files.items() if p not in referenced and now - mtime > GRACE_SECONDS
    )
    missing = sorted(referenced - files.keys())
    return Report(orphans, missing)


async def _run() -> int:
    config = get_config()
    engine = create_engine(config.DATABASE_URL.get_secret_value())
    try:
        async with create_session_factory(engine)() as session:
            report = await find_problems(session, config.ID_CARD_STORAGE_DIR)
    finally:
        await engine.dispose()
    out = sys.stdout
    out.write(f"Orphan files (older than 1 hour): {len(report.orphans)}\n")
    out.writelines(f"  {p}\n" for p in report.orphans)
    out.write(f"Missing files: {len(report.missing)}\n")
    out.writelines(f"  {p}\n" for p in report.missing)
    return 1 if report.orphans or report.missing else 0


def main(argv: Sequence[str] | None = None) -> int:
    if argv:
        sys.stderr.write("This check takes no arguments.\n")
        return 2
    return asyncio.run(_run())


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
