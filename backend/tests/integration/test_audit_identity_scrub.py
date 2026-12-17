"""``anonymise_student_identity(uuid)`` and the append-only trigger it passes (G29, G36, #151).

The function is the only way to change ``audit_logs``: it reads the student's email and name from
``users`` itself (the caller passes only the id, so it cannot have arbitrary text removed), takes
them out of the audit rows about that student and sets the tombstone email. These tests run as
the test database's owner; ``test_db_privileges.py`` repeats the important ones as the app role.
"""

import json
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, User
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.models.user import tombstone_email
from app.repositories.audit_logs import add_audit_log
from tests.factories import make_booking, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

INSUFFICIENT_PRIVILEGE = "42501"


async def _anonymise(session: AsyncSession, user_id: uuid.UUID) -> int:
    result = await session.execute(text("SELECT anonymise_student_identity(:id)"), {"id": user_id})
    return int(result.scalar_one())


async def _sqlstate(session: AsyncSession, sql: str, params: dict[str, Any]) -> str | None:
    """Run ``sql`` in a savepoint; the SQLSTATE it failed with, else ``None``."""
    try:
        async with session.begin_nested():
            await session.execute(text(sql), params)
    except DBAPIError as exc:
        return str(getattr(exc.orig, "sqlstate", "unknown"))
    return None


async def _log(session: AsyncSession, target: User, **details: Any) -> AuditLog:
    return await add_audit_log(
        session,
        actor_id=None,
        action=AuditAction.VERIFICATION_UPDATED,
        target_type=AuditTarget.USER,
        target_id=target.id,
        **details,
    )


async def _details(session: AsyncSession, row: AuditLog) -> dict[str, Any]:
    await session.refresh(row)
    return row.details


async def test_it_removes_the_identity_from_every_shape_of_details(
    db_session: AsyncSession,
) -> None:
    student = await make_student(
        db_session, full_name="R. K. (Ravi) Sharma+", email="r.k+sharma@ahduni.edu.in"
    )
    deep: dict[str, Any] = {"v": "R. K. (Ravi) Sharma+"}
    for _ in range(80):  # deeper than any helper writes: the subtree is dropped, not kept
        deep = {"n": deep}
    row = await _log(
        db_session,
        student,
        after={
            "email": student.email,
            "Full_Name": "Old Name",
            "name": "x",
            "admission_year": 2024,
        },
        reason="Mail R.K+SHARMA@AHDUNI.EDU.IN or call r. k. (ravi) sharma+ today",
        lists=[["r.k+sharma@ahduni.edu.in", 7, None, True], {"student_email": "z"}],
        deep=deep,
    )

    assert await _anonymise(db_session, student.id) == 1

    details = await _details(db_session, row)
    assert details["after"] == {"admission_year": 2024}
    assert details["reason"] == "Mail [deleted] or call [deleted] today"
    assert details["lists"] == [["[deleted]", 7, None, True], {}]
    assert "sharma" not in json.dumps(details).lower()
    user = await db_session.get_one(User, student.id, populate_existing=True)
    assert (user.email, user.full_name) == (tombstone_email(student.id), None)


async def test_a_short_name_is_only_removed_as_a_whole_word(db_session: AsyncSession) -> None:
    student = await make_student(db_session, full_name="Al")
    row = await _log(db_session, student, reason="Al said it is all fine, al.")

    await _anonymise(db_session, student.id)

    reason = (await _details(db_session, row))["reason"]
    assert reason == "[deleted] said it is all fine, [deleted]."


@pytest.mark.parametrize(
    "name",
    [
        "રિયા શાહ",  # Gujarati: combining vowel signs between letters
        "प्रिया वर्मा",  # Hindi: a virama joins letters
        "Zoë O'Brien-Smith",
        "50% [admin] \\ x*",  # backslash, brackets, star: literal, never a pattern
        "Ana 🏸",
    ],
)
async def test_names_in_any_script_or_with_pattern_characters_are_removed_literally(
    db_session: AsyncSession, name: str
) -> None:
    student = await make_student(db_session, full_name=name)
    row = await _log(db_session, student, reason=f"({name}) asked; {name}!", other="50% x")

    await _anonymise(db_session, student.id)

    assert await _details(db_session, row) == {
        "reason": "([deleted]) asked; [deleted]!",
        "other": "50% x",
    }


