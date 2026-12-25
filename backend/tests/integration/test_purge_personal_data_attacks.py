"""Decisions G28, G29 and G36 and attacks on the personal-data retention job (#151).

Real PostgreSQL with committed transactions and real files. ``TODAY`` is the job's fake clock;
``CUTOFF`` is six calendar months earlier: a clock that started on ``CUTOFF`` is kept, one that
started the day before is deleted.
"""

import asyncio
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select, text

from app.core.time import today_ist
from app.models import AuditLog, User
from app.models.enums import (
    AuditAction,
    AuditTarget,
    RejectionCode,
    Role,
    VerificationStatus,
)
from app.models.user import TOMBSTONE_DOMAIN, tombstone_email
from app.repositories import personal_data as personal_data_repo
from app.repositories.audit_logs import add_audit_log
from app.services.activity_log import DELETED_USER, list_activity
from app.services.personal_data_retention import purge_expired_personal_data
from app.services.staff import remove_staff
from app.services.verification import add_months
from app.storage.id_cards import write_new_file
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import make_booking, make_staff, make_student, make_venue

pytestmark = [pytest.mark.db, pytest.mark.slow]

IST = ZoneInfo("Asia/Kolkata")
TODAY = date(2026, 12, 14)
CUTOFF = add_months(TODAY, -6)  # 2026-06-14
P, A, E, R = (
    VerificationStatus.PENDING,
    VerificationStatus.APPROVED,
    VerificationStatus.EXPIRED,
    VerificationStatus.REVOKED,
)


def ist(day: date, hour: int = 12, minute: int = 0, second: int = 0) -> datetime:
    """An aware datetime at ``day hour:minute:second`` IST."""
    return datetime(day.year, day.month, day.day, hour, minute, second, tzinfo=IST)


async def run(db: CommittedDb, root: Path, today: date = TODAY, **kwargs: Any) -> dict[str, int]:
    async with db.session() as session:
        return await purge_expired_personal_data(session, today, storage_root=root, **kwargs)


async def load(db: CommittedDb, user: User) -> User:
    async with db.session() as session:
        return await session.get_one(User, user.id, populate_existing=True)


async def gone(db: CommittedDb, user: User) -> bool:
    """True once the student's identity is deleted (tombstone email, no name)."""
    row = await load(db, user)
    return row.email.endswith(f"@{TOMBSTONE_DOMAIN}") and row.full_name is None


async def write_photos(root: Path, student: User) -> list[Path]:
    assert student.id_card_front_path and student.id_card_back_path
    return [
        write_new_file(student.id_card_front_path, root, b"front"),
        write_new_file(student.id_card_back_path, root, b"back"),
    ]


async def purge_rows(db: CommittedDb) -> list[AuditLog]:
    async with db.session() as session:
        return list(
            await session.scalars(
                select(AuditLog)
                .where(AuditLog.action_type == AuditAction.PERSONAL_DATA_DELETED)
                .order_by(AuditLog.created_at)
            )
        )


# --- G29: students who were never approved -----------------------------------------------------


