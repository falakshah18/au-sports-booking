"""The personal-data retention job (ADR-011, #151) against real PostgreSQL and real files.

``today`` is passed in (the job's fake clock). Destructive-safety cases come first: what must
NOT be deleted.
"""

import os
from datetime import UTC, date, datetime, timedelta
from datetime import time as clock_time
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select

from app.models import AuditLog, Booking, EmailOutbox, JobRun, User
from app.models.enums import (
    AuditAction,
    AuditTarget,
    EmailStatus,
    EmailTemplate,
    JobRunStatus,
    RejectionCode,
    VerificationStatus,
)
from app.repositories.audit_logs import add_audit_log
from app.repositories.email_outbox import enqueue_email
from app.repositories.personal_data import TOMBSTONE_DOMAIN
from app.services import personal_data_retention as retention
from app.services.personal_data_retention import purge_expired_personal_data
from app.services.verification import add_months
from app.storage.id_cards import new_relative_path, write_new_file
from app.worker import jobs as jobs_module
from app.worker import sweep_orphan_id_cards as sweep_module
from app.worker.scheduler import Scheduler
from tests.conftest import CommittedDb, FreezeTime, make_test_config
from tests.factories import make_booking, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]

TODAY = date(2026, 12, 14)
S, E, R, A = (
    VerificationStatus.PENDING,
    VerificationStatus.EXPIRED,
    VerificationStatus.REVOKED,
    VerificationStatus.APPROVED,
)


def months_ago(months: int, days: int = 0) -> date:
    return add_months(TODAY, -months) - timedelta(days=days)


async def with_files(db: CommittedDb, root: Path, student: User) -> tuple[Path, Path]:
    assert student.id_card_front_path and student.id_card_back_path
    return (
        write_new_file(student.id_card_front_path, root, b"front"),
        write_new_file(student.id_card_back_path, root, b"back"),
    )


async def run(db: CommittedDb, root: Path, **kwargs: Any) -> dict[str, int]:
    async with db.session() as session:
        return await purge_expired_personal_data(session, TODAY, storage_root=root, **kwargs)


async def load(db: CommittedDb, user: User) -> User:
    async with db.session() as session:
        return await session.get_one(User, user.id, populate_existing=True)


def is_purged(user: User) -> bool:
    return (
        user.email.endswith(f"@{TOMBSTONE_DOMAIN}")
        and user.full_name is None
        and user.program_id is None
        and user.admission_year is None
        and user.graduation_year is None
        and user.id_card_front_path is None
        and user.id_card_back_path is None
        and user.id_card_consent_at is None
        and user.last_sign_in_at is None
    )


async def test_boundaries_and_what_is_kept(committed_db: CommittedDb, tmp_path: Path) -> None:
    async with committed_db.session() as s:
        # 5 months 29 days: untouched.
        young = await make_student(
            s, status=E, verified_until=add_months(TODAY, -6) + timedelta(days=1)
        )
        exactly = await make_student(s, status=E, verified_until=add_months(TODAY, -6))
        old = await make_student(
            s, status=E, verified_until=add_months(TODAY, -6) - timedelta(days=1)
        )
        approved_active = await make_student(s, status=A)
        approved_lapsed = await make_student(  # past its date, nightly sweep not run
            s, status=A, verified_until=add_months(TODAY, -7)
        )
        pending_old = await make_student(s, status=S)
        pending_old.created_at = datetime(2020, 1, 1, tzinfo=UTC)
        staff = await make_staff(s)
        await s.commit()
        students = [young, exactly, old, approved_active, approved_lapsed, pending_old]
        files = {u.id: await with_files(committed_db, tmp_path, u) for u in students}

    stats = await run(committed_db, tmp_path)

    assert stats == {
        "users": 2,
        "files_deleted": 4,
        "files_failed": 0,
        "outbox_rows": 0,
        "audit_rows": 0,
    }
    for user, purged in zip(students, [False, False, True, False, True, False], strict=True):
        assert is_purged(await load(committed_db, user)) is purged
        assert all(f.exists() is not purged for f in files[user.id])
    kept = await load(committed_db, staff)
    assert kept.email == staff.email
    # Role, status and dates survive; the row is not deleted.
    row = await load(committed_db, old)
    assert (row.role, row.verification_status) == (old.role, E)
    assert row.verified_until == old.verified_until


async def test_revoked_counts_from_rejected_at(committed_db: CommittedDb, tmp_path: Path) -> None:
    def at(d: date) -> datetime:
        return datetime(d.year, d.month, d.day, 12, tzinfo=UTC)

    async with committed_db.session() as s:
        old = await make_student(
            s,
            status=R,
            verified_until=None,
            rejected_at=at(months_ago(6, 2)),
            rejection_code=RejectionCode.OTHER,
            rejection_message="Blurry, mail me at x@y.com",
        )
        young = await make_student(s, status=R, verified_until=None, rejected_at=at(months_ago(5)))
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 1
    purged = await load(committed_db, old)
    assert is_purged(purged)
    assert purged.rejection_message is None and purged.rejection_code is None
    assert not is_purged(await load(committed_db, young))


