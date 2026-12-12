"""ID checks endpoints under ``/admin/users`` (api-design.md "ID Checks"; #38).

Every route needs ``REVIEW_IDS`` (ID approvers: Super admin, plus Reception admin while listed in
``id_approver_roles``). #39, #40 and #41 add the approve, reject and bulk routes here.
"""

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_session
from app.auth.dependencies import NO_STORE
from app.auth.permissions import Permission, require_permission
from app.repositories.users import StudentListStatus
from app.schemas.admin_users import AdminStudent, AdminStudentList
from app.services import admin_users as admin_users_service

router = APIRouter(
    prefix="/admin/users",
    tags=["admin-users"],
    dependencies=[Depends(require_permission(Permission.REVIEW_IDS))],
)

MAX_PAGE_SIZE = 100


@router.get(
    "",
    response_model=AdminStudentList,
    summary="ID checks: students by status, searchable, with the waiting-queue header",
)
async def list_students(
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
    status: Annotated[StudentListStatus, Query()] = StudentListStatus.PENDING,
    expiring_within_days: Annotated[int | None, Query(ge=1, le=365)] = None,
    q: Annotated[str | None, Query(min_length=2, max_length=100)] = None,
    page: Annotated[int, Query(ge=1, le=100_000)] = 1,
    page_size: Annotated[int, Query(ge=1, le=MAX_PAGE_SIZE)] = 25,
) -> AdminStudentList:
    """Students only. ``PENDING`` is the waiting queue, oldest first. ID approvers only."""
    response.headers["Cache-Control"] = NO_STORE
    return await admin_users_service.list_students(
        session,
        status=status,
        expiring_within_days=expiring_within_days,
        q=q,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/{user_id}",
    response_model=AdminStudent,
    summary="One student's ID check record",
)
async def get_student(
    user_id: uuid.UUID,
    session: Annotated[AsyncSession, Depends(get_session)],
    response: Response,
) -> AdminStudent:
    """``404 NOT_FOUND`` for staff and unknown ids. ID approvers only."""
    response.headers["Cache-Control"] = NO_STORE
    return await admin_users_service.get_student_detail(session, user_id)