async def test_only_rows_about_the_student_or_quoting_their_email_change(
    db_session: AsyncSession,
) -> None:
    student = await make_student(db_session, full_name="Meera Iyer")
    other = await make_student(db_session, full_name="Meera Iyer")  # same name, other person
    court = await make_venue(db_session)
    start = datetime(2026, 3, 2, 10, 0, tzinfo=UTC)
    booking = await make_booking(db_session, student, court, start)
    theirs = await _log(db_session, student, reason="Meera Iyer")
    on_booking = await add_audit_log(
        db_session,
        actor_id=None,
        action=AuditAction.BOOKING_CANCELLED_BY_STAFF,
        target_type=AuditTarget.BOOKING,
        target_id=booking.id,
        reason="Meera Iyer did not come",
    )
    quoting = await _log(db_session, other, reason=f"duplicate of {student.email}; Meera Iyer")
    namesake = await _log(db_session, other, reason="Meera Iyer", name="Meera Iyer")

    assert await _anonymise(db_session, student.id) == 3

    assert (await _details(db_session, theirs))["reason"] == "[deleted]"
    assert (await _details(db_session, on_booking))["reason"] == "[deleted] did not come"
    assert (await _details(db_session, quoting))["reason"] == "duplicate of [deleted]; [deleted]"
    assert await _details(db_session, namesake) == {"reason": "Meera Iyer", "name": "Meera Iyer"}


async def test_it_refuses_staff_unknown_ids_and_rows_already_anonymised(
    db_session: AsyncSession,
) -> None:
    staff = await make_staff(db_session)
    student = await make_student(db_session)
    await _anonymise(db_session, student.id)
    call = "SELECT anonymise_student_identity(:id)"

    for user_id in (staff.id, uuid.uuid4(), student.id):
        assert await _sqlstate(db_session, call, {"id": user_id}) == INSUFFICIENT_PRIVILEGE
    kept = await db_session.get_one(User, staff.id, populate_existing=True)
    assert kept.email == staff.email and kept.role == Role.SUPER_ADMIN


async def test_with_nothing_to_scrub_it_still_sets_the_tombstone(db_session: AsyncSession) -> None:
    student = await make_student(db_session, status=VerificationStatus.EXPIRED)

    assert await _anonymise(db_session, student.id) == 0

    user = await db_session.get_one(User, student.id, populate_existing=True)
    assert user.email == tombstone_email(student.id)


# --- The trigger: still append-only for everything else ----------------------------------------


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE audit_logs SET details = '{}' WHERE id = :id",
        "DELETE FROM audit_logs WHERE id = :id",
        # Even the table owner with the switch on may change details only, and never delete.
        "SET LOCAL au_sports.audit_scrub = 'on'; "
        "UPDATE audit_logs SET action_type = 'X' WHERE id = :id",
        "SET LOCAL au_sports.audit_scrub = 'on'; "
        "UPDATE audit_logs SET target_id = 'x', details = '{}' WHERE id = :id",
        "SET LOCAL au_sports.audit_scrub = 'on'; DELETE FROM audit_logs WHERE id = :id",
        "SET LOCAL au_sports.audit_scrub = 'yes'; "
        "UPDATE audit_logs SET details = '{}' WHERE id = :id",
    ],
)
async def test_the_trigger_still_rejects_every_other_change(
    db_session: AsyncSession, sql: str
) -> None:
    student = await make_student(db_session)
    row = await _log(db_session, student, reason="keep me")
    statements = [part.strip() for part in sql.split(";")]

    try:
        async with db_session.begin_nested():
            for statement in statements:
                await db_session.execute(text(statement), {"id": row.id})
    except DBAPIError as exc:
        state = getattr(exc.orig, "sqlstate", None)
    else:
        state = None

    assert state == INSUFFICIENT_PRIVILEGE
    assert (await _details(db_session, row))["reason"] == "keep me"


async def test_the_switch_is_off_again_after_the_function(db_session: AsyncSession) -> None:
    student = await make_student(db_session)
    other = await make_student(db_session)
    row = await _log(db_session, other, reason="keep me")
    await _anonymise(db_session, student.id)

    setting = await db_session.scalar(
        text("SELECT coalesce(current_setting('au_sports.audit_scrub', true), '')")
    )
    state = await _sqlstate(
        db_session, "UPDATE audit_logs SET details = '{}' WHERE id = :id", {"id": row.id}
    )

    assert setting in {"", "off"}
    assert state == INSUFFICIENT_PRIVILEGE
