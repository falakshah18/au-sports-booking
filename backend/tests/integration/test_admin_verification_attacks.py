"""Attacks on #42 (corrections, end dates, stop access) and H16 (allow_reupload), kept as
regression tests: signed-out callers and missing CSRF tokens, roles, huge and odd values, IST
midnight, and two transactions racing on one student.
"""

import asyncio
import uuid
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import AppConfig
from app.core.errors import ApiError
from app.core.time import today_ist
from app.models import AuditLog, Booking, EmailOutbox, User
from app.models.enums import BookingStatus, Role, VerificationStatus
from app.services import admin_users as admin_users_service
from app.services import onboarding as onboarding_service
from app.services.admin_users import ACCESS_REVOKED_BOOKING_REASON
from tests import imaging
from tests.conftest import ClientAs, CommittedDb, FreezeTime, run_concurrently
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus


def _verification(user: User) -> str:
    return f"/api/v1/admin/users/{user.id}/verification"


def _status_url(user: User) -> str:
    return f"/api/v1/admin/users/{user.id}/status"


async def _audits(db: AsyncSession, student: User) -> list[AuditLog]:
    stmt = select(AuditLog).where(AuditLog.target_id == str(student.id))
    return list((await db.scalars(stmt)).all())


# --- who may call ------------------------------------------------------------------------------


async def test_signed_out_or_without_csrf_nothing_changes(
    db_session: AsyncSession,
    client_as: ClientAs,
    client: httpx.AsyncClient,
    test_config: AppConfig,
) -> None:
    await make_settings(db_session)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    origin = {"Origin": test_config.CORS_ORIGINS[0]}
    signed_in = client_as(admin)
    del signed_in.headers["X-CSRF-Token"]

    results = [
        await client.patch(_verification(student), json={"admission_year": 2025}, headers=origin),
        await signed_in.patch(_verification(student), json={"admission_year": 2025}),
        await client.patch(
            _status_url(student),
            json={"status": "REVOKED", "reason": "Left AU.", "allow_reupload": True},
            headers=origin,
        ),
        await signed_in.patch(
            _status_url(student), json={"status": "REVOKED", "reason": "Left the university."}
        ),
    ]

    assert [(r.status_code, r.json()["error_code"]) for r in results] == [
        (401, "UNAUTHENTICATED"),
        (403, "CSRF_FAILED"),
        (401, "UNAUTHENTICATED"),
        (403, "CSRF_FAILED"),
    ]
    await db_session.refresh(student)
    assert student.verification_status == S.APPROVED
    assert await _audits(db_session, student) == []


async def test_a_reception_admin_outside_id_approver_roles_cannot_correct_or_stop(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session, id_approver_roles=["super_admin"])
    reception = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    student = await make_student(db_session, status=S.APPROVED)

    correct = await client_as(reception).patch(
        _verification(student), json={"admission_year": 2025}
    )
    stop = await client_as(reception).patch(
        _status_url(student), json={"status": "REVOKED", "reason": "Left the university."}
    )

    assert (correct.status_code, correct.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert (stop.status_code, stop.json()["error_code"]) == (403, "FORBIDDEN_ROLE")


async def test_a_student_cannot_stop_another_students_access(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    caller = await make_student(db_session)
    student = await make_student(db_session, status=S.APPROVED)

    resp = await client_as(caller).patch(
        _status_url(student),
        json={"status": "REVOKED", "reason": "Left the university.", "allow_reupload": True},
    )

    assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")


# --- odd values --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "body",
    [
        {"program_id": 2**31},
        {"program_id": 2**63},
        {"program_id": 0},
        {"program_id": -1},
        {"admission_year": 2**40},
        {"admission_year": -(2**40)},
        {"admission_year": 0},
    ],
    ids=repr,
)
async def test_huge_zero_and_negative_ids_or_years_are_400_not_500(
    db_session: AsyncSession, client_as: ClientAs, body: dict[str, int]
) -> None:
    await make_settings(db_session)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)

    resp = await client_as(admin).patch(_verification(student), json=body)

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_ONBOARDING"


