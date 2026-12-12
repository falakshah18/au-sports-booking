"""``require_verified_student``: the route guard for endpoints only an approved student may use."""

from typing import Annotated

from fastapi import Depends

from app.auth.permissions import require_roles
from app.models.enums import Role
from app.models.user import User
from app.services.verification import assert_verified_student

__all__ = ["VerifiedStudent", "require_verified_student"]

_require_student = require_roles(Role.STUDENT)


async def require_verified_student(
    user: Annotated[User, Depends(_require_student)],
) -> User:
    """Resolve to the signed-in student, or refuse.

    Staff: ``403 FORBIDDEN_ROLE``. A student who is not approved, has an incomplete onboarding or
    whose ``verified_until`` has passed (even before the nightly sweep ran): ``403
    ACCOUNT_UNVERIFIED``. Not signed in: ``401 UNAUTHENTICATED``.

    This is the early check on the unlocked row. An endpoint that books must still call
    ``app.services.verification.assert_can_book`` with the booking date after locking the user
    row (booking-engine.md §2 step 5), because the date is not known here and the status may
    change between this check and the lock.
    """
    assert_verified_student(user)
    return user


VerifiedStudent = Annotated[User, Depends(require_verified_student)]
"""Endpoint parameter type: ``async def handler(student: VerifiedStudent)``."""
