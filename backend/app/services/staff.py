"""Staff & roles management: list, add by AU email, change role, remove (#68).

Two staff roles since the sports office's decision of 14 Dec 2026, and both hold ``MANAGE_STAFF``.
A Super admin may add, change and remove anyone on the list. An Admin may only add Admins, change
an Admin's role to Admin and remove Admins: granting the Super admin role, or changing or removing
a Super admin, is ``403 FORBIDDEN_ROLE`` (``ADMIN_SCOPE_MESSAGE``). Otherwise an Admin could make
themselves, or anyone, a Super admin and reach the Booking rules. The scope is checked against the
caller's role as re-read under the locks, never the role the request started with, so an actor
demoted mid-request is held to their new role.
"""

import uuid
from collections.abc import Collection, Sequence
from typing import Final

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.accounts import AU_EMAIL_DOMAIN, is_au_account, is_au_email
from app.auth.permissions import (
    FORBIDDEN_MESSAGE,
    FORBIDDEN_ROLE_MESSAGE,
    ROLE_PERMISSIONS,
    Permission,
)
from app.core.errors import ApiError, ErrorCode
from app.core.time import now_utc, to_ist
from app.db.errors import map_integrity_error
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.models.user import User, normalize_email
from app.repositories import bookings as bookings_repo
from app.repositories import users as users_repo
from app.schemas.staff import StaffList, StaffMember, StaffRole
from app.services.audit import record_audit
from app.services.bookings import cancel_student_bookings
from app.services.notifications import CancellationCause, enqueue_booking_cancelled
from app.services.verification import set_verified_until

__all__ = [
    "ADMIN_SCOPE_MESSAGE",
    "ALREADY_STAFF_MESSAGE",
    "DOMAIN_RESTRICTED_STAFF_MESSAGE",
    "LAST_SUPER_ADMIN_MESSAGE",
    "NOT_FOUND_MESSAGE",
    "PERSONAL_ACCOUNT_ROLE_MESSAGE",
    "STAFF_REMOVED_BOOKING_REASON",
    "add_staff",
    "build_staff_member",
    "change_staff_role",
    "list_staff",
    "remove_staff",
    "signed_in_super_admin_count",
]

DOMAIN_RESTRICTED_STAFF_MESSAGE: Final = "Only @ahduni.edu.in accounts can be added as staff."
PERSONAL_ACCOUNT_ROLE_MESSAGE: Final = "Only @ahduni.edu.in accounts can be Admins."
ALREADY_STAFF_MESSAGE: Final = "This person is already on the staff list."
NOT_FOUND_MESSAGE: Final = "We couldn't find that staff member."
# The cancellation_reason (and email reason) of bookings a removed staff member kept from their
# student days (decision of 13 Dec 2026), worded like a revocation's.
STAFF_REMOVED_BOOKING_REASON: Final = "Your staff access was removed by the sports office."
STAFF_MANAGER_ROLES: Final = frozenset(
    role for role, granted in ROLE_PERMISSIONS.items() if Permission.MANAGE_STAFF in granted
)
"""The roles that hold ``MANAGE_STAFF``: Super admins and Admins."""
LAST_SUPER_ADMIN_MESSAGE: Final = (
    "You can't remove the last Super admin. Make someone else a Super admin first."
)
ADMIN_SCOPE_MESSAGE: Final = "Only a Super admin can add, change or remove Super admins."


def _as_staff_role(role: Role) -> StaffRole:
    match role:
        case Role.SUPER_ADMIN | Role.ADMIN:
            return role
        case _:
            raise ValueError(f"Expected a staff role, got {role!r}.")


def _assert_in_scope(
    actor: User, *, grants: Role | None = None, target: User | None = None
) -> None:
    """Refuse an Admin anything beyond Admins: ``403 FORBIDDEN_ROLE`` (``ADMIN_SCOPE_MESSAGE``).

    ``actor`` must be the caller as re-read under the locks. A Super admin may do anything here.
    An Admin may only grant the ``admin`` role (``grants``) and only act on an ``admin`` row
    (``target``), whatever the request asks.
    """
    if actor.role == Role.SUPER_ADMIN:
        return
    if (grants is not None and grants != Role.ADMIN) or (
        target is not None and target.role != Role.ADMIN
    ):
        raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, ADMIN_SCOPE_MESSAGE)


def signed_in_super_admin_count(users: Sequence[User]) -> int:
    """Count Super admins in ``users`` who have signed in at least once."""
    return sum(
        1 for user in users if user.role == Role.SUPER_ADMIN and user.last_sign_in_at is not None
    )


