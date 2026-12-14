"""Path rules for ID card photos on the private ``ID_CARD_STORAGE_DIR`` volume (ADR-006).

PostgreSQL stores only a path relative to that root, ``<2 hex>/<32 hex>.webp``: the 32 hex digits
are a fresh 128-bit random token and the folder is its first two digits, so a path is never
derived from a user id or name. ``ck_users_id_card_path_format`` enforces ``ID_CARD_PATH_PATTERN``
in the database, and ``resolve()`` checks it again and refuses any path that leaves the root before
a file is touched.

Files are written with mode ``0600`` and directories with ``0700``, owned by the app user. Nginx
never serves this directory: only ``GET /api/v1/admin/users/{id}/id-card/{side}`` streams a photo,
and only to ID approvers.

Public API (all take the stored relative path and the storage root; never a path built by the
caller):

* ``write_id_card(data, root)``: atomically store bytes under a new random name, return the path
  (#35 upload);
* ``open_id_card(rel_path, root)`` / ``read_id_card(rel_path, root)``: open or read a stored photo
  (#36 staff photo serving); ``FileNotFoundError`` if the file is gone, ``ValueError`` for a path
  that is not in the stored format or leaves the root;
* ``delete_id_card(rel_path, root)``: best-effort delete (#35 replacement, #44 deletion);
* ``remove_empty_folder(rel_path, root)``: best-effort removal of the photo's folder once empty;
* ``ensure_storage_dir(root)``: the startup check;
* ``write_new_file(rel_path, root, data)``: write a file for a path the caller already chose
  (the dev seed's placeholder photos, #20).

These functions are blocking: call them with ``anyio.to_thread.run_sync`` from async code.

Never log a storage path together with a user id or name.
"""

import contextlib
import logging
import os
import re
import secrets
from pathlib import Path
from typing import BinaryIO, Final

logger = logging.getLogger(__name__)

DIR_MODE: Final = 0o700
FILE_MODE: Final = 0o600
_FOLDER_ATTEMPTS: Final = 3

# Same text as the regex in ck_users_id_card_path_format (users model and migration 0004).
ID_CARD_PATH_PATTERN: Final = r"^[0-9a-f]{2}/[0-9a-f]{32}\.webp$"

_PATH_RE: Final = re.compile(ID_CARD_PATH_PATTERN)


def new_relative_path() -> str:
    """Return a new random path for one photo, e.g. ``3f/3f9c...e1.webp``."""
    token = secrets.token_hex(16)
    return f"{token[:2]}/{token}.webp"


def is_valid_relative_path(rel_path: str) -> bool:
    """True if ``rel_path`` has the stored format: relative, random name, WebP only."""
    # fullmatch: "$" alone would also accept a trailing newline, which PostgreSQL's "~" rejects.
    return _PATH_RE.fullmatch(rel_path) is not None


def resolve(rel_path: str, root: Path) -> Path:
    """Return the absolute file path for ``rel_path`` under ``root``.

    Raises ``ValueError`` if the path does not have the stored format or resolves outside
    ``root`` (for example through a symlink). The message never contains the path.
    """
    if not is_valid_relative_path(rel_path):
        raise ValueError("Not a valid ID card path.")
    base = root.resolve()
    path = (base / rel_path).resolve()
    if not path.is_relative_to(base):
        raise ValueError("ID card path resolves outside the storage directory.")
    return path


def write_new_file(rel_path: str, root: Path, data: bytes) -> Path:
    """Write ``data`` to a new file for ``rel_path`` under ``root`` and return its absolute path.

    Creates ``root`` and the two-hex folder when missing (mode ``0700``) and the file with mode
    ``0600``. The file must not exist yet: a stored path is never overwritten, and ``O_EXCL`` also
    refuses a symlink in its place. Raises ``ValueError`` like ``resolve()`` and
    ``FileExistsError`` when the file exists. A partly written file is removed.
    """
    path = resolve(rel_path, root)  # checks the path before anything touches the disk
    root.mkdir(mode=DIR_MODE, parents=True, exist_ok=True)
    # O_BINARY only exists (and matters) on Windows.
    fd = _create_exclusive(path, extra_flags=getattr(os, "O_BINARY", 0))
    try:
        with os.fdopen(fd, "wb") as file:
            file.write(data)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return path