@pytest.mark.parametrize(
    "value", ["9999-12-31", "0001-01-01", "2027-02-30", "2027-13-01", "", 20270101], ids=repr
)
async def test_impossible_or_extreme_dates_are_refused_cleanly(
    db_session: AsyncSession, client_as: ClientAs, value: object
) -> None:
    await make_settings(db_session)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)

    resp = await client_as(admin).patch(_verification(student), json={"verified_until": value})

    assert resp.status_code in (400, 422), resp.text
    assert resp.json()["error_code"] in ("VERIFICATION_EXPIRY_REQUIRED", "VALIDATION_ERROR")


async def test_a_reason_of_300_characters_with_joiners_is_kept_exactly(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """The R1 rule is the reject rule: joiners inside the text stay (Gujarati, emoji)."""
    await make_settings(db_session)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED)
    reason = ("ક્\u200dષ " * 60)[:299] + "."  # a zero-width joiner inside each cluster
    assert len(reason) == 300

    resp = await client_as(admin).patch(
        _status_url(student), json={"status": "REVOKED", "reason": reason}
    )

    assert resp.status_code == 200, resp.text
    assert resp.json()["rejection"]["message"] == reason


# --- IST midnight ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("now", "until", "ok"),
    [
        # 11:59 PM IST on 11 Dec is 6:29 PM UTC: 11 Dec is still today.
        ("2026-12-11T23:59:00+05:30", "2026-12-11", True),
        # 12:00:30 AM IST on 12 Dec is still 11 Dec in UTC: 11 Dec is already past in IST.
        ("2026-12-12T00:00:30+05:30", "2026-12-11", False),
        ("2026-12-12T00:00:30+05:30", "2026-12-12", True),
    ],
)
async def test_today_is_the_ist_date_at_midnight(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    now: str,
    until: str,
    ok: bool,
) -> None:
    frozen_time(now)
    await make_settings(db_session)
    admin = await make_staff(db_session)
    student = await make_student(db_session, status=S.APPROVED, verified_until=date(2027, 6, 30))

    resp = await client_as(admin).patch(_verification(student), json={"verified_until": until})

    if ok:
        assert resp.status_code == 200, resp.text
        assert resp.json()["verification_status"] == "APPROVED"
    else:
        assert (resp.status_code, resp.json()["error_code"]) == (
            400,
            "VERIFICATION_EXPIRY_REQUIRED",
        )