def build_staff_member(
    user: User,
    *,
    actor_id: uuid.UUID,
    signed_in_super_admins: int,
    upcoming_bookings: int = 0,
) -> StaffMember:
    """Map a staff ``User`` row to the Staff & roles response item.

    ``upcoming_bookings``: their ``CONFIRMED`` bookings that have not ended, which a removal
    would cancel.
    """
    role = _as_staff_role(user.role)
    last_sign_in_at = to_ist(user.last_sign_in_at) if user.last_sign_in_at is not None else None
    return StaffMember(
        id=user.id,
        email=user.email,
        full_name=user.full_name,
        role=role,
        last_sign_in_at=last_sign_in_at,
        created_at=to_ist(user.created_at),
        pending_first_sign_in=user.last_sign_in_at is None,
        is_self=user.id == actor_id,
        is_last_super_admin=(
            role == Role.SUPER_ADMIN
            and user.last_sign_in_at is not None
            and signed_in_super_admins == 1
        ),
        upcoming_bookings_count=upcoming_bookings,
    )


async def _upcoming_bookings(session: AsyncSession, users: Sequence[User]) -> dict[uuid.UUID, int]:
    """Each user's bookings that a removal would cancel (same rule as ``remove_staff``)."""
    return await bookings_repo.count_confirmed_ending_after_by_user(
        session, [user.id for user in users], now_utc()
    )


async def _lock_actor_and_target(
    session: AsyncSession, actor_id: uuid.UUID, user_id: uuid.UUID
) -> None:
    """Lock the caller and the target in ascending ``id`` order, before reading either.

    Two Admins removing or changing each other must take the same rows in the same order, or
    they can deadlock. With no Super admin row to serialize them (the app only warns about that
    state), the ordered locks are what keeps one of the two changes from succeeding twice.
    """
    for locked_id in sorted({actor_id, user_id}):
        await users_repo.get_for_update(session, locked_id)


async def _assert_still_staff_manager(
    session: AsyncSession,
    actor_id: uuid.UUID,
    *,
    lock_actor: bool = False,
    last_admin_conflict: bool = False,
) -> User:
    """Re-read the caller, who must still hold ``MANAGE_STAFF``; return the fresh row.

    PATCH and DELETE hold the Super admin locks and have already locked the caller's row
    (``_lock_actor_and_target``); ``lock_actor`` re-reads it under that lock, so a concurrent
    demotion or removal is seen. ``last_admin_conflict``: the caller was
    a Super admin when the request started and is demoting the only other signed-in Super
    admin; if the caller has meanwhile lost the Super admin role (both of a mutual demotion
    passed the route guard), the loser must not write and gets ``409 LAST_SUPER_ADMIN``.
    """
    current = (
        await users_repo.get_staff_by_id_for_no_key_update(session, actor_id)
        if lock_actor
        else await users_repo.get_user_by_id(session, actor_id)
    )
    if current is None or not current.is_staff:
        raise ApiError(403, ErrorCode.FORBIDDEN, FORBIDDEN_MESSAGE)
    if last_admin_conflict and current.role != Role.SUPER_ADMIN:
        raise ApiError(409, ErrorCode.LAST_SUPER_ADMIN, LAST_SUPER_ADMIN_MESSAGE)
    if current.role not in STAFF_MANAGER_ROLES:
        raise ApiError(403, ErrorCode.FORBIDDEN_ROLE, FORBIDDEN_ROLE_MESSAGE)
    return current


def _assert_signed_in_super_admin_remains(
    super_admins: Sequence[User], *, excluding_user_id: uuid.UUID
) -> None:
    remaining = sum(
        1
        for admin in super_admins
        if admin.id != excluding_user_id and admin.last_sign_in_at is not None
    )
    if remaining < 1:
        raise ApiError(409, ErrorCode.LAST_SUPER_ADMIN, LAST_SUPER_ADMIN_MESSAGE)


async def _commit_mapped(session: AsyncSession) -> None:
    try:
        await session.commit()
    except IntegrityError as exc:
        if (mapped := map_integrity_error(exc)) is None:
            raise
        raise mapped from exc


async def list_staff(session: AsyncSession, *, actor: User) -> StaffList:
    """Return every staff member, Super admins then Admins, then name/email."""
    staff = await users_repo.list_staff(session)
    signed_in_sa = signed_in_super_admin_count(staff)
    upcoming = await _upcoming_bookings(session, staff)
    return StaffList(
        items=[
            build_staff_member(
                user,
                actor_id=actor.id,
                signed_in_super_admins=signed_in_sa,
                upcoming_bookings=upcoming.get(user.id, 0),
            )
            for user in staff
        ]
    )


