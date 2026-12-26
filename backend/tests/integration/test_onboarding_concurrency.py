"""Races on one student's row: double uploads, upload vs approve, two approvers (#35, #39).

Each transaction runs on its own committed connection (``committed_db``). The services are called
directly; the HTTP layer adds nothing to the locking.
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, today_ist
from app.models import AuditLog, EmailOutbox, User
from app.models.enums import AuditAction, VerificationStatus
from app.repositories import users as users_repo
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.services import admin_users as admin_users_service
from app.services.onboarding import accept_terms, submit_onboarding
from app.services.terms import TERMS_VERSION
from app.storage.id_cards import write_id_card
from tests import imaging
from tests.conftest import CommittedDb, run_concurrently
from tests.factories import make_settings, make_staff, make_student

pytestmark = [pytest.mark.db, pytest.mark.slow]

S = VerificationStatus
LOCK_WAIT_TIMEOUT_SECONDS = 20
POLL_SECONDS = 0.02


@pytest.fixture
def storage(tmp_path: Path) -> Path:
    root = tmp_path / "id-cards"
    root.mkdir()
    return root


def stored(root: Path) -> set[str]:
    return {p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file()}


async def _setup(
    committed_db: CommittedDb, storage: Path, **student_fields: Any
) -> tuple[uuid.UUID, uuid.UUID]:
    async with committed_db.session() as session:
        await make_settings(session, verification_validity_months=6)
        approver = await make_staff(session)
        # Students accepted the terms before sending photos (ADR-014).
        student_fields.setdefault("terms_accepted_at", now_utc())
        student = await make_student(session, **student_fields)
        await session.commit()
        return student.id, approver.id


async def _upload(committed_db: CommittedDb, storage: Path, student_id: uuid.UUID) -> User:
    async with committed_db.session() as session:
        user = await session.get(User, student_id)
        assert user is not None
        return await submit_onboarding(
            session,
            user,
            storage_root=storage,
            consent=True,
            front=imaging.encode((640, 480), "JPEG"),
            back=imaging.encode((640, 480), "PNG"),
        )


async def _approve(
    committed_db: CommittedDb,
    approver_id: uuid.UUID,
    student_id: uuid.UUID,
    *,
    seen_uploaded_at: datetime | None = None,
) -> object:
    async with committed_db.session() as session:
        actor = await session.get(User, approver_id)
        assert actor is not None
        return await admin_users_service.approve_student(
            session,
            actor=actor,
            user_id=student_id,
            expected_status=S.PENDING,
            expected_id_card_uploaded_at=seen_uploaded_at,
        )


def _barrier_before(
    monkeypatch: pytest.MonkeyPatch, name: str, parties: int
) -> Callable[..., Awaitable[Any]]:
    """Make ``users_repo.<name>`` wait until ``parties`` callers are about to take the lock."""
    barrier = asyncio.Barrier(parties)
    original = getattr(users_repo, name)

    async def wrapped(*args: Any, **kwargs: Any) -> Any:
        await barrier.wait()
        return await original(*args, **kwargs)

    monkeypatch.setattr(users_repo, name, wrapped)
    return wrapped


async def _wait_for_a_lock_wait(engine: AsyncEngine) -> None:
    query = text(
        "SELECT count(*) FROM pg_stat_activity "
        "WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    async with engine.connect() as conn:
        for _ in range(int(LOCK_WAIT_TIMEOUT_SECONDS / POLL_SECONDS)):
            # pg_stat_activity is read once per transaction and kept: refresh it each time, or a
            # wait that starts after the first poll is never seen (an upload now reaches the lock
            # on a new connection, after its read transaction ended, 25 Dec 2026).
            await conn.execute(text("SELECT pg_stat_clear_snapshot()"))
            if (await conn.execute(query)).scalar_one():
                return
            await asyncio.sleep(POLL_SECONDS)
    raise AssertionError("the second transaction never waited on the users row lock")


async def _row(engine: AsyncEngine, student_id: uuid.UUID) -> User:
    async with AsyncSession(engine, expire_on_commit=False) as session:
        user = await session.get(User, student_id)
        assert user is not None
        return user


async def _count(engine: AsyncEngine, model: type[Any], **where: Any) -> int:
    async with AsyncSession(engine) as session:
        stmt = select(func.count()).select_from(model)
        for column, value in where.items():
            stmt = stmt.where(getattr(model, column) == value)
        return (await session.execute(stmt)).scalar_one()


async def _accept(committed_db: CommittedDb, student_id: uuid.UUID) -> User:
    async with committed_db.session() as session:
        user = await session.get(User, student_id)
        assert user is not None
        return await accept_terms(
            session, user, version=TERMS_VERSION, privacy_version=BUILT_IN_PRIVACY_VERSION
        )


async def test_two_simultaneous_acceptances_record_one_acceptance_and_one_audit_row(
    committed_db: CommittedDb, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A double click (or a loop) on POST /me/terms: the row lock makes the second call see that
    nothing is owed, so the append-only audit log gets one row and the time is the first one."""
    student_id, _ = await _setup(
        committed_db, storage, status=S.PENDING, with_id_card=False, terms_accepted_at=None
    )
    _barrier_before(monkeypatch, "get_for_update", 2)

    results = await run_concurrently(
        _accept(committed_db, student_id), _accept(committed_db, student_id)
    )

    assert all(isinstance(r, User) for r in results), results
    row = await _row(committed_db.engine, student_id)
    assert (row.terms_version, row.verification_status) == (TERMS_VERSION, S.PENDING)
    assert (
        await _count(
            committed_db.engine,
            AuditLog,
            action_type=AuditAction.TERMS_ACCEPTED.value,
            target_id=str(student_id),
        )
        == 1
    )