async def test_the_graduation_year_bound_moves_with_the_ist_new_year(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    """At 12:00:30 AM IST on 1 Jan 2027 it is still 2026 in UTC; the bound is already 2037."""
    frozen_time("2027-01-01T00:00:30+05:30")
    await make_settings(db_session)
    admin = await make_staff(db_session)
    student = await make_student(db_session, admission_year=2026, graduation_year=2030)

    resp = await client_as(admin).patch(_verification(student), json={"graduation_year": 2037})

    assert resp.status_code == 200, resp.text
    assert resp.json()["graduation_year"] == 2037


# --- races -------------------------------------------------------------------------------------


async def _as(
    committed_db: CommittedDb, barrier: asyncio.Barrier, actor_id: uuid.UUID, action: Any
) -> Any:
    async with committed_db.session() as session:
        actor = await session.get(User, actor_id)
        assert actor is not None
        await barrier.wait()
        return await action(session, actor)


@pytest.mark.slow
async def test_stopping_access_racing_a_shorter_date_cancels_each_booking_once(
    committed_db: CommittedDb,
) -> None:
    async with committed_db.session() as session:
        await make_settings(session)
        first = await make_staff(session)
        second = await make_staff(session, role=Role.RECEPTION_ADMIN)
        student = await make_student(session, status=S.APPROVED, verified_until=date(2099, 1, 1))
        court = await make_venue(session)
        bookings = [
            await make_booking(session, student, court, datetime(2098, 6, day, 4, tzinfo=UTC))
            for day in (1, 2)
        ]
        await session.commit()
        student_id, first_id, second_id = student.id, first.id, second.id
    barrier = asyncio.Barrier(2)

    async def stop(session: AsyncSession, actor: User) -> Any:
        return await admin_users_service.reject_student(
            session, actor=actor, user_id=student_id, reason="Left the university."
        )

    async def shorten(session: AsyncSession, actor: User) -> Any:
        return await admin_users_service.update_verification(
            session, actor=actor, user_id=student_id, verified_until=today_ist()
        )

    results = await run_concurrently(
        _as(committed_db, barrier, first_id, stop),
        _as(committed_db, barrier, second_id, shorten),
    )

    losses = [r for r in results if isinstance(r, BaseException)]
    assert all(isinstance(e, ApiError) and e.status_code == 409 for e in losses), results
    async with committed_db.session() as session:
        row = await session.get(User, student_id)
        assert row is not None and row.verification_status == S.REVOKED
        assert row.allow_reupload is False
        rows = (
            await session.scalars(select(Booking).where(Booking.id.in_([b.id for b in bookings])))
        ).all()
        assert {r.status for r in rows} == {BookingStatus.CANCELLED_BY_ADMIN}
        # Each booking was cancelled by exactly one of the two, and emailed once.
        assert {r.cancellation_reason for r in rows} <= {
            ACCESS_REVOKED_BOOKING_REASON,
            "VERIFICATION_EXPIRED",
        }
        cancel_emails = await session.scalar(
            select(func.count()).where(
                EmailOutbox.to_email == row.email,
                EmailOutbox.template == "BOOKING_CANCELLED_BY_ADMIN",
            )
        )
        listed = sum(
            len(e.payload["bookings"])
            for e in (
                await session.scalars(
                    select(EmailOutbox).where(
                        EmailOutbox.to_email == row.email,
                        EmailOutbox.template == "BOOKING_CANCELLED_BY_ADMIN",
                    )
                )
            ).all()
        )
        assert cancel_emails in (1, 2)
        assert listed == len(bookings)


@pytest.mark.slow
async def test_a_rejection_without_new_photos_racing_an_upload_never_leaves_it_pending(
    committed_db: CommittedDb, tmp_path: Path
) -> None:
    """Whichever commits first, a committed "visit the sports office" rejection is never undone
    by an upload that read the student before it: the upload re-checks the locked row."""
    storage = tmp_path / "id-cards"
    storage.mkdir()
    async with committed_db.session() as session:
        await make_settings(session)
        admin = await make_staff(session)
        student = await make_student(session, status=S.PENDING)
        await session.commit()
        student_id, admin_id = student.id, admin.id
    barrier = asyncio.Barrier(2)

    async def reject(session: AsyncSession, actor: User) -> Any:
        return await admin_users_service.reject_student(
            session,
            actor=actor,
            user_id=student_id,
            reason="Please bring your ID card to the office.",
            allow_reupload=False,
        )

    async def upload() -> Any:
        async with committed_db.session() as session:
            me = await session.get(User, student_id)
            assert me is not None
            await barrier.wait()
            return await onboarding_service.submit_onboarding(
                session,
                me,
                storage_root=storage,
                program_id=me.program_id,
                admission_year=today_ist().year - 1,
                graduation_year=today_ist().year + 3,
                consent=True,
                terms_accepted=False,
                terms_version=None,
                front=imaging.encode((64, 64), "JPEG"),
                back=imaging.encode((64, 64), "PNG"),
            )

    results = await run_concurrently(_as(committed_db, barrier, admin_id, reject), upload())

    async with committed_db.session() as session:
        row = await session.get(User, student_id)
        assert row is not None
        assert row.verification_status == S.REVOKED
        assert row.allow_reupload is False
    upload_result = results[1]
    if isinstance(upload_result, BaseException):
        assert isinstance(upload_result, ApiError)
        assert upload_result.error_code == "INVALID_ONBOARDING"
        # The refused upload's files were deleted again.
        assert sorted(p for p in storage.rglob("*") if p.is_file()) == []
    else:
        # The upload committed first; the rejection then applied to its new photos.
        assert row.id_card_front_path is not None