async def add_staff(session: AsyncSession, *, actor: User, email: str, role: Role) -> StaffMember:
    """Add a pre-created staff account or promote an existing student in one transaction.

    An Admin may only add Admins (``403 FORBIDDEN_ROLE``).
    """
    _as_staff_role(role)
    normalized = normalize_email(email)
    if not is_au_account(normalized, AU_EMAIL_DOMAIN):
        raise ApiError(403, ErrorCode.DOMAIN_RESTRICTED, DOMAIN_RESTRICTED_STAFF_MESSAGE)

    # Reject a stale or out-of-scope caller before attempting an insert. This is not the final
    # authorization check: the email upsert can wait on another transaction.
    _assert_in_scope(await _assert_still_staff_manager(session, actor.id), grants=role)
    new_id = await users_repo.insert_user_if_absent(
        session,
        email=normalized,
        full_name=None,
        role=role,
        verification_status=VerificationStatus.APPROVED,
        last_sign_in_at=None,
    )
    # Classify conflicts without taking a lock on another admin: two admins
    # adding each other must never acquire their user locks in opposite order.
    staff_user = await users_repo.get_user_by_email(session, normalized)

    # A conflicting invite can be withdrawn before our locking read. Honor that
    # removal rather than silently recreating it; the caller can refresh and retry.
    if staff_user is None or (new_id is None and staff_user.is_staff):
        raise ApiError(409, ErrorCode.ALREADY_STAFF, ALREADY_STAFF_MESSAGE)
    # Serialize the grant with revocation. A new row is private until commit;
    # for promotions, lock the actor first and then recheck the student under
    # lock. Never acquire a second admin lock here (including after a race).
    current_actor = await _assert_still_staff_manager(session, actor.id, lock_actor=True)
    _assert_in_scope(current_actor, grants=role)
    actor_role = current_actor.role
    before: dict[str, object] | None = None
    if new_id is None:
        student = await users_repo.get_student_for_no_key_update(session, staff_user.id)
        if student is None:
            raise ApiError(409, ErrorCode.ALREADY_STAFF, ALREADY_STAFF_MESSAGE)
        staff_user = student
        before = {"role": Role.STUDENT}
        staff_user.role = role
        staff_user.verification_status = VerificationStatus.APPROVED
        set_verified_until(staff_user, None)
        await session.flush()

    await record_audit(
        session,
        actor=current_actor,
        # Read under the lock above, before this change, which may be to the actor's own row
        # (a Super admin demoting or removing themself, G32). An Admin's change says Admin.
        actor_role=actor_role,
        action=AuditAction.STAFF_ADDED,
        target_type=AuditTarget.USER,
        target_id=staff_user.id,
        before=before,
        after={"email": staff_user.email, "role": role},
    )
    signed_in_sa = await users_repo.count_signed_in_super_admins(session)
    upcoming = await _upcoming_bookings(session, [staff_user])
    await _commit_mapped(session)
    return build_staff_member(
        staff_user,
        actor_id=current_actor.id,
        signed_in_super_admins=signed_in_sa,
        upcoming_bookings=upcoming.get(staff_user.id, 0),
    )