async def test_renewed_user_is_untouched(committed_db: CommittedDb, tmp_path: Path) -> None:
    async with committed_db.session() as s:
        renewing = await make_student(s, status=S, verified_until=months_ago(8))  # re-uploaded
        renewed = await make_student(s, status=A, verified_until=add_months(TODAY, 6))
        await s.commit()
    assert (await run(committed_db, tmp_path))["users"] == 0
    assert not is_purged(await load(committed_db, renewing))
    assert not is_purged(await load(committed_db, renewed))


async def test_bookings_and_audit_rows_are_kept(committed_db: CommittedDb, tmp_path: Path) -> None:
    async with committed_db.session() as s:
        student = await make_student(s, status=E, verified_until=months_ago(7))
        staff = await make_staff(s)
        court = await make_venue(s)
        await make_booking(s, student, court, datetime(2026, 5, 1, 17, 0, tzinfo=UTC))
        await add_audit_log(
            s,
            actor_id=staff.id,
            action=AuditAction.ID_APPROVED,
            target_type=AuditTarget.USER,
            target_id=student.id,
            after={"verification_status": "APPROVED"},
        )
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 1

    async with committed_db.session() as s:
        booking = (await s.scalars(select(Booking))).one()
        assert booking.user_id == student.id
        log = (await s.scalars(select(AuditLog).where(AuditLog.action_type == "ID_APPROVED"))).one()
        assert log.target_id == str(student.id) and log.actor_id == staff.id


