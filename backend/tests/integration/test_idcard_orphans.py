"""``scripts/idcard_orphans.py`` finds a planted orphan and a missing file and changes nothing (#103).

Attacks kept as regression tests: a photo replaced or deleted while the check runs (no false
"missing", no crash), symlinks in or out of ``ID_CARD_STORAGE_DIR`` (never followed, reported),
leftover temporary files, a storage directory that is absent or not a directory, a large volume,
and a database connection that the app role ends after 30 s idle in a transaction.
"""

import os
import time
from collections.abc import Awaitable, Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

import app.storage.id_card_sweep as id_card_sweep
import scripts.idcard_orphans as orphans_script
from app.core.time import now_utc
from app.models.enums import Role
from app.storage.id_cards import new_relative_path, write_id_card
from scripts.idcard_orphans import (
    GRACE_SECONDS,
    Report,
    StorageDirError,
    find_problems,
    referenced_paths,
)
from tests.conftest import CommittedDb
from tests.factories import make_staff, make_student

pytestmark = pytest.mark.db

OLD = GRACE_SECONDS + 60


def _snapshot(root: Path) -> dict[str, tuple[int, float]]:
    """Every entry under ``root`` (symlinks not followed) with its mode and modified time."""
    found: dict[str, tuple[int, float]] = {}
    for dirpath, dirnames, filenames in os.walk(root):
        for name in dirnames + filenames:
            path = Path(dirpath) / name
            st = path.lstat()
            found[path.as_posix()] = (st.st_mode, st.st_mtime)
    return found


def _age(path: Path, seconds: float = OLD) -> None:
    """Make ``path`` look ``seconds`` old (the symlink itself, never its target)."""
    old = time.time() - seconds
    os.utime(path, (old, old), follow_symlinks=False)


def _reader(session: AsyncSession) -> Callable[[], Awaitable[set[str]]]:
    return lambda: referenced_paths(session)


