"""An Admin manages Admins only (sports office decision of 14 Dec 2026, migration 0025).

Admins hold ``MANAGE_STAFF``, but anything that grants Super admin or touches a Super admin row is
``403 FORBIDDEN_ROLE`` for them, and every refusal leaves ``users`` and ``audit_logs`` untouched.
The role is re-read under the locks, so a demotion between the route guard and the write counts.
"""

import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import AuditLog, User
from app.models.enums import AuditAction, Role, VerificationStatus
from app.services.staff import ADMIN_SCOPE_MESSAGE
from tests.conftest import ClientAs
from tests.factories import make_settings, make_staff, make_student

pytestmark = pytest.mark.db

STAFF_PATH = "/api/v1/admin/staff"
S = VerificationStatus
SCOPE_403 = {"error_code": "FORBIDDEN_ROLE", "message": ADMIN_SCOPE_MESSAGE}


def _url(user: User | uuid.UUID) -> str:
    return f"{STAFF_PATH}/{user.id if isinstance(user, User) else user}"


async def _audit_count(db: AsyncSession) -> int:
    return (await db.scalar(select(func.count()).select_from(AuditLog))) or 0


async def _role(db: AsyncSession, user: User) -> tuple[Role, VerificationStatus] | None:
    stmt = select(User.role, User.verification_status).where(User.id == user.id)
    row = (await db.execute(stmt)).one_or_none()
    return None if row is None else (row.role, row.verification_status)


async def _user_count(db: AsyncSession, email: str) -> int:
    stmt = select(func.count()).select_from(User).where(User.email == email)
    return (await db.scalar(stmt)) or 0


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.fixture
async def super_admin(db_session: AsyncSession) -> User:
    return await make_staff(db_session, role=Role.SUPER_ADMIN, full_name="Sonia Mehta")


@pytest.fixture
async def admin(db_session: AsyncSession, super_admin: User) -> User:
    return await make_staff(db_session, role=Role.ADMIN, full_name="Ravi Kumar")


# --- What an Admin may do -------------------------------------------------------------------


async def test_an_admin_lists_every_staff_member_including_super_admins(
    db_session: AsyncSession, client_as: ClientAs, super_admin: User, admin: User
) -> None:
    resp = await client_as(admin).get(STAFF_PATH)

    assert resp.status_code == 200, resp.text
    items = {item["id"]: item for item in resp.json()["items"]}
    assert items[str(super_admin.id)]["role"] == "super_admin"
    assert items[str(admin.id)]["is_self"] is True


