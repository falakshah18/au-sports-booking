"""ID checks reads: the student queue and one student's record (#38).

#39 (approve) and #40 (reject) build on these: ``get_student_detail`` returns the item to send
back after an action, and ``build_student_item`` turns a student row they already hold (after
locking and changing it) into the same response. Reads only; nothing here commits.
"""

import uuid
from datetime import date

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, ErrorCode
from app.core.time import to_ist, today_ist
from app.models.enums import RejectionCode, VerificationStatus
from app.models.user import User
from app.repositories import users as users_repo
from app.repositories.users import StudentListStatus
from app.schemas.admin_users import AdminStudent, AdminStudentList, StaffRef, StudentRejection
from app.schemas.me import MeProgram
from app.services.verification import effective_status, rejection_message

__all__ = ["build_student_item", "get_student_detail", "list_students"]

NOT_FOUND_MESSAGE = "We couldn't find that student."
EXPIRING_ONLY_WITH_APPROVED = "expiring_within_days can only be used with status=APPROVED."
SEARCH_TOO_SHORT = "Search needs at least 2 characters."


def _staff_ref(user: User | None) -> StaffRef | None:
    return None if user is None else StaffRef(id=user.id, full_name=user.full_name)


def _photo_url(user: User, side: str, present: bool) -> str | None:
    return f"/api/v1/admin/users/{user.id}/id-card/{side}" if present else None


def build_student_item(student: User, today: date | None = None) -> AdminStudent:
    """The response item for ``student``, whose programme, approver and rejecter must be loaded.

    Uses the effective status, so an approval past ``verified_until`` reads ``EXPIRED``.
    ``proposed_verified_until`` is ``None`` until #39 computes it.
    """
    status = effective_status(student, today)
    program = student.program
    rejection = None
    if status == VerificationStatus.REVOKED:
        rejection = StudentRejection(
            reason_code=student.rejection_code or RejectionCode.OTHER,
            message=rejection_message(student),
            rejected_at=to_ist(student.rejected_at) if student.rejected_at else None,
            rejected_by=_staff_ref(student.rejecter),
        )
    has_front = student.id_card_front_path is not None
    has_back = student.id_card_back_path is not None
    return AdminStudent(
        id=student.id,
        email=student.email,
        full_name=student.full_name,
        program=(
            None
            if program is None
            else MeProgram(id=program.id, name=program.name, duration_years=program.duration_years)
        ),
        admission_year=student.admission_year,
        verification_status=status,
        verified_until=student.verified_until,
        id_card_uploaded_at=(
            to_ist(student.id_card_uploaded_at) if student.id_card_uploaded_at else None
        ),
        has_front_photo=has_front,
        has_back_photo=has_back,
        front_photo_url=_photo_url(student, "front", has_front),
        back_photo_url=_photo_url(student, "back", has_back),
        approved_at=to_ist(student.approved_at) if student.approved_at else None,
        approved_by=_staff_ref(student.approver),
        rejection=rejection,
        proposed_verified_until=None,
        proposed_verified_until_source=None,
    )


async def list_students(
    session: AsyncSession,
    *,
    status: StudentListStatus = StudentListStatus.PENDING,
    expiring_within_days: int | None = None,
    q: str | None = None,
    page: int = 1,
    page_size: int = 25,
) -> AdminStudentList:
    """One page of the ID checks list plus the waiting-queue header (api-design.md "ID Checks").

    ``expiring_within_days`` is only valid with ``APPROVED`` (``422 VALIDATION_ERROR`` otherwise);
    ``q`` is trimmed and needs 2 characters. ``waiting_count`` and ``oldest_waiting_since``
    describe the ``PENDING`` queue whatever the filter. The router bounds ``page`` and
    ``page_size``.
    """
    if expiring_within_days is not None and status != StudentListStatus.APPROVED:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, EXPIRING_ONLY_WITH_APPROVED)
    term = q.strip() if q is not None else None
    if term is not None and len(term) < 2:
        raise ApiError(422, ErrorCode.VALIDATION_ERROR, SEARCH_TOO_SHORT)
    today = today_ist()
    result = await users_repo.list_students(
        session,
        status=status,
        today=today,
        expiring_within_days=expiring_within_days,
        q=term,
        page=page,
        page_size=page_size,
    )
    queue = await users_repo.pending_queue(session)
    return AdminStudentList(
        items=[build_student_item(student, today) for student in result.students],
        total=result.total,
        page=page,
        page_size=page_size,
        waiting_count=queue.waiting_count,
        oldest_waiting_since=(
            to_ist(queue.oldest_waiting_since) if queue.oldest_waiting_since else None
        ),
    )


async def get_student_detail(session: AsyncSession, user_id: uuid.UUID) -> AdminStudent:
    """One student's record; ``404 NOT_FOUND`` for staff and unknown ids."""
    student = await users_repo.get_student(session, user_id)
    if student is None:
        raise ApiError(404, ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE)
    return build_student_item(student)
