"""Staff & roles management: list, add by AU email, change role, remove (#68)."""

import uuid
from collections.abc import Sequence
from typing import Final

from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.permissions import FORBIDDEN_MESSAGE, FORBIDDEN_ROLE_MESSAGE
from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist
from app.db.errors import constraint_name, map_integrity_error
from app.models.enums import AuditAction, AuditTarget, Role, VerificationStatus
from app.models.user import User, normalize_email
from app.repositories import users as users_repo
from app.schemas.staff import StaffList, StaffMember, StaffRole
from app.services.audit import record_audit
from app.services.auth import AU_EMAIL_DOMAIN, is_au_account

__all__ = [
    "ALREADY_STAFF_MESSAGE",
    "DOMAIN_RESTRICTED_STAFF_MESSAGE",
    "LAST_SUPER_ADMIN_MESSAGE",
    "NOT_FOUND_MESSAGE",
    "add_staff",
    "build_staff_member",
    "change_staff_role",
    "list_staff",
    "remove_staff",
    "signed_in_super_admin_count",
]

DOMAIN_RESTRICTED_STAFF_MESSAGE: Final = "Only @ahduni.edu.in accounts can be added as staff."
ALREADY_STAFF_MESSAGE: Final = "This person is already on the staff list."
NOT_FOUND_MESSAGE: Final = "We couldn't find that staff member."
LAST_SUPER_ADMIN_MESSAGE: Final = (
    "You can't remove the last Super admin. Make someone else a Super admin first."
)


def _as_staff_role(role: Role) -> StaffRole:
    match role:
        case Role.SUPER_ADMIN | Role.RECEPTION_ADMIN | Role.VIEW_ONLY:
            return role
        case _:
            raise ValueError(f"Expected a staff role, got {role!r}.")


def signed_in_super_admin_count(users: Sequence[User]) -> int:
    """Count Super admins in ``users`` who have signed in at least once."""
    return sum(
        1 for user in users if user.role == Role.SUPER_ADMIN and user.last_sign_in_at is not None
    )


def build_staff_member(
    user: User, *, actor_id: uuid.UUID, signed_in_super_admins: int
) -> StaffMember:
    """Map a staff ``User`` row to the Staff & roles response item."""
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
    )


async def _assert_still_super_admin(session: AsyncSession, actor_id: uuid.UUID) -> User:
    """Re-read the caller inside the transaction after acquiring locks."""
    current = await users_repo.get_user_by_id(session, actor_id)
    if current is None or not current.is_staff:
        raise ApiError(403, ErrorCode.FORBIDDEN, FORBIDDEN_MESSAGE)
    if current.role != Role.SUPER_ADMIN:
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
    """Return every staff member ordered SA -> RA -> VO, then name/email."""
    staff = await users_repo.list_staff(session)
    signed_in_sa = signed_in_super_admin_count(staff)
    return StaffList(
        items=[
            build_staff_member(user, actor_id=actor.id, signed_in_super_admins=signed_in_sa)
            for user in staff
        ]
    )


