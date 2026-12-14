"""``audit_logs.actor_role`` (#146, decision G32): the actor's role at the time of the action.

Every new row stores the role the actor acted with; the Activity log shows it and falls back to
the actor's current role only for rows from before migration 0021 (``actor_role`` NULL). These
tests go through the real endpoints where a role could be read too late (a Super admin who
demotes or removes themself), check the table's own rules, and attack the Activity log with
values the code does not know.
"""

import uuid
from datetime import date, datetime

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.time import IST
from app.models import AuditLog, User
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.repositories.audit_logs import add_audit_log
from app.services.audit import record_audit
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_settings, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

AUDIT_PATH = "/api/v1/admin/audit-logs"
STAFF_PATH = "/api/v1/admin/staff"
BLOCKS_PATH = "/api/v1/admin/blocks"
CHECK_VIOLATION = "23514"
INSUFFICIENT_PRIVILEGE = "42501"


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


async def _rows(db: AsyncSession, action: AuditAction) -> list[AuditLog]:
    stmt = (
        select(AuditLog)
        .where(AuditLog.action_type == action.value)
        .order_by(AuditLog.created_at, AuditLog.id)
        .execution_options(populate_existing=True)
    )
    return list((await db.scalars(stmt)).all())


async def _sqlstate(db: AsyncSession, sql: str, params: dict[str, object]) -> str | None:
    try:
        async with db.begin_nested():
            await db.execute(text(sql), params)
    except DBAPIError as exc:
        return str(getattr(exc.orig, "sqlstate", "unknown"))
    return None


# --- The role is read before the action changes it -------------------------------------------