async def test_an_admin_adds_promotes_and_removes_admins(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    other = await make_staff(db_session, role=Role.ADMIN)
    student = await make_student(db_session)
    client = client_as(admin)

    invited = await client.post(STAFF_PATH, json={"email": "new.admin@ahduni.edu.in"})
    explicit = await client.post(STAFF_PATH, json={"email": "two@ahduni.edu.in", "role": "admin"})
    promoted = await client.post(STAFF_PATH, json={"email": student.email, "role": "admin"})
    same_role = await client.patch(_url(other), json={"role": "admin"})
    removed = await client.delete(_url(other))

    assert [r.status_code for r in (invited, explicit, promoted)] == [201, 201, 201]
    assert {r.json()["role"] for r in (invited, explicit, promoted)} == {"admin"}
    assert same_role.status_code == 200
    assert removed.status_code == 204
    assert await _role(db_session, student) == (Role.ADMIN, S.APPROVED)
    assert await _role(db_session, other) == (Role.STUDENT, S.PENDING)
    actions = sorted((await db_session.scalars(select(AuditLog.action_type))).all())
    assert actions == ["STAFF_ADDED", "STAFF_ADDED", "STAFF_ADDED", "STAFF_REMOVED"]
    actors = set((await db_session.scalars(select(AuditLog.actor_id))).all())
    assert actors == {admin.id}
    # Security review (19 Dec 2026): the Activity log must show the role the actor really had,
    # never "Super admin" for an Admin's change (the role was hard-coded before ADR-014).
    roles = set((await db_session.scalars(select(AuditLog.actor_role))).all())
    assert roles == {Role.ADMIN}


async def test_an_admins_role_change_and_self_removal_are_audited_as_an_admin(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    other = await make_staff(db_session, role=Role.ADMIN, signed_in=False)
    client = client_as(admin)
    removed_other = await client.delete(_url(other))
    removed_self = await client.delete(_url(admin))

    assert (removed_other.status_code, removed_self.status_code) == (204, 204)
    rows = (await db_session.execute(select(AuditLog.action_type, AuditLog.actor_role))).all()
    assert rows
    assert {row.actor_role for row in rows} == {Role.ADMIN}


async def test_a_super_admin_demoting_themself_is_still_audited_as_a_super_admin(
    db_session: AsyncSession, client_as: ClientAs, super_admin: User
) -> None:
    await make_staff(db_session, role=Role.SUPER_ADMIN)  # signed in, so one remains
    resp = await client_as(super_admin).patch(_url(super_admin), json={"role": "admin"})

    assert resp.status_code == 200, resp.text
    row = (await db_session.execute(select(AuditLog.action_type, AuditLog.actor_role))).one()
    assert (row.action_type, row.actor_role) == (AuditAction.STAFF_ROLE_CHANGED, Role.SUPER_ADMIN)


async def test_an_admin_may_remove_themselves(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    client = client_as(admin)

    resp = await client.delete(_url(admin))
    after = await client.get(STAFF_PATH)

    assert resp.status_code == 204
    assert (after.status_code, after.json()["error_code"]) == (403, "FORBIDDEN")
    assert await _role(db_session, admin) == (Role.STUDENT, S.PENDING)


# --- Escalation attempts ----------------------------------------------------------------------


async def test_an_admin_cannot_invite_a_super_admin(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    email = "sneaky.sa@ahduni.edu.in"

    resp = await client_as(admin).post(STAFF_PATH, json={"email": email, "role": "super_admin"})

    assert (resp.status_code, resp.json()) == (403, SCOPE_403)
    assert await _user_count(db_session, email) == 0
    assert await _audit_count(db_session) == 0


async def test_an_admin_cannot_promote_a_student_or_themselves_to_super_admin(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    student = await make_student(db_session)
    client = client_as(admin)

    attempts = [
        await client.post(STAFF_PATH, json={"email": student.email, "role": "super_admin"}),
        await client.post(STAFF_PATH, json={"email": admin.email, "role": "super_admin"}),
        await client.patch(_url(admin), json={"role": "super_admin"}),
    ]

    for resp in attempts:
        assert (resp.status_code, resp.json()) == (403, SCOPE_403), resp.text
    assert await _role(db_session, student) == (Role.STUDENT, S.APPROVED)
    assert await _role(db_session, admin) == (Role.ADMIN, S.APPROVED)
    me = (await client.get("/api/v1/me")).json()
    assert me["role"] == "admin" and "manage_setup" not in me["permissions"]
    assert await _audit_count(db_session) == 0


async def test_an_admin_cannot_make_another_admin_a_super_admin(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    accomplice = await make_staff(db_session, role=Role.ADMIN)

    resp = await client_as(admin).patch(_url(accomplice), json={"role": "super_admin"})

    assert (resp.status_code, resp.json()) == (403, SCOPE_403)
    assert await _role(db_session, accomplice) == (Role.ADMIN, S.APPROVED)
    assert await _audit_count(db_session) == 0


@pytest.mark.parametrize("signed_in", [True, False])
async def test_an_admin_cannot_demote_or_remove_a_super_admin(
    db_session: AsyncSession, client_as: ClientAs, admin: User, signed_in: bool
) -> None:
    # A second signed-in Super admin exists, so "last Super admin" never decides it.
    await make_staff(db_session, role=Role.SUPER_ADMIN)
    victim = await make_staff(db_session, role=Role.SUPER_ADMIN, signed_in=signed_in)
    client = client_as(admin)

    attempts = [
        await client.patch(_url(victim), json={"role": "admin"}),
        await client.patch(_url(victim), json={"role": "super_admin"}),  # even a no-op
        await client.delete(_url(victim)),
    ]

    for resp in attempts:
        assert (resp.status_code, resp.json()) == (403, SCOPE_403), resp.text
    assert await _role(db_session, victim) == (Role.SUPER_ADMIN, S.APPROVED)
    assert await _audit_count(db_session) == 0


async def test_the_last_super_admin_is_out_of_an_admins_reach_with_the_scope_error(
    db_session: AsyncSession, client_as: ClientAs, super_admin: User, admin: User
) -> None:
    # The scope check comes before the last-Super-admin rule: an Admin learns nothing about it.
    client = client_as(admin)

    for resp in (
        await client.patch(_url(super_admin), json={"role": "admin"}),
        await client.delete(_url(super_admin)),
    ):
        assert (resp.status_code, resp.json()) == (403, SCOPE_403)
    assert await _role(db_session, super_admin) == (Role.SUPER_ADMIN, S.APPROVED)


async def test_unknown_or_student_targets_are_still_404_for_an_admin(
    db_session: AsyncSession, client_as: ClientAs, admin: User
) -> None:
    student = await make_student(db_session)
    client = client_as(admin)

    for target in (student.id, uuid.uuid4()):
        for resp in (
            await client.patch(_url(target), json={"role": "super_admin"}),
            await client.delete(_url(target)),
        ):
            assert (resp.status_code, resp.json()["error_code"]) == (404, "NOT_FOUND")
    assert await _role(db_session, student) == (Role.STUDENT, S.APPROVED)


@pytest.mark.parametrize("role", ["reception_admin", "view_only", "SUPER_ADMIN", "student"])
async def test_retired_or_unknown_roles_are_validation_errors(
    db_session: AsyncSession, client_as: ClientAs, admin: User, role: str
) -> None:
    other = await make_staff(db_session, role=Role.ADMIN)
    client = client_as(admin)

    add = await client.post(STAFF_PATH, json={"email": "x.y@ahduni.edu.in", "role": role})
    change = await client.patch(_url(other), json={"role": role})

    for resp in (add, change):
        assert (resp.status_code, resp.json()["error_code"]) == (422, "VALIDATION_ERROR")
    assert await _user_count(db_session, "x.y@ahduni.edu.in") == 0
    assert await _role(db_session, other) == (Role.ADMIN, S.APPROVED)


# --- A Super admin is unrestricted ------------------------------------------------------------


async def test_a_super_admin_grants_and_removes_either_role(
    db_session: AsyncSession, client_as: ClientAs, super_admin: User, admin: User
) -> None:
    client = client_as(super_admin)

    promoted = await client.patch(_url(admin), json={"role": "super_admin"})
    demoted = await client.patch(_url(admin), json={"role": "admin"})
    added = await client.post(
        STAFF_PATH, json={"email": "new.sa@ahduni.edu.in", "role": "super_admin"}
    )
    removed = await client.delete(f"{STAFF_PATH}/{added.json()['id']}")

    assert [r.status_code for r in (promoted, demoted, added, removed)] == [200, 200, 201, 204]
    assert await _role(db_session, admin) == (Role.ADMIN, S.APPROVED)
    changes = (
        await db_session.scalars(
            select(AuditLog).where(AuditLog.action_type == AuditAction.STAFF_ROLE_CHANGED)
        )
    ).all()
    assert len(changes) == 2


# --- The role is re-read under the locks ----------------------------------------------------


async def test_an_admin_demoted_to_student_mid_session_is_refused_on_the_next_request(
    db_session: AsyncSession, client_as: ClientAs, super_admin: User, admin: User
) -> None:
    client = client_as(admin)
    assert (await client.get(STAFF_PATH)).status_code == 200

    assert (await client_as(super_admin).delete(_url(admin))).status_code == 204
    audits_before = await _audit_count(db_session)

    attempts = [
        await client.get(STAFF_PATH),
        await client.post(STAFF_PATH, json={"email": "late@ahduni.edu.in"}),
    ]

    for resp in attempts:
        assert (resp.status_code, resp.json()["error_code"]) == (403, "FORBIDDEN")
    assert await _user_count(db_session, "late@ahduni.edu.in") == 0
    assert await _audit_count(db_session) == audits_before


async def test_a_super_admin_demoted_to_admin_loses_the_super_admin_powers_at_once(
    db_session: AsyncSession, client_as: ClientAs, super_admin: User
) -> None:
    other = await make_staff(db_session, role=Role.SUPER_ADMIN)
    client = client_as(other)
    assert (
        await client_as(super_admin).patch(_url(other), json={"role": "admin"})
    ).status_code == 200

    attempts = [
        await client.patch(_url(other), json={"role": "super_admin"}),
        await client.patch(_url(super_admin), json={"role": "admin"}),
        await client.delete(_url(super_admin)),
        await client.post(STAFF_PATH, json={"email": "x.sa@ahduni.edu.in", "role": "super_admin"}),
    ]

    for resp in attempts:
        assert (resp.status_code, resp.json()) == (403, SCOPE_403), resp.text
    assert await _role(db_session, super_admin) == (Role.SUPER_ADMIN, S.APPROVED)
    assert await _role(db_session, other) == (Role.ADMIN, S.APPROVED)
