"""Read of the stored ID photo paths of a student: no business rules, no commits."""

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import Role
from app.models.user import User

__all__ = ["get_back_path", "get_front_path"]


async def get_front_path(session: AsyncSession, user_id: uuid.UUID) -> str | None:
    """The stored front photo path of the student ``user_id``.

    ``None`` for an unknown id, a staff user or a student without a front photo.
    """
    stmt = select(User.id_card_front_path).where(User.id == user_id, User.role == Role.STUDENT)
    return await session.scalar(stmt)


async def get_back_path(session: AsyncSession, user_id: uuid.UUID) -> str | None:
    """The stored back photo path of the student ``user_id``; ``None`` as ``get_front_path``."""
    stmt = select(User.id_card_back_path).where(User.id == user_id, User.role == Role.STUDENT)
    return await session.scalar(stmt)