async def change_staff_role(
    session: AsyncSession, *, actor: User, user_id: uuid.UUID, role: Role
) -> StaffMember:
    """Change a staff member's role; no-op without audit if already at ``role``.

    An Admin may only change an Admin, to Admin (``403 FORBIDDEN_ROLE``), checked before the
    no-op shortcut so asking for Super admin is always refused.
    """
    _as_staff_role(role)
    was_super_admin = actor.role == Role.SUPER_ADMIN
    super_admins = await users_repo.lock_super_admins_for_no_key_update(session)
    await _lock_actor_and_target(session, actor.id, user_id)
    signed_in_ids = {admin.id for admin in super_admins if admin.last_sign_in_at is not None}
    current_actor = await _assert_still_staff_manager(
        session,
        actor.id,
        lock_actor=True,
        last_admin_conflict=(
            was_super_admin and role != Role.SUPER_ADMIN and signed_in_ids == {user_id}
        ),
    )
    target = await users_repo.get_staff_by_id_for_no_key_update(session, user_id)
    if target is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    _assert_in_scope(current_actor, grants=role, target=target)
    if role != Role.SUPER_ADMIN and not is_au_email(target.email):
        # A personal account listed in SUPER_ADMIN_EMAILS is only ever a Super admin (ADR-017);
        # as an Admin it could no longer sign in. Removing it is allowed.
        raise ApiError(403, ErrorCode.DOMAIN_RESTRICTED, PERSONAL_ACCOUNT_ROLE_MESSAGE)
    actor_role = current_actor.role

    old_role = target.role
    if old_role == role:
        signed_in_sa = signed_in_super_admin_count(super_admins)
        upcoming = await _upcoming_bookings(session, [target])
        return build_staff_member(
            target,
            actor_id=current_actor.id,
            signed_in_super_admins=signed_in_sa,
            upcoming_bookings=upcoming.get(target.id, 0),
        )

    if old_role == Role.SUPER_ADMIN and role != Role.SUPER_ADMIN:
        _assert_signed_in_super_admin_remains(super_admins, excluding_user_id=target.id)

    target.role = role
    await session.flush()
    await record_audit(
        session,
        actor=current_actor,
        # Read under the lock above, before this change, which may be to the actor's own row
        # (a Super admin demoting or removing themself, G32). An Admin's change says Admin.
        actor_role=actor_role,
        action=AuditAction.STAFF_ROLE_CHANGED,
        target_type=AuditTarget.USER,
        target_id=target.id,
        before={"role": old_role},
        after={"role": role},
    )
    signed_in_sa = await users_repo.count_signed_in_super_admins(session)
    upcoming = await _upcoming_bookings(session, [target])
    await _commit_mapped(session)
    return build_staff_member(
        target,
        actor_id=current_actor.id,
        signed_in_super_admins=signed_in_sa,
        upcoming_bookings=upcoming.get(target.id, 0),
    )


async def remove_staff(
    session: AsyncSession, *, actor: User, user_id: uuid.UUID, super_admin_emails: Collection[str]
) -> None:
    """Remove staff access: delete an unused unreferenced invite, else demote to pending student.

    Demoting is a loss of verification, so the bookings the member kept from their student days
    that have not ended are cancelled in the same transaction, listed in the audit row and in one
    ``BOOKING_CANCELLED_BY_ADMIN`` email (cause ``STAFF_REMOVED``), as a revocation does. An
    Admin may only remove Admins (``403 FORBIDDEN_ROLE``).
    """
    super_admins = await users_repo.lock_super_admins_for_no_key_update(session)
    await _lock_actor_and_target(session, actor.id, user_id)
    current_actor = await _assert_still_staff_manager(session, actor.id, lock_actor=True)
    target = await users_repo.get_staff_by_id_for_no_key_update(session, user_id)
    if target is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    _assert_in_scope(current_actor, target=target)
    actor_role = current_actor.role

    old_role = target.role
    if old_role == Role.SUPER_ADMIN:
        _assert_signed_in_super_admin_remains(super_admins, excluding_user_id=target.id)

    should_delete = (
        target.last_sign_in_at is None
        and target.id != current_actor.id
        # Keep a student row so first sign-in cannot bootstrap a revoked invite.
        and target.email not in super_admin_emails
        and not await users_repo.has_user_references(session, target.id)
    )
    if should_delete:
        # The row is gone after this, so the Activity log cannot look the email up later.
        invite_email = target.email
        await session.delete(target)
        await session.flush()
        await record_audit(
            session,
            actor=current_actor,
            # Read under the lock above, before this change (see change_staff_role).
            actor_role=actor_role,
            action=AuditAction.STAFF_REMOVED,
            target_type=AuditTarget.USER,
            target_id=user_id,
            before={"role": old_role},
            extra={"deleted": True},
            target_label=invite_email,
        )
    else:
        target.role = Role.STUDENT
        target.verification_status = VerificationStatus.PENDING
        set_verified_until(target, None)
        await session.flush()
        cancelled = await cancel_student_bookings(
            session, target, after=now_utc(), reason=STAFF_REMOVED_BOOKING_REASON
        )
        await record_audit(
            session,
            actor=current_actor,
            # Read under the lock above, before this change (see change_staff_role).
            actor_role=actor_role,
            action=AuditAction.STAFF_REMOVED,
            target_type=AuditTarget.USER,
            target_id=user_id,
            before={"role": old_role},
            after={"role": Role.STUDENT},
            extra={"cancelled_booking_ids": [str(b.id) for b in cancelled]} if cancelled else None,
        )
        await enqueue_booking_cancelled(
            session,
            target,
            cancelled,
            STAFF_REMOVED_BOOKING_REASON,
            CancellationCause.STAFF_REMOVED,
        )
    await _commit_mapped(session)
