"""``users`` queries: queries only, no business rules, no commits."""

import uuid
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import Role, VerificationStatus
from app.models.user import User, normalize_email


async def insert_user_if_absent(
    session: AsyncSession,
    *,
    email: str,
    full_name: str,
    role: Role,
    verification_status: VerificationStatus,
    last_sign_in_at: datetime,
) -> uuid.UUID | None:
    """``INSERT ... ON CONFLICT (email) DO NOTHING``; return the new id, or ``None`` if it exists.

    ``email`` is stored stripped and lowercase (``normalize_email``): this Core insert skips the
    model's ``@validates``. A concurrent insert of the same email waits for the other transaction
    and then does nothing, so two sign-ins racing for a new account create one row and never
    raise a unique violation.
    """
    statement = (
        pg_insert(User)
        .values(
            email=normalize_email(email),
            full_name=full_name,
            role=role,
            verification_status=verification_status,
            last_sign_in_at=last_sign_in_at,
        )
        .on_conflict_do_nothing(index_elements=[User.email])
        .returning(User.id)
    )
    return (await session.execute(statement)).scalar_one_or_none()


async def get_user_by_email(
    session: AsyncSession, email: str, *, for_no_key_update: bool = False
) -> User | None:
    """Load the user with this email (compared after ``normalize_email``), or ``None``.

    ``populate_existing`` refreshes an instance this session already holds. With
    ``for_no_key_update=True`` the row is locked ``FOR NO KEY UPDATE`` until the transaction ends
    (the global lock order starts with ``users`` in this mode; booking-engine.md).
    """
    statement = (
        select(User)
        .where(User.email == normalize_email(email))
        .execution_options(populate_existing=True)
    )
    if for_no_key_update:
        statement = statement.with_for_update(key_share=True)
    return (await session.execute(statement)).scalar_one_or_none()


async def super_admin_exists(session: AsyncSession) -> bool:
    """True when at least one ``super_admin`` row exists."""
    statement = select(select(User.id).where(User.role == Role.SUPER_ADMIN).exists())
    return bool((await session.execute(statement)).scalar_one())


async def add_staff_user(session: AsyncSession, *, email: str, role: Role) -> User:
    """Insert a pre-created staff row (no name, never signed in) and flush it.

    The row is ``APPROVED`` with no ``verified_until``, as ``ck_users_staff_always_approved``
    requires. Raises ``IntegrityError`` if the email already exists; callers look it up first.
    """
    user = User(
        email=email,
        role=role,
        verification_status=VerificationStatus.APPROVED,
        verified_until=None,
    )
    session.add(user)
    await session.flush()
    return user
