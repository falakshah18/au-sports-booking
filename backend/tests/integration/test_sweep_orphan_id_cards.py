"""The ID card orphan sweep job against real PostgreSQL, a temporary storage dir and a fake clock
(#119)."""

import logging
import os
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.time import now_utc, today_ist
from app.models import JobRun
from app.models.enums import JobRunStatus, VerificationStatus
from app.models.program import Program
from app.services import onboarding as onboarding_service
from app.services.terms import TERMS_VERSION
from app.storage import id_card_sweep as storage_module
from app.storage.id_cards import new_relative_path, write_id_card
from app.worker import sweep_orphan_id_cards as sweep_module
from app.worker.jobs import build_jobs
from app.worker.scheduler import Scheduler
from app.worker.sweep_orphan_id_cards import sweep_orphan_id_cards
from tests import imaging
from tests.conftest import ClientAs, CommittedDb, FreezeTime, make_test_config, run_concurrently
from tests.factories import accept_current_terms, make_student

pytestmark = pytest.mark.db

TODAY = date(2026, 12, 14)
STATS_KEYS = {"scanned", "referenced", "deleted", "unexpected_files", "delete_errors"}


@pytest.fixture(autouse=True)
def storage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, frozen_time: FreezeTime) -> Path:
    root = tmp_path / "cards"
    root.mkdir()
    frozen_time("2026-12-14T00:05:00+05:30")
    monkeypatch.setattr(
        sweep_module, "get_config", lambda: make_test_config(ID_CARD_STORAGE_DIR=root)
    )
    return root


@pytest.fixture
def test_config(storage: Path) -> AppConfig:
    """The app under test (``client_as``) stores photos where the sweep looks."""
    return make_test_config(ID_CARD_STORAGE_DIR=storage)


def put(root: Path, age: timedelta, rel: str | None = None) -> str:
    """A file of the given age (by mtime)."""
    rel = rel or new_relative_path()
    path = root / rel
    path.parent.mkdir(exist_ok=True)
    path.write_bytes(b"x")
    stamp = (now_utc() - age).timestamp()
    os.utime(path, (stamp, stamp))
    return rel


def exists(root: Path, rel: str) -> bool:
    return (root / rel).exists()


def sweep_scheduler(db: CommittedDb) -> Scheduler:
    """A scheduler with the registered sweep job only (the other jobs have their own tests)."""
    [job] = [j for j in build_jobs() if j.name == "sweep_orphan_id_cards"]
    return Scheduler(db.engine, [job], heartbeat_path=None)


async def test_deletes_only_old_unreferenced_files(db_session: AsyncSession, storage: Path) -> None:
    student = await make_student(db_session, with_id_card=False)
    front = put(storage, timedelta(days=3))
    back = put(storage, timedelta(days=3))
    student.id_card_front_path, student.id_card_back_path = front, back
    student.id_card_consent_at = now_utc()
    await db_session.flush()
    orphan = put(storage, timedelta(hours=2))
    recent = put(storage, timedelta(minutes=10))
    odd = put(storage, timedelta(days=9), rel="ab/notes.txt")
    (storage / "lost+found").mkdir()

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert stats == {
        "scanned": 4,
        "referenced": 2,
        "deleted": 1,
        "unexpected_files": 2,
        "delete_errors": 0,
    }
    assert not exists(storage, orphan)
    assert all(exists(storage, p) for p in (front, back, recent, odd))
    assert exists(storage, "lost+found")


async def test_second_run_changes_nothing_and_a_kept_file_goes_later(
    db_session: AsyncSession, storage: Path, frozen_time: FreezeTime
) -> None:
    orphan = put(storage, timedelta(hours=2))
    young = put(storage, timedelta(minutes=10))
    first = await sweep_orphan_id_cards(db_session, TODAY)
    second = await sweep_orphan_id_cards(db_session, TODAY)
    assert (first["deleted"], second["deleted"]) == (1, 0)
    assert not exists(storage, orphan) and exists(storage, young)

    frozen_time("2026-12-15T00:05:00+05:30")  # a day later the young file is old
    third = await sweep_orphan_id_cards(db_session, TODAY + timedelta(days=1))
    assert third["deleted"] == 1
    assert not exists(storage, young)