async def test_a_super_admin_who_demotes_themself_is_logged_as_a_super_admin(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    first = await make_staff(db_session, role=Role.SUPER_ADMIN, full_name="Sonia Mehta")
    second = await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(first).patch(f"{STAFF_PATH}/{first.id}", json={"role": "view_only"})
    assert resp.status_code == 200, resp.text

    (row,) = await _rows(db_session, AuditAction.STAFF_ROLE_CHANGED)
    assert (row.actor_id, row.actor_role) == (first.id, "super_admin")
    item = (await client_as(second).get(AUDIT_PATH)).json()["items"][0]
    assert (item["actor_role"], item["action_type"]) == ("super_admin", "STAFF_ROLE_CHANGED")


async def test_a_super_admin_who_removes_themself_is_logged_as_a_super_admin(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    first = await make_staff(db_session, role=Role.SUPER_ADMIN)
    await make_staff(db_session, role=Role.SUPER_ADMIN)

    resp = await client_as(first).delete(f"{STAFF_PATH}/{first.id}")
    assert resp.status_code in (200, 204), resp.text

    (row,) = await _rows(db_session, AuditAction.STAFF_REMOVED)
    assert (row.actor_id, row.actor_role) == (first.id, "super_admin")


async def test_demoting_someone_else_stores_the_actors_role_not_the_targets(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    other = await make_staff(db_session, role=Role.RECEPTION_ADMIN)

    resp = await client_as(admin).patch(f"{STAFF_PATH}/{other.id}", json={"role": "view_only"})
    assert resp.status_code == 200, resp.text

    (row,) = await _rows(db_session, AuditAction.STAFF_ROLE_CHANGED)
    assert row.actor_role == "super_admin"
    assert row.details["after"] == {"role": "view_only"}


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN])
async def test_block_create_edit_and_delete_record_the_acting_role(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, role: Role
) -> None:
    """#146's own scope: block entries say which kind of admin made them."""
    frozen_time("2026-12-14T07:00:00+05:30")
    staff = await make_staff(db_session, role=role)
    court = await make_venue(db_session)
    client = client_as(staff)
    created = await client.post(
        BLOCKS_PATH,
        json={
            "venue_ids": [court.id],
            "start_time": "16:00",
            "end_time": "17:30",
            "reason": "Team training",
            "dates": [date(2026, 12, 15).isoformat()],
        },
    )
    assert created.status_code in (200, 201), created.text
    block_id = (
        await db_session.scalars(text("SELECT id FROM admin_blocks ORDER BY block_date LIMIT 1"))
    ).one()
    edited = await client.patch(
        f"{BLOCKS_PATH}/{block_id}", json={"reason": "Inter-college match", "confirm": True}
    )
    assert edited.status_code == 200, edited.text
    deleted = await client.delete(f"{BLOCKS_PATH}/{block_id}")
    assert deleted.status_code == 200, deleted.text

    actions = (AuditAction.BLOCK_CREATED, AuditAction.BLOCK_UPDATED, AuditAction.BLOCK_DELETED)
    rows = [row for action in actions for row in await _rows(db_session, action)]
    assert [row.actor_role for row in rows] == [role.value] * 3


async def test_a_promoted_actor_keeps_the_role_they_had(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    later_admin = await make_staff(db_session, role=Role.RECEPTION_ADMIN, full_name="Ravi Kumar")
    await record_audit(
        db_session,
        actor=later_admin,
        action=AuditAction.BOOKING_NO_SHOW,
        target_type=AuditTarget.BOOKING,
        target_id=uuid.uuid4(),
    )
    later_admin.role = Role.SUPER_ADMIN
    await db_session.flush()

    item = (await client_as(admin).get(AUDIT_PATH)).json()["items"][0]
    assert item["actor_role"] == "reception_admin"


async def test_a_student_actor_is_stored_as_a_student(db_session: AsyncSession) -> None:
    student = await make_student(db_session)
    row = await record_audit(
        db_session,
        actor=student,
        action=AuditAction.TERMS_ACCEPTED,
        target_type=AuditTarget.USER,
        target_id=student.id,
    )
    assert row.actor_role == "student"


# --- The table's rules ---------------------------------------------------------------------


async def test_add_audit_log_refuses_a_role_without_an_actor(db_session: AsyncSession) -> None:
    with pytest.raises(ValueError, match="actor_role"):
        await add_audit_log(
            db_session,
            actor_id=None,
            actor_role=Role.SUPER_ADMIN,
            action=AuditAction.STAFF_BOOTSTRAPPED,
            target_type=AuditTarget.USER,
            target_id=uuid.uuid4(),
        )


async def test_add_audit_log_refuses_a_value_that_is_not_a_role(
    db_session: AsyncSession,
) -> None:
    staff = await make_staff(db_session)
    with pytest.raises(ValueError):
        await add_audit_log(
            db_session,
            actor_id=staff.id,
            actor_role="coach",  # type: ignore[arg-type]
            action=AuditAction.SPORT_CREATED,
            target_type=AuditTarget.SPORT,
            target_id=1,
        )


async def test_the_database_refuses_a_role_on_a_system_row(db_session: AsyncSession) -> None:
    """A system action (no actor) never has a role, even written past the repository."""
    sql = (
        "INSERT INTO audit_logs (actor_id, actor_role, action_type, target_type, target_id) "
        "VALUES (NULL, 'super_admin', 'STAFF_BOOTSTRAPPED', 'user', :target)"
    )
    assert await _sqlstate(db_session, sql, {"target": str(uuid.uuid4())}) == CHECK_VIOLATION


async def test_the_database_accepts_an_actor_without_a_role_like_older_rows(
    db_session: AsyncSession,
) -> None:
    staff = await make_staff(db_session)
    sql = (
        "INSERT INTO audit_logs (actor_id, action_type, target_type, target_id) "
        "VALUES (:actor, 'SPORT_CREATED', 'sport', '1')"
    )
    assert await _sqlstate(db_session, sql, {"actor": staff.id}) is None


async def test_the_role_cannot_be_rewritten_even_through_the_scrub_exception(
    db_session: AsyncSession,
) -> None:
    """The trigger's #151 exception lets the owner change ``details`` alone: never the role."""
    staff = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    row = await record_audit(
        db_session,
        actor=staff,
        action=AuditAction.SPORT_CREATED,
        target_type=AuditTarget.SPORT,
        target_id=1,
    )
    await db_session.execute(text("SELECT set_config('au_sports.audit_scrub', 'on', true)"))
    try:
        for sql in (
            "UPDATE audit_logs SET actor_role = 'super_admin' WHERE id = :id",
            "UPDATE audit_logs SET actor_role = NULL WHERE id = :id",
            "UPDATE audit_logs SET actor_role = 'super_admin', details = '{}' WHERE id = :id",
        ):
            assert await _sqlstate(db_session, sql, {"id": row.id}) == INSUFFICIENT_PRIVILEGE, sql
    finally:
        await db_session.execute(text("SELECT set_config('au_sports.audit_scrub', 'off', true)"))


async def test_the_identity_scrub_keeps_the_actor_role(db_session: AsyncSession) -> None:
    """#218's SECURITY DEFINER scrub still works on rows with a role, and leaves the role alone."""
    staff = await make_staff(db_session, role=Role.RECEPTION_ADMIN)
    student = await make_student(
        db_session,
        email="riya.shah@ahduni.edu.in",
        full_name="Riya Shah",
        status=VerificationStatus.EXPIRED,
    )
    row = await record_audit(
        db_session,
        actor=staff,
        action=AuditAction.VERIFICATION_UPDATED,
        target_type=AuditTarget.USER,
        target_id=student.id,
        extra={"reason": "Riya Shah asked by mail from riya.shah@ahduni.edu.in"},
    )

    changed = await db_session.scalar(
        text("SELECT anonymise_student_identity(:id)"), {"id": student.id}
    )

    assert changed == 1
    await db_session.refresh(row)
    assert row.actor_role == "reception_admin"
    assert row.details["reason"] == "[deleted] asked by mail from [deleted]"


# --- The Activity log never fails on what it reads -------------------------------------------


async def test_an_unknown_stored_role_falls_back_to_the_current_role(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """Like action and target types, a role this code no longer knows still loads (no 500)."""
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    await db_session.execute(
        text(
            "INSERT INTO audit_logs (actor_id, actor_role, action_type, target_type, target_id, "
            "created_at) VALUES (:actor, 'coach', 'SPORT_CREATED', 'sport', '1', :at)"
        ),
        {"actor": admin.id, "at": datetime(2026, 12, 11, 16, 0, tzinfo=IST)},
    )

    resp = await client_as(admin).get(AUDIT_PATH)

    assert resp.status_code == 200, resp.text
    assert resp.json()["items"][0]["actor_role"] == "super_admin"


async def test_an_actor_who_never_signed_in_still_shows_their_stored_role(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    """``actor_name``/``actor_email`` come from the live row; the stored role does not need it."""
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN)
    gone: User = await make_staff(db_session, role=Role.VIEW_ONLY, signed_in=False)
    await record_audit(
        db_session,
        actor=gone,
        action=AuditAction.SPORT_CREATED,
        target_type=AuditTarget.SPORT,
        target_id=1,
    )

    item = (await client_as(admin).get(AUDIT_PATH)).json()["items"][0]
    assert (item["actor_id"], item["actor_role"]) == (str(gone.id), "view_only")
