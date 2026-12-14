"""Read-only check of the ID card volume against the database (#103).

``docker compose exec api python -m scripts.idcard_orphans``

Lists three things, each with a count:

* *orphans*: photo files in ``ID_CARD_STORAGE_DIR`` (``<2 hex>/<32 hex>.webp``) that no users row
  points to and that are older than 1 hour (younger ones may belong to an upload that has not
  committed yet);
* *missing*: stored paths with no regular file inside the storage directory (gone, or replaced by
  a symlink, which ``app.storage.id_cards.resolve()`` would refuse to open anyway);
* *unexpected entries*: anything else the app never writes there, such as a symlink, a folder that
  is not a two-hex shard, a folder inside a shard, or a file with another name (for example a
  ``.tmp`` left by a crash during ``write_id_card``) older than 1 hour. A top-level
  ``lost+found`` (the root of an ext4 volume) is ignored.

The listing is the orphan sweep's own ``app.storage.id_card_sweep.list_storage`` (#119), so the
check and the sweep agree on what is a candidate and what is unexpected.

It never deletes, writes or changes anything, never follows a symlink, and reads the database in a
read-only transaction. Orphans are removed by the worker's daily ID card orphan sweep, so the
expected result is 0, 0 and 0. Exit code 0 = clean, 1 = something found, 2 = the storage directory
is absent or not a directory, or an argument was given.

Races: the stored paths are read twice, once before and once after the files are listed, each in
its own short transaction (the app role ends a transaction left idle for 30 s, and a big volume can
take longer to list). A path counts as *missing* only if both reads hold it, so a photo replaced or
deleted while the files were listed is not reported; a file referenced by either read is never an
orphan, and a file or folder deleted mid-listing is skipped. A stored path is never reused, so a
path held by both reads was held the whole time.

Output shows file names (random tokens) and counts only, never a user id, name or email. Names of
unexpected entries are shown as they are on disk, escaped when they hold anything but printable
ASCII; each list shows at most ``LIST_LIMIT`` names, the counts are always complete.
"""

import asyncio
import os
import stat
import sys
import time
from collections.abc import Awaitable, Callable, Sequence
from pathlib import Path
from typing import Final, NamedTuple

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_config
from app.db.session import create_engine, create_session_factory
from app.models.user import User
from app.storage.id_card_sweep import list_storage

# Files newer than this may belong to an upload that has not committed yet.
GRACE_SECONDS: Final = 3600
# Names printed per list; the counts are always complete.
LIST_LIMIT: Final = 100

# Top-level entries a volume may hold that are not ours to report.
_IGNORED_TOP_LEVEL: Final = frozenset({"lost+found"})


class Report(NamedTuple):
    orphans: list[str]
    missing: list[str]
    stray: list[str]


class Scan(NamedTuple):
    files: set[str]  # stored-format regular files (relative paths)
    old_files: set[str]  # those older than GRACE_SECONDS
    stray: list[str]


class StorageDirError(RuntimeError):
    """``ID_CARD_STORAGE_DIR`` is absent or not a directory (e.g. the volume is not mounted)."""


async def referenced_paths(session: AsyncSession) -> set[str]:
    """Every photo path stored in ``users`` (any role)."""
    rows = await session.execute(
        select(User.id_card_front_path, User.id_card_back_path).where(
            User.id_card_front_path.is_not(None) | User.id_card_back_path.is_not(None)
        )
    )
    return {path for row in rows for path in row if path is not None}


def _young_file(path: Path, now: float) -> bool:
    """True if ``path`` is a regular file younger than the grace period, or is gone already."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return True  # deleted meanwhile: nothing to report
    return stat.S_ISREG(info.st_mode) and now - info.st_mtime <= GRACE_SECONDS


def _scan(root: Path, now: float) -> Scan:
    """List the storage directory with the orphan sweep's ``list_storage`` (#119); blocking."""
    if not root.exists():
        raise StorageDirError(f"ID_CARD_STORAGE_DIR ({root.as_posix()}) does not exist.")
    if not root.is_dir():
        raise StorageDirError(f"ID_CARD_STORAGE_DIR ({root.as_posix()}) is not a directory.")
    listing = list_storage(root)
    old_files = {p for p, mtime in listing.candidates.items() if now - mtime > GRACE_SECONDS}
    stray = [
        p
        for p in listing.unexpected
        if p not in _IGNORED_TOP_LEVEL and not _young_file(root / p, now)
    ]
    return Scan(set(listing.candidates), old_files, stray)


def _still_there(root: Path, paths: list[str]) -> list[str]:
    return [p for p in paths if os.path.lexists(root / p)]


async def find_problems(
    read_referenced: Callable[[], Awaitable[set[str]]],
    root: Path,
    *,
    now: float | None = None,
) -> Report:
    """Compare the files under ``root`` with the stored paths (read-only; see the module doc).

    ``read_referenced`` returns the stored paths; it is called before and after the listing.
    Raises ``StorageDirError`` if ``root`` is absent or not a directory.
    """
    now = time.time() if now is None else now
    before = await read_referenced()
    scan = await asyncio.to_thread(_scan, root, now)
    after = await read_referenced()
    candidates = sorted(scan.old_files - before - after)
    # A replaced photo's old file is unreferenced until its post-commit delete: skip it if gone.
    orphans = await asyncio.to_thread(_still_there, root, candidates)
    missing = sorted((before & after) - scan.files)
    return Report(orphans, missing, sorted(scan.stray))


def _printable(name: str) -> str:
    """A file name as it can be shown safely: escaped unless it is printable ASCII."""
    return name if name.isascii() and name.isprintable() else ascii(name)


def format_report(report: Report, *, limit: int = LIST_LIMIT) -> str:
    """The text the command prints: each list with its full count and at most ``limit`` names."""
    lines: list[str] = []
    sections = (
        ("Orphan files (older than 1 hour)", report.orphans),
        ("Missing files", report.missing),
        ("Unexpected entries (not written by the app, never followed)", report.stray),
    )
    for title, items in sections:
        lines.append(f"{title}: {len(items)}")
        lines.extend(f"  {_printable(item)}" for item in items[:limit])
        if len(items) > limit:
            lines.append(f"  ... and {len(items) - limit} more")
    return "\n".join(lines) + "\n"


async def _run() -> int:
    config = get_config()
    engine = create_engine(config.DATABASE_URL.get_secret_value())
    sessions = create_session_factory(engine)

    async def read_referenced() -> set[str]:
        # Its own short transaction each time: nothing stays open while the files are listed.
        async with sessions() as session:
            await session.execute(text("SET TRANSACTION READ ONLY"))
            return await referenced_paths(session)

    try:
        report = await find_problems(read_referenced, config.ID_CARD_STORAGE_DIR)
    except StorageDirError as exc:
        sys.stderr.write(f"{exc}\n")
        return 2
    finally:
        await engine.dispose()
    sys.stdout.write(format_report(report))
    return 1 if report.orphans or report.missing or report.stray else 0


def main(argv: Sequence[str] | None = None) -> int:
    if argv:
        sys.stderr.write("This check takes no arguments.\n")
        return 2
    return asyncio.run(_run())


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