async def test_outbox_rows_of_the_purged_user_only(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        gone = await make_student(s, status=E, verified_until=months_ago(7))
        stays = await make_student(s, status=A)
        for who in (gone, stays):
            for status in (EmailStatus.PENDING, EmailStatus.SENT, EmailStatus.FAILED):
                row = await enqueue_email(
                    s,
                    to_email=who.email,
                    template=EmailTemplate.VERIFICATION_EXPIRING,
                    payload={
                        "full_name": who.full_name,
                        "verified_until": TODAY,
                        "days_left": 0,
                    },
                )
                row.status = status
        await s.commit()

    stats = await run(committed_db, tmp_path)

    assert stats["outbox_rows"] == 3
    async with committed_db.session() as s:
        left = list(await s.scalars(select(EmailOutbox.to_email)))
    assert left == [stays.email] * 3


async def test_idempotent_missing_files_and_bad_paths(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        gone_files = await make_student(s, status=E, verified_until=months_ago(7))  # no files
        await s.commit()
    first = await run(committed_db, tmp_path)
    again = await run(committed_db, tmp_path)
    assert first == {
        "users": 1,
        "files_deleted": 0,
        "files_failed": 0,
        "outbox_rows": 0,
        "audit_rows": 0,
    }
    assert again == dict.fromkeys(first, 0)
    assert is_purged(await load(committed_db, gone_files))


async def test_undeletable_file_keeps_its_path_until_a_later_run_deletes_it(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """Photo deletion never leaves an orphan: the identity goes now, the paths stay until the files
    are really gone (decision: no orphaned files), and the next run retries them."""
    async with committed_db.session() as s:
        student = await make_student(s, status=E, verified_until=months_ago(7))
        await s.commit()
    assert student.id_card_front_path and student.id_card_back_path
    # A directory where the file should be: unlink fails with an OSError.
    stuck = tmp_path / student.id_card_front_path
    stuck.mkdir(parents=True)
    back = write_new_file(student.id_card_back_path, tmp_path, b"back")

    stats = await run(committed_db, tmp_path)

    assert stats["files_failed"] == 1 and stats["files_deleted"] == 1 and stats["users"] == 1
    row = await load(committed_db, student)
    assert row.email.endswith(f"@{TOMBSTONE_DOMAIN}") and row.full_name is None
    # Both paths kept (they are stored as a pair) and the consent they need with them.
    assert row.id_card_front_path == student.id_card_front_path
    assert row.id_card_back_path == student.id_card_back_path
    assert row.id_card_consent_at is not None
    assert not back.exists()

    stuck.rmdir()
    again = await run(committed_db, tmp_path)

    assert again["users"] == 0 and again["files_failed"] == 0
    assert is_purged(await load(committed_db, student))
    assert await run(committed_db, tmp_path) == dict.fromkeys(again, 0)


async def test_catches_up_in_several_batches(committed_db: CommittedDb, tmp_path: Path) -> None:
    async with committed_db.session() as s:
        users = [await make_student(s, status=E, verified_until=months_ago(9)) for _ in range(5)]
        await s.commit()
    stats = await run(committed_db, tmp_path, batch_size=2)
    assert stats["users"] == 5
    async with committed_db.session() as s:
        count = await s.scalar(
            select(func.count()).select_from(User).where(User.email.like(f"%@{TOMBSTONE_DOMAIN}"))
        )
    assert count == len(users)


async def test_scheduler_runs_it_in_batches_and_logs_counts_only(
    committed_db: CommittedDb,
    frozen_time: FreezeTime,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(
        jobs_module, "get_config", lambda: make_test_config(ID_CARD_STORAGE_DIR=tmp_path)
    )
    frozen_time(f"{TODAY.isoformat()}T03:20:00+05:30")
    async with committed_db.session() as s:
        student = await make_student(s, status=E, verified_until=months_ago(7))
        await s.commit()
    front, _ = await with_files(committed_db, tmp_path, student)

    job = next(j for j in jobs_module.build_jobs() if j.name == jobs_module.PURGE_PERSONAL_DATA)
    assert job.commits_in_batches and job.run_at == clock_time(3, 15)
    with caplog.at_level("INFO"):
        sched = Scheduler(committed_db.engine, [job], heartbeat_path=None)
        assert await sched.tick() == [job.name]

    assert not front.exists()
    async with committed_db.session() as s:
        [row] = (await s.scalars(select(JobRun))).all()
    assert row.status == JobRunStatus.SUCCEEDED
    assert row.stats == {
        "users": 1,
        "files_deleted": 2,
        "files_failed": 0,
        "outbox_rows": 0,
        "audit_rows": 0,
    }
    logged = " ".join(r.getMessage() + str(r.__dict__) for r in caplog.records)
    assert student.email not in logged and (student.id_card_front_path or "") not in logged


async def test_the_registered_job_protects_super_admin_emails_from_config(
    committed_db: CommittedDb,
    frozen_time: FreezeTime,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async with committed_db.session() as s:
        boss = await make_student(s, status=E, verified_until=months_ago(9))
        other = await make_student(s, status=E, verified_until=months_ago(9))
        await s.commit()
    monkeypatch.setattr(
        jobs_module,
        "get_config",
        lambda: make_test_config(ID_CARD_STORAGE_DIR=tmp_path, SUPER_ADMIN_EMAILS=boss.email),
    )
    frozen_time(f"{TODAY.isoformat()}T03:20:00+05:30")
    job = next(j for j in jobs_module.build_jobs() if j.name == jobs_module.PURGE_PERSONAL_DATA)

    async with committed_db.session() as s:
        stats = await job.func(s, TODAY)

    assert stats["users"] == 1
    assert not is_purged(await load(committed_db, boss))
    assert is_purged(await load(committed_db, other))


async def test_the_orphan_sweep_never_takes_a_photo_the_purge_still_has_to_retry(
    committed_db: CommittedDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#119 and #151 share the storage: a photo the purge could not delete keeps its path, so the
    sweep sees it as referenced and leaves it; the purge retries it the next day. Files the purge
    deleted are simply gone for the sweep, and a real orphan is still the sweep's to delete."""
    async with committed_db.session() as s:
        student = await make_student(s, status=E, verified_until=months_ago(8))
        await s.commit()
    front, back = await with_files(committed_db, tmp_path, student)
    orphan = write_new_file(new_relative_path(), tmp_path, b"orphan")
    old = (datetime.now(UTC) - timedelta(hours=3)).timestamp()
    for path in (front, back, orphan):
        os.utime(path, (old, old))

    real_delete = retention._delete_files

    def front_is_busy(paths: list[str], root: Path) -> dict[str, retention.FileOutcome]:
        outcome = real_delete([p for p in paths if p != student.id_card_front_path], root)
        outcome[str(student.id_card_front_path)] = retention.FileOutcome.FAILED
        return outcome

    monkeypatch.setattr(retention, "_delete_files", front_is_busy)
    assert (await run(committed_db, tmp_path))["files_failed"] == 1
    monkeypatch.setattr(
        sweep_module, "get_config", lambda: make_test_config(ID_CARD_STORAGE_DIR=tmp_path)
    )

    async with committed_db.session() as s:
        swept = await sweep_module.sweep_orphan_id_cards(s, TODAY)

    assert (swept["deleted"], swept["delete_errors"]) == (1, 0)
    assert front.exists() and not back.exists() and not orphan.exists()

    monkeypatch.setattr(retention, "_delete_files", real_delete)
    assert (await run(committed_db, tmp_path))["files_deleted"] == 1
    assert not front.exists()
    assert is_purged(await load(committed_db, student))
    async with committed_db.session() as s:
        again = await sweep_module.sweep_orphan_id_cards(s, TODAY)
    assert (again["deleted"], again["delete_errors"]) == (0, 0)