async def test_a_double_submission_keeps_exactly_one_pair_of_photos(
    committed_db: CommittedDb, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    student_id, _ = await _setup(committed_db, storage, status=S.PENDING, with_id_card=False)
    _barrier_before(monkeypatch, "get_for_update", 2)

    results = await run_concurrently(
        _upload(committed_db, storage, student_id),
        _upload(committed_db, storage, student_id),
    )

    assert all(isinstance(r, User) for r in results), results
    row = await _row(committed_db.engine, student_id)
    assert row.verification_status == S.PENDING
    # The later commit replaced the earlier one's photos and deleted them: no orphans.
    assert stored(storage) == {row.id_card_front_path, row.id_card_back_path}


async def test_an_upload_waiting_on_an_approval_is_refused_and_cleans_up(
    committed_db: CommittedDb, storage: Path
) -> None:
    old = (write_id_card(b"old-front", storage), write_id_card(b"old-back", storage))
    student_id, approver_id = await _setup(
        committed_db,
        storage,
        status=S.PENDING,
        with_id_card=False,
        id_card_front_path=old[0],
        id_card_back_path=old[1],
        id_card_uploaded_at=now_utc(),
        id_card_consent_at=now_utc(),
        terms_accepted_at=now_utc(),
        terms_version=TERMS_VERSION,
    )

    async with committed_db.session() as approver_session:
        locked = await users_repo.get_student_for_no_key_update(approver_session, student_id)
        assert locked is not None
        upload = asyncio.create_task(_upload(committed_db, storage, student_id))
        await _wait_for_a_lock_wait(committed_db.engine)
        # The upload has written its two new files and now waits for the row.
        assert len(stored(storage)) == 4
        actor = await approver_session.get(User, approver_id)
        assert actor is not None
        settings = await make_settings(approver_session, verification_validity_months=6)
        await admin_users_service.approve_locked_student(
            approver_session, actor=actor, student=locked, settings=settings, today=today_ist()
        )
        await approver_session.commit()

    with pytest.raises(ApiError) as excinfo:
        await asyncio.wait_for(upload, LOCK_WAIT_TIMEOUT_SECONDS)

    assert (excinfo.value.status_code, excinfo.value.error_code) == (
        400,
        ErrorCode.INVALID_ONBOARDING,
    )
    row = await _row(committed_db.engine, student_id)
    assert row.verification_status == S.APPROVED
    assert (row.id_card_front_path, row.id_card_back_path) == old
    assert stored(storage) == set(old)  # the refused upload's files are gone


async def test_two_approvers_at_once_approve_exactly_once(
    committed_db: CommittedDb, storage: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    student_id, approver_id = await _setup(committed_db, storage, status=S.PENDING)
    async with committed_db.session() as session:
        second = await make_staff(session)
        await session.commit()
        second_id = second.id
    _barrier_before(monkeypatch, "get_student_for_no_key_update", 2)

    results = await run_concurrently(
        _approve(committed_db, approver_id, student_id),
        _approve(committed_db, second_id, student_id),
    )

    errors = [r for r in results if isinstance(r, BaseException)]
    assert len(errors) == 1, results
    assert isinstance(errors[0], ApiError)
    assert (errors[0].status_code, errors[0].error_code) == (
        409,
        ErrorCode.INVALID_STATUS_TRANSITION,
    )
    row = await _row(committed_db.engine, student_id)
    assert row.verification_status == S.APPROVED
    assert await _count(committed_db.engine, AuditLog, action_type=AuditAction.ID_APPROVED) == 1
    assert await _count(committed_db.engine, EmailOutbox, to_email=row.email) == 1


async def test_an_approval_is_refused_when_the_photos_changed_after_they_were_viewed(
    committed_db: CommittedDb, storage: Path
) -> None:
    student_id, approver_id = await _setup(committed_db, storage, status=S.PENDING)
    seen = await _row(committed_db.engine, student_id)
    await _upload(committed_db, storage, student_id)  # replaced after viewing

    with pytest.raises(ApiError) as excinfo:
        await _approve(
            committed_db, approver_id, student_id, seen_uploaded_at=seen.id_card_uploaded_at
        )

    assert (excinfo.value.status_code, excinfo.value.error_code) == (
        409,
        ErrorCode.ID_PHOTOS_CHANGED,
    )
    row = await _row(committed_db.engine, student_id)
    assert row.id_card_front_path != seen.id_card_front_path
    assert row.verification_status == S.PENDING
