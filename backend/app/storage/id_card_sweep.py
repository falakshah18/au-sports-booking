"""Blocking helpers for the ID card orphan sweep (#119); also reusable by a read-only check.

``list_storage(root)`` walks the storage root with ``os.scandir`` and never follows a symlink. A
*candidate* is a regular file whose relative path matches the stored format
(``ID_CARD_PATH_PATTERN``); anything else found is *unexpected* and is never deleted.
``delete_if_still_old(...)`` re-checks the file just before removing it and refuses a path with a
symlink anywhere on it (one planted after the listing could otherwise point at a referenced
photo). ``remove_empty_folders(...)`` removes empty two-character folders. Call these with
``anyio.to_thread.run_sync`` from async code. Logs carry relative paths only, never user data.
"""

import contextlib
import logging
import os
import re
import stat
from dataclasses import dataclass, field
from pathlib import Path

from app.storage.id_cards import is_valid_relative_path, resolve

logger = logging.getLogger(__name__)

_FOLDER_RE = re.compile(r"[0-9a-f]{2}")
# The temporary file ``write_id_card`` renames into place. A crash in between leaves it: a whole or
# partial ID photo that no row can name, so only the sweep can ever delete it.
_LEFTOVER_RE = re.compile(r"[0-9a-f]{2}/\.[0-9a-f]{32}\.tmp")


@dataclass
class StorageListing:
    """What is on disk: candidates as ``{relative path: mtime}``, unexpected relative paths and
    the two-character folders that were empty. ``leftovers`` are the unexpected paths that are
    temporary files of a photo write, as ``{relative path: mtime}``."""

    candidates: dict[str, float] = field(default_factory=dict)
    unexpected: list[str] = field(default_factory=list)
    leftovers: dict[str, float] = field(default_factory=dict)
    empty_folders: set[str] = field(default_factory=set)


def list_storage(root: Path) -> StorageListing:
    """List ``root``. Raises ``OSError`` if the root itself cannot be read; a sub-directory that
    cannot be read is reported as unexpected. A file or folder deleted while it is listed (a
    post-commit photo delete, an emptied folder removed) is skipped, not reported (#103)."""
    listing = StorageListing()
    with os.scandir(root) as top:
        for entry in top:
            if not _FOLDER_RE.fullmatch(entry.name) or not entry.is_dir(follow_symlinks=False):
                listing.unexpected.append(entry.name)
                continue
            try:
                with os.scandir(entry.path) as sub:
                    empty = True
                    for item in sub:
                        empty = False
                        rel = f"{entry.name}/{item.name}"
                        photo = is_valid_relative_path(rel)
                        leftover = _LEFTOVER_RE.fullmatch(rel) is not None
                        if (photo or leftover) and item.is_file(follow_symlinks=False):
                            try:
                                mtime = item.stat(follow_symlinks=False).st_mtime
                            except FileNotFoundError:
                                continue  # deleted or renamed into place meanwhile
                            if photo:
                                listing.candidates[rel] = mtime
                                continue
                            listing.leftovers[rel] = mtime
                        listing.unexpected.append(rel)
                if empty:
                    listing.empty_folders.add(entry.name)
            except FileNotFoundError:
                continue  # the folder was removed meanwhile (emptied and swept)
            except OSError:
                listing.unexpected.append(entry.name)
    return listing


def delete_if_still_old(rel_path: str, root: Path, cutoff: float) -> bool:
    """Delete ``rel_path`` (a stored photo or a leftover temporary file) if it is still a regular
    file (not a symlink) last modified before ``cutoff`` (epoch seconds). True if removed; False if
    gone or no longer old enough. Raises ``ValueError`` (bad path, outside the root, or a symlink
    on the way) or ``OSError`` (delete failed)."""
    if _LEFTOVER_RE.fullmatch(rel_path):
        path = (root.resolve() / rel_path).resolve()
    else:
        path = resolve(rel_path, root)
    if path != root.resolve() / rel_path:
        # The folder or the file became a symlink after the listing. resolve() only keeps it
        # inside the root, where it could name a referenced photo: never follow it.
        raise ValueError("ID card path contains a symlink.")
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(info.st_mode) or info.st_mtime >= cutoff:
        return False
    try:
        path.unlink()
    except FileNotFoundError:
        return False
    return True


def remove_empty_folders(root: Path, folders: set[str]) -> None:
    """Remove each named two-character folder if it is empty (best effort)."""
    for name in folders:
        if _FOLDER_RE.fullmatch(name):
            with contextlib.suppress(OSError):  # not empty, or gone: nothing to do
                (root / name).rmdir()