async def test_never_approved_students_count_from_their_last_upload_or_sign_in(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        stale_upload = await make_student(
            s, status=P, id_card_uploaded_at=ist(CUTOFF - timedelta(days=1), 23, 59)
        )
        upload_on_cutoff = await make_student(s, status=P, id_card_uploaded_at=ist(CUTOFF, 0, 0))
        # Signed in once, never sent details or photos.
        idle = await make_student(
            s,
            status=P,
            with_id_card=False,
            created_at=ist(CUTOFF - timedelta(days=40)),
            last_sign_in_at=ist(CUTOFF - timedelta(days=1)),
        )
        still_signing_in = await make_student(
            s,
            status=P,
            with_id_card=False,
            created_at=datetime(2020, 1, 1, tzinfo=UTC),
            last_sign_in_at=ist(TODAY - timedelta(days=3)),
        )
        rejected = await make_student(
            s,
            status=R,
            verified_until=None,
            rejected_at=ist(CUTOFF - timedelta(days=1)),
            rejection_code=RejectionCode.PHOTO_UNCLEAR,
        )
        await s.commit()
    files = await write_photos(tmp_path, stale_upload)

    stats = await run(committed_db, tmp_path)

    assert stats["users"] == 3
    assert await gone(committed_db, stale_upload)
    assert await gone(committed_db, idle)
    assert await gone(committed_db, rejected)
    assert not await gone(committed_db, upload_on_cutoff)
    assert not await gone(committed_db, still_signing_in)
    assert not any(f.exists() for f in files)
    row = await load(committed_db, stale_upload)
    assert row.id_card_front_path is None and row.program_id is None


async def test_a_student_who_renewed_after_expiry_is_never_deleted(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        # Access ended two years ago, photos sent again yesterday: waiting for the ID check.
        renewing = await make_student(
            s,
            status=P,
            verified_until=add_months(TODAY, -24),
            approved_at=ist(add_months(TODAY, -30)),
            id_card_uploaded_at=ist(TODAY - timedelta(days=1)),
        )
        # Renewal approved: access runs again.
        renewed = await make_student(
            s,
            status=A,
            verified_until=add_months(TODAY, 5),
            approved_at=ist(TODAY - timedelta(days=30)),
            id_card_uploaded_at=ist(add_months(TODAY, -8)),
        )
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 0
    assert not await gone(committed_db, renewing)
    assert not await gone(committed_db, renewed)


async def test_revoked_then_reapproved_or_reuploading_is_kept(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        # Approval clears rejected_at (admin_users.approve).
        reapproved = await make_student(
            s, status=A, verified_until=add_months(TODAY, 3), rejected_at=None
        )
        # Revoked long ago, sent new photos last week (G16): PENDING again.
        reuploading = await make_student(
            s,
            status=P,
            rejected_at=ist(add_months(TODAY, -9)),
            rejection_code=RejectionCode.NOT_AU_ID,
            id_card_uploaded_at=ist(TODAY - timedelta(days=7)),
        )
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 0
    assert not await gone(committed_db, reapproved)
    assert not await gone(committed_db, reuploading)


# --- G28: the clock and its edges ---------------------------------------------------------------


async def test_a_revocation_at_ist_midnight_counts_from_its_ist_date(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """00:00 IST on the cutoff day is 18:30 UTC the day before: still kept."""
    async with committed_db.session() as s:
        at_midnight = await make_student(
            s, status=R, verified_until=None, rejected_at=ist(CUTOFF, 0, 0, 0)
        )
        a_second_before = await make_student(
            s,
            status=R,
            verified_until=None,
            rejected_at=ist(CUTOFF - timedelta(days=1), 23, 59, 59),
        )
        await s.commit()
    assert at_midnight.rejected_at is not None
    assert at_midnight.rejected_at.astimezone(UTC).date() == CUTOFF - timedelta(days=1)

    assert (await run(committed_db, tmp_path))["users"] == 1
    assert not await gone(committed_db, at_midnight)
    assert await gone(committed_db, a_second_before)


@pytest.mark.parametrize(
    ("today", "kept_until", "deleted_until"),
    [
        # 31 Aug - 6 months = 28 Feb (clamped, as renewals count months).
        (date(2027, 8, 31), date(2027, 2, 28), date(2027, 2, 27)),
        # Leap year: 29 Feb exists.
        (date(2028, 8, 31), date(2028, 2, 29), date(2028, 2, 28)),
        # Across the new year.
        (date(2027, 3, 1), date(2026, 9, 1), date(2026, 8, 31)),
    ],
)
async def test_month_ends_and_the_new_year(
    committed_db: CommittedDb, tmp_path: Path, today: date, kept_until: date, deleted_until: date
) -> None:
    async with committed_db.session() as s:
        kept = await make_student(s, status=E, verified_until=kept_until)
        deleted = await make_student(s, status=E, verified_until=deleted_until)
        await s.commit()

    assert (await run(committed_db, tmp_path, today))["users"] == 1
    assert not await gone(committed_db, kept)
    assert await gone(committed_db, deleted)


# --- Who is never deleted -----------------------------------------------------------------------


async def test_staff_accounts_are_never_deleted(committed_db: CommittedDb, tmp_path: Path) -> None:
    ancient = datetime(2019, 1, 1, tzinfo=UTC)
    async with committed_db.session() as s:
        staff = [
            await make_staff(s, role=role, created_at=ancient, last_sign_in_at=ancient)
            for role in (Role.SUPER_ADMIN, Role.ADMIN)
        ]
        staff.append(await make_staff(s, signed_in=False, created_at=ancient))
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 0
    for member in staff:
        assert (await load(committed_db, member)).email == member.email


async def test_a_former_staff_member_who_acted_keeps_their_name_for_the_activity_log(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """Removed staff become PENDING students; their actions must stay attributed (accountability),
    so the job never anonymises a user who appears as an audit actor."""
    ancient = datetime(2019, 1, 1, tzinfo=UTC)
    async with committed_db.session() as s:
        former = await make_student(
            s, status=P, with_id_card=False, created_at=ancient, last_sign_in_at=ancient
        )
        expired_former = await make_student(s, status=E, verified_until=add_months(TODAY, -20))
        never_acted = await make_student(
            s, status=P, with_id_card=False, created_at=ancient, last_sign_in_at=ancient
        )
        court = await make_venue(s)
        for actor in (former, expired_former):
            await add_audit_log(
                s,
                actor_id=actor.id,
                action=AuditAction.VENUE_UPDATED,
                target_type=AuditTarget.VENUE,
                target_id=court.id,
                after={"is_active": False},
            )
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 1
    assert not await gone(committed_db, former)
    assert not await gone(committed_db, expired_former)
    assert await gone(committed_db, never_acted)


async def test_a_removed_super_admin_email_is_never_deleted(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """A student row whose email is in SUPER_ADMIN_EMAILS is a revoked bootstrap: anonymising it
    would let the next sign-in with that email create a fresh row and bootstrap a Super admin."""
    ancient = datetime(2019, 1, 1, tzinfo=UTC)
    async with committed_db.session() as s:
        revoked_boss = await make_student(
            s, status=P, with_id_card=False, created_at=ancient, last_sign_in_at=ancient
        )
        await s.commit()

    stats = await run(committed_db, tmp_path, protected_emails=[f"  {revoked_boss.email.upper()} "])

    assert stats["users"] == 0
    assert not await gone(committed_db, revoked_boss)


# --- G29: audit rows stay, without the name and email ------------------------------------------


async def test_audit_rows_lose_the_name_and_email_and_stay_readable_on_the_activity_log(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        student = await make_student(
            s, status=E, verified_until=add_months(TODAY, -7), full_name="Riya Shah"
        )
        other = await make_student(s, status=A, full_name="Kavya Rao")
        staff = await make_staff(s, full_name="Sonia Mehta")
        court = await make_venue(s)
        booking = await make_booking(s, student, court, datetime(2026, 4, 1, 11, 30, tzinfo=UTC))
        email = student.email
        rows = {
            "added": await add_audit_log(
                s,
                actor_id=staff.id,
                action=AuditAction.STAFF_ADDED,
                target_type=AuditTarget.USER,
                target_id=student.id,
                before={"role": "student"},
                after={"email": email, "role": "view_only", "full_name": "Riya S."},
            ),
            "rejected": await add_audit_log(
                s,
                actor_id=staff.id,
                action=AuditAction.ID_REJECTED,
                target_type=AuditTarget.USER,
                target_id=student.id,
                before={"verification_status": "PENDING"},
                after={"verification_status": "REVOKED"},
                reason_code="OTHER",
                reason=f"Card says RIYA SHAH but mail {email.upper()} first",
            ),
            "cancelled": await add_audit_log(
                s,
                actor_id=staff.id,
                action=AuditAction.BOOKING_CANCELLED_BY_STAFF,
                target_type=AuditTarget.BOOKING,
                target_id=booking.id,
                reason="Riya Shah asked us to",
            ),
            "mentions": await add_audit_log(
                s,
                actor_id=staff.id,
                action=AuditAction.VERIFICATION_UPDATED,
                target_type=AuditTarget.USER,
                target_id=other.id,
                after={"admission_year": 2025},
                note=[{"contact": f"<{email}>"}, "Kavya Rao"],
            ),
            "untouched": await add_audit_log(
                s,
                actor_id=staff.id,
                action=AuditAction.ID_APPROVED,
                target_type=AuditTarget.USER,
                target_id=other.id,
                after={"verification_status": "APPROVED"},
                reason="Kavya Rao, all fine",
            ),
        }
        before = {
            key: (row.id, row.action_type, row.target_id, row.actor_id, row.created_at)
            for key, row in rows.items()
        }
        untouched_details = rows["untouched"].details
        await s.commit()

    stats = await run(committed_db, tmp_path)

    assert stats["users"] == 1 and stats["audit_rows"] == 4
    async with committed_db.session() as s:
        logs = {
            key: await s.get_one(AuditLog, before[key][0], populate_existing=True) for key in rows
        }
    for key, log in logs.items():
        assert (log.id, log.action_type, log.target_id, log.actor_id, log.created_at) == before[key]
        assert email not in json.dumps(log.details).lower()
        assert "riya" not in json.dumps(log.details).lower()
    assert logs["added"].details["after"] == {"role": "view_only"}
    assert logs["added"].details["before"] == {"role": "student"}
    assert logs["rejected"].details["reason"] == "Card says [deleted] but mail [deleted] first"
    assert logs["rejected"].details["reason_code"] == "OTHER"
    assert logs["cancelled"].details["reason"] == "[deleted] asked us to"
    # Another student's row that quoted the email: only the email goes, their own name stays.
    assert logs["mentions"].details["note"] == [{"contact": "<[deleted]>"}, "Kavya Rao"]
    assert logs["untouched"].details == untouched_details

    # One run record per batch: a system row with counts only.
    [run_row] = await purge_rows(committed_db)
    assert run_row.actor_id is None
    assert (run_row.target_type, run_row.target_id) == (
        AuditTarget.DAILY_JOB,
        "purge_expired_personal_data",
    )
    assert {k: run_row.details[k] for k in ("users", "files_deleted", "outbox_rows")} == {
        "users": 1,
        "files_deleted": 0,
        "outbox_rows": 0,
    }
    assert run_row.details["audit_rows"] == 4
    assert str(student.id) not in json.dumps(run_row.details)

    # The Activity log still reads well: the student is "Deleted user", never the tombstone.
    async with committed_db.session() as s:
        page = await list_activity(s, page_size=50)
    text_of_page = json.dumps([item.model_dump(mode="json") for item in page.items])
    assert TOMBSTONE_DOMAIN not in text_of_page
    assert email not in text_of_page.lower() and "riya" not in text_of_page.lower()
    by_id = {item.id: item for item in page.items}
    assert by_id[before["added"][0]].target_label == DELETED_USER
    assert by_id[before["added"][0]].summary == (
        f"Sonia Mehta added {DELETED_USER} (an existing student account) to staff as View only"
    )
    assert by_id[before["rejected"][0]].summary == (
        f"Sonia Mehta rejected {DELETED_USER}'s ID: other reason"
    )
    assert DELETED_USER in by_id[before["cancelled"][0]].summary
    assert by_id[run_row.id].target_label == "Daily job"
    assert by_id[run_row.id].summary == (
        "System deleted the personal data of 1 student whose access ended over 6 months ago"
    )


async def test_two_students_in_one_batch_get_their_own_tombstones(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        students = [
            await make_student(s, status=E, verified_until=add_months(TODAY, -8)) for _ in range(2)
        ]
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 2
    emails = [(await load(committed_db, u)).email for u in students]
    assert emails == [tombstone_email(u.id) for u in students]
    assert len(set(emails)) == 2


# --- Concurrency, crashes and volume -----------------------------------------------------------


async def test_a_student_in_the_middle_of_a_request_is_skipped_not_waited_for(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        busy = await make_student(s, status=E, verified_until=add_months(TODAY, -7))
        idle = await make_student(s, status=E, verified_until=add_months(TODAY, -7))
        await s.commit()

    async with committed_db.session() as request:
        # What a booking or an upload holds on the student's row while it runs.
        await request.execute(
            text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": busy.id}
        )
        async with asyncio.timeout(10):
            stats = await run(committed_db, tmp_path)
        await request.rollback()

    assert stats["users"] == 1
    assert not await gone(committed_db, busy)
    assert await gone(committed_db, idle)
    assert (await run(committed_db, tmp_path))["users"] == 1
    assert await gone(committed_db, busy)


async def test_two_runs_at_once_delete_each_student_exactly_once(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        students = [
            await make_student(s, status=E, verified_until=add_months(TODAY, -9)) for _ in range(6)
        ]
        await s.commit()
    files = [f for u in students for f in await write_photos(tmp_path, u)]

    results = await run_concurrently(
        run(committed_db, tmp_path, batch_size=2), run(committed_db, tmp_path, batch_size=2)
    )

    assert not [r for r in results if isinstance(r, BaseException)], results
    stats = [r for r in results if isinstance(r, dict)]
    assert sum(r["users"] for r in stats) == 6
    assert sum(r["files_deleted"] for r in stats) == 12
    assert sum(r["files_failed"] for r in stats) == 0
    assert all([await gone(committed_db, u) for u in students])
    assert not any(f.exists() for f in files)
    assert sum(row.details["users"] for row in await purge_rows(committed_db)) == 6


async def test_a_crash_halfway_is_finished_by_the_next_run(
    committed_db: CommittedDb, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with committed_db.session() as s:
        students = [
            await make_student(s, status=E, verified_until=add_months(TODAY, -9)) for _ in range(4)
        ]
        await s.commit()
    students.sort(key=lambda u: u.id)  # batches go in id order
    files = [f for u in students for f in await write_photos(tmp_path, u)]

    real_clear = personal_data_repo.clear_profiles
    calls = 0

    async def crash_on_second_batch(*args: Any, **kwargs: Any) -> int:
        nonlocal calls
        calls += 1
        if calls == 2:
            raise ConnectionResetError("worker killed")
        return await real_clear(*args, **kwargs)

    monkeypatch.setattr(personal_data_repo, "clear_profiles", crash_on_second_batch)
    with pytest.raises(ConnectionResetError):
        await run(committed_db, tmp_path, batch_size=2)
    states = [await gone(committed_db, u) for u in students]
    assert states == [True, True, False, False]  # batch 1 committed, batch 2 rolled back
    for u in students[2:]:
        row = await load(committed_db, u)
        # Its files went first; the paths are still there, so nothing is orphaned or lost.
        assert row.id_card_front_path == u.id_card_front_path

    monkeypatch.setattr(personal_data_repo, "clear_profiles", real_clear)
    stats = await run(committed_db, tmp_path, batch_size=2)

    assert stats["users"] == 2 and stats["files_failed"] == 0
    assert all([await gone(committed_db, u) for u in students])
    assert all([(await load(committed_db, u)).id_card_front_path is None for u in students])
    assert not any(f.exists() for f in files)
    assert sorted(row.details["users"] for row in await purge_rows(committed_db)) == [2, 2]


async def test_a_backlog_is_worked_through_in_batches_with_one_record_each(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        await s.execute(
            text(
                "INSERT INTO users (email, full_name, role, verification_status, verified_until) "
                "SELECT 'bulk.' || n || '@ahduni.edu.in', 'Bulk ' || n, 'student', 'EXPIRED', "
                ":ended FROM generate_series(1, 205) AS n"
            ),
            {"ended": add_months(TODAY, -10)},
        )
        await s.commit()

    stats = await run(committed_db, tmp_path, batch_size=100)

    assert stats["users"] == 205
    assert [row.details["users"] for row in await purge_rows(committed_db)] == [100, 100, 5]
    async with committed_db.session() as s:
        left = await s.scalar(
            select(func.count()).select_from(User).where(User.email.like("bulk.%"))
        )
    assert left == 0
    assert (await run(committed_db, tmp_path, batch_size=100))["users"] == 0
    assert len(await purge_rows(committed_db)) == 3  # nothing to do: no new record


async def test_a_second_run_changes_nothing_and_writes_no_record(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    async with committed_db.session() as s:
        student = await make_student(s, status=E, verified_until=add_months(TODAY, -7))
        staff = await make_staff(s)
        await add_audit_log(
            s,
            actor_id=staff.id,
            action=AuditAction.STAFF_ADDED,
            target_type=AuditTarget.USER,
            target_id=student.id,
            after={"email": student.email, "role": "view_only"},
        )
        await s.commit()
    first = await run(committed_db, tmp_path)
    snapshot = await load(committed_db, student)

    again = await run(committed_db, tmp_path)

    assert first["users"] == 1 and first["audit_rows"] == 1
    assert again == dict.fromkeys(first, 0)
    row = await load(committed_db, student)
    assert (row.email, row.verification_status, row.verified_until) == (
        snapshot.email,
        snapshot.verification_status,
        snapshot.verified_until,
    )
    assert len(await purge_rows(committed_db)) == 1


# --- #216: terms acceptance -----------------------------------------------------------------------


async def test_terms_acceptance_is_cleared_and_the_students_own_terms_rows_do_not_protect_them(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """The terms columns are personal data of the account (coordinator decision with #216), and a
    student's own TERMS_ACCEPTED row (actor = the student) is not acting as staff."""
    accepted = ist(add_months(TODAY, -14))
    async with committed_db.session() as s:
        student = await make_student(
            s,
            status=E,
            verified_until=add_months(TODAY, -8),
            terms_accepted_at=accepted,
            terms_version="2026-12",
        )
        await add_audit_log(
            s,
            actor_id=student.id,
            action=AuditAction.TERMS_ACCEPTED,
            target_type=AuditTarget.USER,
            target_id=student.id,
            before={"terms_version": None},
            after={"terms_version": "2026-12"},
        )
        await s.commit()

    stats = await run(committed_db, tmp_path)

    assert stats["users"] == 1
    row = await load(committed_db, student)
    assert await gone(committed_db, student)
    assert (row.terms_accepted_at, row.terms_version) == (None, None)
    async with committed_db.session() as s:
        page = await list_activity(s, action_types=[AuditAction.TERMS_ACCEPTED])
    [item] = page.items
    assert item.summary == f"{DELETED_USER} accepted the terms and conditions"
    assert item.details["after"] == {"terms_version": "2026-12"}


# --- Removed from staff: the clock starts at the removal ----------------------------------------


async def test_removing_a_staff_member_does_not_wipe_their_account_that_night(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """Staff are never deleted, so their sign-in dates can be years old by the time they are
    removed. They are a student "using the system" until that day: the 6 months start there."""
    ancient = datetime(2019, 1, 1, tzinfo=UTC)
    async with committed_db.session() as s:
        boss = await make_staff(s, role=Role.SUPER_ADMIN)
        helper = await make_staff(s, role=Role.ADMIN, created_at=ancient, last_sign_in_at=ancient)
        await s.commit()
    async with committed_db.session() as s:
        actor = await s.get_one(User, boss.id)
        await remove_staff(s, actor=actor, user_id=helper.id, super_admin_emails=[])
        await s.commit()
    assert (await load(committed_db, helper)).role == Role.STUDENT

    async with committed_db.session() as s:
        stats = await purge_expired_personal_data(s, today_ist(), storage_root=tmp_path)

    assert stats["users"] == 0
    assert not await gone(committed_db, helper)


async def test_a_removed_staff_member_is_deleted_six_months_after_the_removal(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    ancient = datetime(2019, 1, 1, tzinfo=UTC)
    async with committed_db.session() as s:
        boss = await make_staff(s)
        removed: dict[str, User] = {}
        for label, day in (
            ("last_month", add_months(TODAY, -1)),
            ("on_the_cutoff", CUTOFF),
            ("day_past", CUTOFF - timedelta(days=1)),
        ):
            removed[label] = await make_student(
                s, status=P, with_id_card=False, created_at=ancient, last_sign_in_at=ancient
            )
            s.add(
                AuditLog(
                    actor_id=boss.id,
                    action_type=AuditAction.STAFF_REMOVED,
                    target_type=AuditTarget.USER,
                    target_id=str(removed[label].id),
                    details={},
                    created_at=ist(day),
                )
            )
        # Another account's removal protects nobody else.
        bystander = await make_student(
            s, status=P, with_id_card=False, created_at=ancient, last_sign_in_at=ancient
        )
        await s.commit()

    assert (await run(committed_db, tmp_path))["users"] == 2
    assert not await gone(committed_db, removed["last_month"])
    assert not await gone(committed_db, removed["on_the_cutoff"])
    assert await gone(committed_db, removed["day_past"])
    assert await gone(committed_db, bystander)