async def test_files_replaced_or_removed_by_an_admin_are_deleted_next_run(
    db_session: AsyncSession, storage: Path
) -> None:
    old_front, old_back = put(storage, timedelta(hours=3)), put(storage, timedelta(hours=3))
    new_front, new_back = put(storage, timedelta(hours=2)), put(storage, timedelta(hours=2))
    student = await make_student(db_session, with_id_card=False)
    student.id_card_front_path, student.id_card_back_path = new_front, new_back
    student.id_card_consent_at = now_utc()
    # Another student whose photos an admin deleted (columns cleared, files left behind).
    gone_front, gone_back = put(storage, timedelta(hours=3)), put(storage, timedelta(hours=3))
    await make_student(db_session, with_id_card=False)
    await db_session.flush()

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert stats["deleted"] == 4
    assert not any(exists(storage, p) for p in (old_front, old_back, gone_front, gone_back))
    assert exists(storage, new_front) and exists(storage, new_back)


async def test_an_upload_in_flight_is_never_deleted(
    db_session: AsyncSession, storage: Path
) -> None:
    written = write_id_card(b"photo", storage)  # on disk, DB row not committed yet
    stamp = now_utc().timestamp()  # the real file clock differs from the frozen one
    os.utime(storage / written, (stamp, stamp))
    stats = await sweep_orphan_id_cards(db_session, TODAY)
    assert stats["deleted"] == 0 and exists(storage, written)