def ensure_storage_dir(root: Path) -> None:
    """Startup check: ``root`` exists (created ``0700`` if missing) and this process can write it.

    Raises ``RuntimeError`` (without leaking more than the directory path, which is not secret)
    otherwise, so the API refuses to start rather than fail on the first upload.
    """
    try:
        root.mkdir(mode=DIR_MODE, parents=True, exist_ok=True)
        probe = root / f".write-check-{secrets.token_hex(8)}"
        fd = os.open(probe, os.O_WRONLY | os.O_CREAT | os.O_EXCL, FILE_MODE)
        os.close(fd)
        probe.unlink()
    except OSError as exc:
        raise RuntimeError(
            f"ID_CARD_STORAGE_DIR ({root.as_posix()}) does not exist or is not writable: "
            f"{type(exc).__name__}."
        ) from exc


def _fsync_dir(directory: Path) -> None:
    """Flush a directory entry to disk; a no-op where the OS cannot open directories."""
    try:
        fd = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(fd)
    except OSError:
        pass
    finally:
        os.close(fd)


def _create_exclusive(path: Path, *, extra_flags: int = 0) -> int:
    """Create ``path`` (``O_EXCL``, mode ``0600``) and return its descriptor, creating its folder
    first. The nightly orphan sweep (#119) and a photo deletion (#44) remove empty folders, so one
    may remove this one between the ``mkdir`` and the ``open``: then the folder is created again
    (a few times at most)."""
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | extra_flags
    for _ in range(_FOLDER_ATTEMPTS - 1):
        path.parent.mkdir(mode=DIR_MODE, parents=True, exist_ok=True)
        with contextlib.suppress(FileNotFoundError):
            return os.open(path, flags, FILE_MODE)
    path.parent.mkdir(mode=DIR_MODE, parents=True, exist_ok=True)
    return os.open(path, flags, FILE_MODE)


def write_id_card(data: bytes, root: Path) -> str:
    """Store ``data`` under a new random name below ``root`` and return its relative path.

    The name is never chosen by the caller. The write is atomic: a temporary file in the same
    directory (mode ``0600``) is written, ``fsync``-ed and moved into place with ``os.replace``,
    so a reader never sees a partial photo and a crash leaves at most a ``.tmp`` file (the orphan
    sweep counts it as unexpected and leaves it for an operator). The folder is created ``0700``
    if needed, and again if the sweep removes it (while still empty) before the file is created.
    """
    rel_path = new_relative_path()
    target = resolve(rel_path, root)
    folder = target.parent
    temp = folder / f".{target.stem}.tmp"
    fd = _create_exclusive(temp)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp, target)
    except BaseException:
        with contextlib.suppress(OSError):
            temp.unlink()
        raise
    _fsync_dir(folder)
    return rel_path


def open_id_card(rel_path: str, root: Path) -> BinaryIO:
    """Open the stored photo ``rel_path`` for reading (binary); the caller closes it.

    Raises ``ValueError`` for a path that is not in the stored format or resolves outside
    ``root`` (traversal, absolute paths, symlinks out), and ``FileNotFoundError`` if the file is
    missing.
    """
    return resolve(rel_path, root).open("rb")


def read_id_card(rel_path: str, root: Path) -> bytes:
    """The bytes of the stored photo ``rel_path``; raises as ``open_id_card``."""
    with open_id_card(rel_path, root) as handle:
        return handle.read()


def delete_id_card(rel_path: str, root: Path) -> bool:
    """Best-effort delete of the stored photo; True if a file was removed, never raises.

    A missing file counts as already deleted (False). Any failure, including a bad path, is
    logged at WARNING with the relative path only (no user id, no OS message) and left to the
    worker's daily orphan sweep.
    """
    try:
        resolve(rel_path, root).unlink()
    except FileNotFoundError:
        return False
    except (OSError, ValueError) as exc:
        logger.warning(
            "Could not delete an ID card file",
            extra={"id_card_path": rel_path, "error_type": type(exc).__name__},
        )
        return False
    return True


def remove_empty_folder(rel_path: str, root: Path) -> None:
    """Remove the folder of ``rel_path`` if it is empty; never raises (a full folder is left)."""
    with contextlib.suppress(OSError, ValueError):
        resolve(rel_path, root).parent.rmdir()