async def test_reports_orphan_and_missing_and_is_read_only(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    kept = write_id_card(b"kept", tmp_path)
    back = write_id_card(b"back", tmp_path)
    await make_student(db_session, id_card_front_path=kept, id_card_back_path=back)
    orphan = write_id_card(b"orphan", tmp_path)
    young = write_id_card(b"just uploaded", tmp_path)
    _age(tmp_path / orphan)
    gone = new_relative_path()
    await make_student(
        db_session, id_card_front_path=gone, id_card_back_path=write_id_card(b"x", tmp_path)
    )
    before = _snapshot(tmp_path)

    report = await find_problems(_reader(db_session), tmp_path)

    assert report.orphans == [orphan]
    assert young not in report.orphans
    assert report.missing == [gone]
    assert report.stray == []
    assert _snapshot(tmp_path) == before


async def test_clean_volume_reports_nothing(db_session: AsyncSession, tmp_path: Path) -> None:
    front, back = write_id_card(b"f", tmp_path), write_id_card(b"b", tmp_path)
    await make_student(db_session, id_card_front_path=front, id_card_back_path=back)
    report = await find_problems(_reader(db_session), tmp_path)
    assert report == Report([], [], [])


async def test_a_staff_members_photos_still_count_as_referenced(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Every users row is read, not only students (e.g. a student who was made staff)."""
    front, back = write_id_card(b"f", tmp_path), write_id_card(b"b", tmp_path)
    for path in (front, back):
        _age(tmp_path / path)
    await make_staff(
        db_session,
        role=Role.RECEPTION_ADMIN,
        id_card_front_path=front,
        id_card_back_path=back,
        id_card_consent_at=now_utc(),
    )
    report = await find_problems(_reader(db_session), tmp_path)
    assert report == Report([], [], [])


# --- Races with uploads and deletions -----------------------------------------------------------


async def test_photos_replaced_during_the_scan_are_not_reported_missing(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """Re-upload commits new paths and deletes the old files between the check's reads."""
    old_front, old_back = write_id_card(b"of", tmp_path), write_id_card(b"ob", tmp_path)
    for path in (old_front, old_back):
        _age(tmp_path / path)
    student = await make_student(
        db_session, id_card_front_path=old_front, id_card_back_path=old_back
    )
    reads = 0

    async def read() -> set[str]:
        nonlocal reads
        reads += 1
        refs = await referenced_paths(db_session)
        if reads == 1:  # right after the first read, before the files are listed
            student.id_card_front_path = write_id_card(b"nf", tmp_path)
            student.id_card_back_path = write_id_card(b"nb", tmp_path)
            await db_session.flush()
            (tmp_path / old_front).unlink()
            (tmp_path / old_back).unlink()
        return refs

    report = await find_problems(read, tmp_path)

    assert report == Report([], [], [])
    assert reads == 2


async def test_photos_deleted_by_staff_during_the_scan_are_not_reported(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A Super admin deletion (#44) clears the paths, then deletes the files after commit."""
    front, back = write_id_card(b"f", tmp_path), write_id_card(b"b", tmp_path)
    for path in (front, back):
        _age(tmp_path / path)
    student = await make_student(db_session, id_card_front_path=front, id_card_back_path=back)
    reads = 0

    async def read() -> set[str]:
        nonlocal reads
        reads += 1
        refs = await referenced_paths(db_session)
        if reads == 1:
            student.id_card_front_path = student.id_card_back_path = None
            await db_session.flush()
        return refs

    original_scan = orphans_script._scan

    def scan_then_delete(root: Path, now: float) -> Any:
        result = original_scan(root, now)
        (root / front).unlink()  # the post-commit delete lands after the listing
        (root / back).unlink()
        return result

    monkeypatch.setattr(orphans_script, "_scan", scan_then_delete)
    report = await find_problems(read, tmp_path)

    assert report == Report([], [], [])


async def test_a_file_vanishing_mid_scan_is_skipped_not_a_crash(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    keep = write_id_card(b"keep", tmp_path)
    vanishing = write_id_card(b"vanishing", tmp_path)
    _age(tmp_path / vanishing)
    real_scandir = os.scandir

    @contextmanager
    def scandir_deleting(path: Any) -> Iterator[Any]:
        with real_scandir(path) as entries:

            def walk() -> Iterator[os.DirEntry[str]]:
                for entry in entries:
                    if entry.name == Path(vanishing).name:
                        os.unlink(entry.path)  # deleted between the listing and the stat
                    yield entry

            yield walk()

    await make_student(
        db_session, id_card_front_path=keep, id_card_back_path=write_id_card(b"b", tmp_path)
    )
    monkeypatch.setattr(id_card_sweep.os, "scandir", scandir_deleting)

    report = await find_problems(_reader(db_session), tmp_path)

    assert report == Report([], [], [])


async def test_a_shard_folder_removed_mid_scan_is_skipped(
    db_session: AsyncSession, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#44 removes a shard folder once it is empty; the check may list it just before."""
    lonely = write_id_card(b"only file in its folder", tmp_path)
    shard = tmp_path / lonely.split("/")[0]
    real_scandir = os.scandir

    def scandir_after_removal(path: Any = ".") -> Any:
        if Path(path) == shard:
            (tmp_path / lonely).unlink(missing_ok=True)
            shard.rmdir()
        return real_scandir(path)

    monkeypatch.setattr(id_card_sweep.os, "scandir", scandir_after_removal)

    report = await find_problems(_reader(db_session), tmp_path)

    assert report == Report([], [], [])


# --- Symlinks, foreign files, the storage directory itself ----------------------------------------


async def test_never_follows_a_symlinked_folder_out_of_the_storage_dir(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    root, outside = tmp_path / "id-cards", tmp_path / "elsewhere"
    root.mkdir()
    planted = write_id_card(b"outside", outside)  # e.g. "ab/ab12....webp" outside the root
    _age(outside / planted)
    shard = planted.split("/")[0]
    (root / shard).symlink_to(outside / shard, target_is_directory=True)
    before = _snapshot(tmp_path)

    report = await find_problems(_reader(db_session), root)

    assert report.orphans == []  # the file outside the root is not ours to report or sweep
    assert report.stray == [shard]
    assert _snapshot(tmp_path) == before


async def test_a_stored_path_that_is_a_symlink_out_counts_as_missing(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """The app refuses to open it (``resolve()``), so staff would get 404: report it."""
    root = tmp_path / "id-cards"
    front, back = write_id_card(b"f", root), write_id_card(b"b", root)
    secret = tmp_path / "secret.webp"
    secret.write_bytes(b"not a photo")
    (root / front).unlink()
    (root / front).symlink_to(secret)
    await make_student(db_session, id_card_front_path=front, id_card_back_path=back)

    report = await find_problems(_reader(db_session), root)

    assert report.missing == [front]
    assert report.stray == [front]
    assert secret.read_bytes() == b"not a photo"


async def test_old_leftovers_and_foreign_entries_are_listed_young_ones_wait(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    kept = write_id_card(b"k", tmp_path)
    shard = kept.split("/")[0]
    token = Path(kept).stem
    old_temp = tmp_path / shard / f".{'0' * 32}.tmp"  # a crash during write_id_card
    old_temp.write_bytes(b"partial")
    _age(old_temp)
    (tmp_path / shard / f".{token[::-1]}.tmp").write_bytes(b"being written")  # young: wait
    (tmp_path / "notes.txt").write_text("copied in by hand")
    _age(tmp_path / "notes.txt")
    (tmp_path / "zz").mkdir()  # not a two-hex shard folder
    (tmp_path / shard / "nested").mkdir()  # the app never makes a folder inside a shard
    (tmp_path / "lost+found").mkdir()  # an ext4 volume root: ignored
    await make_student(
        db_session, id_card_front_path=kept, id_card_back_path=write_id_card(b"b", tmp_path)
    )

    report = await find_problems(_reader(db_session), tmp_path)

    assert report.orphans == []
    assert report.missing == []
    assert report.stray == sorted(
        [f"{shard}/.{'0' * 32}.tmp", f"{shard}/nested", "notes.txt", "zz"]
    )


async def test_a_missing_storage_dir_is_an_error_not_every_photo_missing(
    db_session: AsyncSession, tmp_path: Path
) -> None:
    """E.g. run in a container without the volume: say so instead of listing every photo."""
    await make_student(db_session)
    with pytest.raises(StorageDirError, match="does not exist"):
        await find_problems(_reader(db_session), tmp_path / "not-mounted")
    (tmp_path / "a-file").write_text("x")
    with pytest.raises(StorageDirError, match="not a directory"):
        await find_problems(_reader(db_session), tmp_path / "a-file")


async def test_a_large_volume_is_counted_in_full(db_session: AsyncSession, tmp_path: Path) -> None:
    paths = [write_id_card(b"x", tmp_path) for _ in range(1500)]
    for path in paths:
        _age(tmp_path / path)
    await make_student(db_session, id_card_front_path=paths[0], id_card_back_path=paths[1])

    report = await find_problems(_reader(db_session), tmp_path)

    assert report.orphans == sorted(paths[2:])
    assert report.missing == report.stray == []


# --- The command itself -------------------------------------------------------------------------


@pytest.mark.slow
async def test_the_command_holds_no_transaction_open_while_it_scans(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    """The app role ends a transaction idle for 30 s; a long scan must not trip it."""
    front, back = write_id_card(b"f", tmp_path), write_id_card(b"b", tmp_path)
    async with committed_db.session() as session:
        await make_student(session, id_card_front_path=front, id_card_back_path=back)
        await session.commit()
    url = migrated_engine.url.render_as_string(hide_password=False)

    class _Config:
        DATABASE_URL = SecretStr(url)
        ID_CARD_STORAGE_DIR = tmp_path

    def short_idle_engine(_url: str, **_: Any) -> AsyncEngine:
        settings = {"idle_in_transaction_session_timeout": "500"}
        return create_async_engine(
            url, poolclass=NullPool, connect_args={"server_settings": settings}
        )

    original_scan = orphans_script._scan

    def slow_scan(root: Path, now: float) -> Any:
        time.sleep(1.5)
        return original_scan(root, now)

    monkeypatch.setattr(orphans_script, "get_config", lambda: _Config)
    monkeypatch.setattr(orphans_script, "create_engine", short_idle_engine)
    monkeypatch.setattr(orphans_script, "_scan", slow_scan)

    code = await orphans_script._run()

    assert code == 0, capsys.readouterr()
    out = capsys.readouterr().out
    assert "Orphan files (older than 1 hour): 0" in out
    assert "Missing files: 0" in out


@pytest.mark.slow
async def test_the_command_reports_a_missing_storage_dir_with_exit_code_2(
    committed_db: CommittedDb,
    migrated_engine: AsyncEngine,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    class _Config:
        DATABASE_URL = SecretStr(migrated_engine.url.render_as_string(hide_password=False))
        ID_CARD_STORAGE_DIR = tmp_path / "not-mounted"

    monkeypatch.setattr(orphans_script, "get_config", lambda: _Config)

    code = await orphans_script._run()

    assert code == 2
    captured = capsys.readouterr()
    assert "does not exist" in captured.err
    assert captured.out == ""
    assert not (tmp_path / "not-mounted").exists()  # the check never creates it