async def add_staff(session: AsyncSession, *, actor: User, email: str, role: Role) -> StaffMember:
    """Add a pre-created staff account or promote an existing student in one transaction."""
    _as_staff_role(role)
    normalized = normalize_email(email)
    if not is_au_account(normalized, AU_EMAIL_DOMAIN):
        raise ApiError(403, ErrorCode.DOMAIN_RESTRICTED, DOMAIN_RESTRICTED_STAFF_MESSAGE)

    existing = await users_repo.get_user_by_email(session, normalized, for_no_key_update=True)
    current_actor = await _assert_still_super_admin(session, actor.id)

    before: dict[str, object] | None = None
    if existing is None:
        try:
            async with session.begin_nested():
                staff_user = await users_repo.add_staff_user(session, email=normalized, role=role)
        except IntegrityError as exc:
            if constraint_name(exc) != "uq_users_email":
                raise
            # A concurrent insert (either another add-staff or a student's first Google sign-in)
            # committed first; reload and handle according to the committed role.
            existing = await users_repo.get_user_by_email(
                session, normalized, for_no_key_update=True
            )
            if existing is None:  # pragma: no cover - email unique constraint just fired on it
                raise
    if existing is not None:
        if existing.is_staff:
            raise ApiError(409, ErrorCode.ALREADY_STAFF, ALREADY_STAFF_MESSAGE)
        before = {"role": Role.STUDENT}
        existing.role = role
        existing.verification_status = VerificationStatus.APPROVED
        existing.verified_until = None
        existing.expiry_reminder_sent_at = None
        await session.flush()
        staff_user = existing

    await record_audit(
        session,
        actor=current_actor,
        action=AuditAction.STAFF_ADDED,
        target_type=AuditTarget.USER,
        target_id=staff_user.id,
        before=before,
        after={"email": staff_user.email, "role": role},
    )
    signed_in_sa = await users_repo.count_signed_in_super_admins(session)
    await _commit_mapped(session)
    return build_staff_member(
        staff_user, actor_id=current_actor.id, signed_in_super_admins=signed_in_sa
    )


async def change_staff_role(
    session: AsyncSession, *, actor: User, user_id: uuid.UUID, role: Role
) -> StaffMember:
    """Change a staff member's role; no-op without audit if already at ``role``."""
    _as_staff_role(role)
    super_admins = await users_repo.lock_super_admins_for_no_key_update(session)
    current_actor = await _assert_still_super_admin(session, actor.id)
    target = await users_repo.get_staff_by_id_for_no_key_update(session, user_id)
    if target is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)

    old_role = target.role
    if old_role == role:
        signed_in_sa = signed_in_super_admin_count(super_admins)
        return build_staff_member(
            target, actor_id=current_actor.id, signed_in_super_admins=signed_in_sa
        )

    if old_role == Role.SUPER_ADMIN and role != Role.SUPER_ADMIN:
        _assert_signed_in_super_admin_remains(super_admins, excluding_user_id=target.id)

    target.role = role
    await session.flush()
    await record_audit(
        session,
        actor=current_actor,
        action=AuditAction.STAFF_ROLE_CHANGED,
        target_type=AuditTarget.USER,
        target_id=target.id,
        before={"role": old_role},
        after={"role": role},
    )
    signed_in_sa = await users_repo.count_signed_in_super_admins(session)
    await _commit_mapped(session)
    return build_staff_member(
        target, actor_id=current_actor.id, signed_in_super_admins=signed_in_sa
    )


async def remove_staff(session: AsyncSession, *, actor: User, user_id: uuid.UUID) -> None:
    """Remove staff access: delete an unused unreferenced invite, else demote to pending student."""
    super_admins = await users_repo.lock_super_admins_for_no_key_update(session)
    current_actor = await _assert_still_super_admin(session, actor.id)
    target = await users_repo.get_staff_by_id_for_no_key_update(session, user_id)
    if target is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)

    old_role = target.role
    if old_role == Role.SUPER_ADMIN:
        _assert_signed_in_super_admin_remains(super_admins, excluding_user_id=target.id)

    should_delete = (
        target.last_sign_in_at is None
        and target.id != current_actor.id
        and not await users_repo.has_user_references(session, target.id)
    )
    if should_delete:
        await session.delete(target)
        await session.flush()
        await record_audit(
            session,
            actor=current_actor,
            action=AuditAction.STAFF_REMOVED,
            target_type=AuditTarget.USER,
            target_id=user_id,
            before={"role": old_role},
            extra={"deleted": True},
        )
    else:
        target.role = Role.STUDENT
        target.verification_status = VerificationStatus.PENDING
        target.verified_until = None
        target.expiry_reminder_sent_at = None
        await session.flush()
        await record_audit(
            session,
            actor=current_actor,
            action=AuditAction.STAFF_REMOVED,
            target_type=AuditTarget.USER,
            target_id=user_id,
            before={"role": old_role},
            after={"role": Role.STUDENT},
        )
    await _commit_mapped(session)