async def test_a_file_touched_after_listing_is_kept(
    db_session: AsyncSession, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rel = put(storage, timedelta(hours=2))
    real_list = storage_module.list_storage

    def list_then_touch(root: Path):  # type: ignore[no-untyped-def]
        listing = real_list(root)
        stamp = now_utc().timestamp()
        os.utime(root / rel, (stamp, stamp))  # modified between listing and delete
        return listing

    monkeypatch.setattr(sweep_module, "list_storage", list_then_touch)
    stats = await sweep_orphan_id_cards(db_session, TODAY)
    assert stats["deleted"] == 0 and exists(storage, rel)


async def test_symlinks_are_never_followed(
    db_session: AsyncSession, storage: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "outside"
    outside.mkdir()
    victim = outside / ("c" * 32 + ".webp")
    victim.write_bytes(b"keep")
    stamp = (now_utc() - timedelta(days=5)).timestamp()
    os.utime(victim, (stamp, stamp))
    try:
        (storage / "ab").symlink_to(outside, target_is_directory=True)
        (storage / "cd").mkdir()
        (storage / "cd" / ("d" * 32 + ".webp")).symlink_to(victim)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not permitted on this system")

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert victim.read_bytes() == b"keep"
    assert stats["deleted"] == 0 and stats["scanned"] == 0
    assert stats["unexpected_files"] == 2
    assert (storage / "cd" / ("d" * 32 + ".webp")).is_symlink()


async def test_empty_folders_are_removed_and_delete_errors_are_counted(
    db_session: AsyncSession, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    put(storage, timedelta(hours=2), rel="aa/" + "1" * 32 + ".webp")
    b = put(storage, timedelta(hours=2), rel="bb/" + "2" * 32 + ".webp")
    real = storage_module.delete_if_still_old

    def flaky(rel: str, root: Path, cutoff: float) -> bool:
        if rel == b:
            raise PermissionError("nope")
        return real(rel, root, cutoff)

    monkeypatch.setattr(sweep_module, "delete_if_still_old", flaky)
    stats = await sweep_orphan_id_cards(db_session, TODAY)
    assert (stats["deleted"], stats["delete_errors"]) == (1, 1)
    assert not (storage / "aa").exists()
    assert exists(storage, b)


async def test_an_unreadable_root_fails_the_job(db_session: AsyncSession, storage: Path) -> None:
    storage.rmdir()  # noqa: ASYNC240
    with pytest.raises(OSError):
        await sweep_orphan_id_cards(db_session, TODAY)


async def test_logs_carry_no_user_data(
    db_session: AsyncSession, storage: Path, caplog: pytest.LogCaptureFixture
) -> None:
    put(storage, timedelta(days=1), rel="ab/readme.txt")
    with caplog.at_level(logging.WARNING):
        await sweep_orphan_id_cards(db_session, TODAY)
    [record] = [r for r in caplog.records if "Unexpected" in r.getMessage()]
    assert record.id_card_path == "ab/readme.txt"  # type: ignore[attr-defined]


@pytest.mark.slow
async def test_it_runs_through_the_scheduler_at_0005_with_stats(
    committed_db: CommittedDb, storage: Path
) -> None:
    orphan = put(storage, timedelta(hours=2))
    sched = sweep_scheduler(committed_db)
    assert "sweep_orphan_id_cards" in await sched.tick()
    assert not exists(storage, orphan)
    async with committed_db.session() as session:
        row = (
            await session.execute(select(JobRun).where(JobRun.job_name == "sweep_orphan_id_cards"))
        ).scalar_one()
    assert row.status == JobRunStatus.SUCCEEDED
    assert row.stats is not None
    assert set(row.stats) == STATS_KEYS and row.stats["deleted"] == 1


# --- Attacks and edges (#119 audit) ---------------------------------------------------------------

POSIX_ONLY = pytest.mark.skipif(sys.platform == "win32", reason="POSIX symlinks and FIFOs")


def age_of(root: Path, rel: str, age: timedelta) -> None:
    stamp = (now_utc() - age).timestamp()
    os.utime(root / rel, (stamp, stamp))


@POSIX_ONLY
async def test_a_symlink_swapped_in_after_listing_never_deletes_what_it_points_to(
    db_session: AsyncSession, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The listing saw a plain old orphan; before the delete its folder became a symlink to a
    # folder holding a referenced photo of the same name. resolve() alone stays "inside the root",
    # so the delete must refuse any symlink on the way rather than follow it.
    name = "e" * 32 + ".webp"
    kept = put(storage, timedelta(days=3), rel=f"ab/{name}")
    student = await make_student(db_session, with_id_card=False)
    # A fixed folder, not a random one: a random path can land in "cd" and leave it non-empty,
    # which fails the rmdir below (about one run in 256).
    back = put(storage, timedelta(days=3), rel=f"ef/{'f' * 32}.webp")
    student.id_card_front_path, student.id_card_back_path = kept, back
    student.id_card_consent_at = now_utc()
    await db_session.flush()
    orphan = put(storage, timedelta(hours=2), rel=f"cd/{name}")
    real_list = storage_module.list_storage

    def list_then_swap(root: Path) -> storage_module.StorageListing:
        listing = real_list(root)
        (root / orphan).unlink()
        (root / "cd").rmdir()
        (root / "cd").symlink_to(root / "ab", target_is_directory=True)
        return listing

    monkeypatch.setattr(sweep_module, "list_storage", list_then_swap)
    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert (storage / kept).read_bytes() == b"x"
    assert (stats["deleted"], stats["delete_errors"]) == (0, 1)
    assert (storage / "cd").is_symlink()


@POSIX_ONLY
async def test_a_symlink_in_place_of_the_file_is_not_followed_either(
    db_session: AsyncSession, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    kept = put(storage, timedelta(days=3))
    student = await make_student(db_session, with_id_card=False)
    student.id_card_front_path, student.id_card_back_path = kept, put(storage, timedelta(days=3))
    student.id_card_consent_at = now_utc()
    await db_session.flush()
    orphan = put(storage, timedelta(hours=2))
    real_list = storage_module.list_storage

    def list_then_swap(root: Path) -> storage_module.StorageListing:
        listing = real_list(root)
        (root / orphan).unlink()
        (root / orphan).symlink_to(root / kept)
        return listing

    monkeypatch.setattr(sweep_module, "list_storage", list_then_swap)
    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert (storage / kept).read_bytes() == b"x"
    assert (stats["deleted"], stats["delete_errors"]) == (0, 1)
    assert (storage / orphan).is_symlink()


async def test_empty_folders_left_by_earlier_deletes_are_removed(
    db_session: AsyncSession, storage: Path
) -> None:
    # A successful post-commit delete (re-upload, admin deletion) leaves its folder empty.
    (storage / "0a").mkdir()
    (storage / "0b").mkdir()
    keep = put(storage, timedelta(minutes=5), rel="0c/" + "3" * 32 + ".webp")
    put(storage, timedelta(days=2), rel="0d/notes.txt")

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert not (storage / "0a").exists() and not (storage / "0b").exists()
    assert exists(storage, keep) and exists(storage, "0d/notes.txt")
    assert stats["deleted"] == 0  # folders are not counted as deleted files


@pytest.mark.parametrize(
    ("age", "deleted"),
    [
        (timedelta(hours=1), False),  # exactly one hour: not older than one hour
        (timedelta(hours=1, seconds=1), True),
        (timedelta(hours=-1), False),  # modified "in the future" (clock skew, restored copy)
    ],
)
async def test_the_one_hour_boundary(
    db_session: AsyncSession, storage: Path, age: timedelta, deleted: bool
) -> None:
    rel = put(storage, age)
    stats = await sweep_orphan_id_cards(db_session, TODAY)
    assert stats["deleted"] == int(deleted)
    assert exists(storage, rel) is not deleted


async def test_a_file_referenced_after_the_listing_is_kept(
    db_session: AsyncSession, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Candidates are listed first and the referenced set is read afterwards, so a row committed in
    # between protects its file.
    front, back = put(storage, timedelta(hours=5)), put(storage, timedelta(hours=5))
    student = await make_student(db_session, with_id_card=False)
    real_list = storage_module.list_storage

    def list_then_reference(root: Path) -> storage_module.StorageListing:
        listing = real_list(root)
        student.id_card_front_path, student.id_card_back_path = front, back
        student.id_card_consent_at = now_utc()
        return listing

    monkeypatch.setattr(sweep_module, "list_storage", list_then_reference)
    stats = await sweep_orphan_id_cards(db_session, TODAY)  # autoflush sends the change first
    assert stats["deleted"] == 0
    assert exists(storage, front) and exists(storage, back)


async def test_a_photo_left_half_written_by_a_crash_is_deleted_after_an_hour(
    db_session: AsyncSession, storage: Path
) -> None:
    """``write_id_card`` writes ``<shard>/.<32 hex>.tmp`` and renames it. An instance killed in
    between leaves a student's ID photo that no row points to, so no purge or delete reaches it."""
    hex32 = "e" * 32
    crashed = put(storage, timedelta(days=400), rel=f"ab/.{hex32}.tmp")
    in_flight = put(storage, timedelta(minutes=10), rel=f"cd/.{hex32}.tmp")
    lookalikes = [
        put(storage, timedelta(days=2), rel=f"ab/{hex32}.tmp"),  # no leading dot
        put(storage, timedelta(days=2), rel=f"ab/.{'e' * 31}.tmp"),
        put(storage, timedelta(days=2), rel=f"ab/.{hex32}.tmp.bak"),
        put(storage, timedelta(days=2), rel=f"ab/.{hex32.upper()}.tmp"),
    ]
    (storage / "ab" / f".{'d' * 32}.tmp").mkdir()  # a folder with a temporary file's name

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert stats["deleted"] == 1
    assert stats["delete_errors"] == 0
    assert not exists(storage, crashed)
    assert exists(storage, in_flight)
    assert all(exists(storage, rel) for rel in lookalikes)
    assert (storage / "ab" / f".{'d' * 32}.tmp").is_dir()


@POSIX_ONLY
async def test_a_symlink_named_like_a_temporary_file_is_never_followed(
    db_session: AsyncSession, storage: Path, tmp_path: Path
) -> None:
    outside = tmp_path / "outside.txt"
    outside.write_bytes(b"keep")
    old = (now_utc() - timedelta(days=2)).timestamp()
    os.utime(outside, (old, old))
    (storage / "ab").mkdir()
    link = storage / "ab" / f".{'c' * 32}.tmp"
    link.symlink_to(outside)

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert stats["deleted"] == stats["delete_errors"] == 0
    assert link.is_symlink() and outside.read_bytes() == b"keep"


@POSIX_ONLY
async def test_odd_entries_are_counted_and_never_touched(
    db_session: AsyncSession, storage: Path
) -> None:
    hex32 = "f" * 32
    odd = [
        put(storage, timedelta(days=2), rel=f"ab/{hex32.upper()}.webp"),
        put(storage, timedelta(days=2), rel=f"ab/{hex32}.WEBP"),
        put(storage, timedelta(days=2), rel=f"ab/{hex32}.webp.bak"),
        put(storage, timedelta(days=2), rel=f"ab/{'f' * 31}.webp"),
        put(storage, timedelta(days=2), rel=f"ab/{hex32}.webp\n"),
    ]
    (storage / "AB").mkdir()
    (storage / "abc").mkdir()
    (storage / "ab" / ("9" * 32 + ".webp")).mkdir()  # a folder with a photo's name
    os.mkfifo(storage / "ab" / ("8" * 32 + ".webp"))  # never opened, so the sweep cannot hang
    (storage / "toplevel.webp").write_bytes(b"x")

    stats = await sweep_orphan_id_cards(db_session, TODAY)

    assert stats["deleted"] == stats["scanned"] == 0
    assert stats["unexpected_files"] == len(odd) + 5
    assert all(exists(storage, rel) for rel in odd)
    assert (storage / "ab" / ("9" * 32 + ".webp")).is_dir()
    assert (storage / "ab" / ("8" * 32 + ".webp")).exists()


@POSIX_ONLY
async def test_a_storage_root_that_is_itself_a_symlink_works(
    db_session: AsyncSession, storage: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    link = tmp_path / "linked-root"
    link.symlink_to(storage, target_is_directory=True)
    monkeypatch.setattr(
        sweep_module, "get_config", lambda: make_test_config(ID_CARD_STORAGE_DIR=link)
    )
    orphan = put(storage, timedelta(hours=2))
    stats = await sweep_orphan_id_cards(db_session, TODAY)
    assert (stats["deleted"], stats["delete_errors"]) == (1, 0)
    assert not exists(storage, orphan)


async def test_many_orphans_in_one_run(db_session: AsyncSession, storage: Path) -> None:
    orphans = [put(storage, timedelta(days=1)) for _ in range(600)]
    stats = await sweep_orphan_id_cards(db_session, TODAY)
    assert (stats["scanned"], stats["deleted"], stats["delete_errors"]) == (600, 600, 0)
    assert not any(exists(storage, rel) for rel in orphans)
    assert os.listdir(storage) == []  # emptied folders removed


async def test_crash_after_a_real_upload_commit_leaves_only_the_old_files_for_the_sweep(
    db_session: AsyncSession,
    storage: Path,
    client_as: ClientAs,
    monkeypatch: pytest.MonkeyPatch,
    frozen_time: FreezeTime,
) -> None:
    await db_session.execute(text("INSERT INTO system_settings (id) VALUES (1)"))
    program = Program(name="BTech")
    db_session.add(program)
    old_front, old_back = write_id_card(b"old-front", storage), write_id_card(b"old-back", storage)
    student = await make_student(
        db_session,
        status=VerificationStatus.PENDING,
        with_id_card=False,
        id_card_front_path=old_front,
        id_card_back_path=old_back,
        id_card_consent_at=now_utc(),
    )
    # The process stops right after the commit: the previous photos are never deleted.
    monkeypatch.setattr(onboarding_service, "delete_id_card", lambda *_args: False)
    client = client_as(student)
    await accept_current_terms(client)  # the rules come before every upload (ADR-014)
    resp = await client.post(
        "/api/v1/me/onboarding",
        data={
            "program_id": str(program.id),
            "admission_year": str(today_ist().year - 1),
            "graduation_year": str(today_ist().year + 3),
            "consent": "true",
            "terms_accepted": "true",
            "terms_version": TERMS_VERSION,
        },
        files={
            "front_image": ("f.jpg", imaging.encode((640, 480), "JPEG"), "image/jpeg"),
            "back_image": ("b.png", imaging.encode((640, 480), "PNG"), "image/png"),
        },
    )
    assert resp.status_code == 200, resp.text
    await db_session.refresh(student)
    new = [student.id_card_front_path, student.id_card_back_path]
    assert all(rel and exists(storage, rel) for rel in new)
    assert exists(storage, old_front) and exists(storage, old_back)  # left behind by the "crash"

    clock = frozen_time("2026-12-15T00:05:00+05:30")  # the next night
    for rel in (old_front, old_back, *new):
        assert rel is not None
        age_of(storage, rel, timedelta(hours=20))
    stats = await sweep_orphan_id_cards(db_session, TODAY + timedelta(days=1))

    assert (stats["deleted"], stats["referenced"]) == (2, 2)
    assert not exists(storage, old_front) and not exists(storage, old_back)
    assert all(rel and exists(storage, rel) for rel in new)
    clock.shift(timedelta(days=1))
    assert (await sweep_orphan_id_cards(db_session, TODAY + timedelta(days=2)))["deleted"] == 0


@pytest.mark.slow
async def test_two_workers_sweep_once(committed_db: CommittedDb, storage: Path) -> None:
    orphans = [put(storage, timedelta(hours=2)) for _ in range(5)]
    first, second = sweep_scheduler(committed_db), sweep_scheduler(committed_db)

    results = await run_concurrently(first.tick(), second.tick())

    assert [r for r in results if isinstance(r, BaseException)] == []
    ran = [r for r in results if isinstance(r, list) and "sweep_orphan_id_cards" in r]
    assert len(ran) == 1
    assert not any(exists(storage, rel) for rel in orphans)
    async with committed_db.session() as session:
        [row] = (
            await session.scalars(select(JobRun).where(JobRun.job_name == "sweep_orphan_id_cards"))
        ).all()
    assert (row.status, row.attempts) == (JobRunStatus.SUCCEEDED, 1)
    assert row.stats is not None and row.stats["deleted"] == 5


@pytest.mark.slow
async def test_not_due_before_0005_ist(
    committed_db: CommittedDb, storage: Path, frozen_time: FreezeTime
) -> None:
    orphan = put(storage, timedelta(hours=2))
    clock = frozen_time("2026-12-14T00:04:59+05:30")  # 18:34:59 UTC the day before
    sched = sweep_scheduler(committed_db)
    assert "sweep_orphan_id_cards" not in await sched.tick()
    assert exists(storage, orphan)
    clock.shift(timedelta(seconds=1))
    assert "sweep_orphan_id_cards" in await sched.tick()
    assert not exists(storage, orphan)
    assert "sweep_orphan_id_cards" not in await sched.tick()  # once a day
