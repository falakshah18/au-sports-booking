"""Student booking write: ``POST /bookings`` (api-design.md "Student Booking"; #51)."""

from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_now
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import require_roles
from app.core.rate_limit import rate_limit
from app.db.session import get_session
from app.models.enums import Role
from app.models.user import User
from app.schemas.booking import BookingCreate, BookingOut
from app.services.bookings import book_spot

router = APIRouter(tags=["booking"])

# One object for the route and its limit, so FastAPI runs the role check once and counts only
# students (#30, decision H9: per signed-in student, never per IP).
STUDENTS_ONLY = require_roles(Role.STUDENT)


@router.post(
    "/bookings",
    response_model=BookingOut,
    status_code=status.HTTP_201_CREATED,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        400: {"description": "`INVALID_WINDOW`: not a bookable slot, outside the window or over."},
        403: {"description": "`FORBIDDEN_ROLE` (staff), `ACCOUNT_UNVERIFIED` or `CSRF_FAILED`."},
        404: {"description": "`NOT_FOUND`: unknown court."},
        409: {
            "description": "`SLOT_UNAVAILABLE`, `ALREADY_BOOKED_THIS_SLOT`, `QUOTA_EXCEEDED` "
            "or `SLOT_FULL`."
        },
        429: {
            "description": "`RATE_LIMITED`: more than 10 tries by this student in a minute; "
            "`Retry-After` gives the seconds to wait."
        },
    },
    dependencies=[Depends(rate_limit("booking_create", requires=STUDENTS_ONLY))],
    summary="Book one spot in one slot",
)
async def create_booking(
    body: BookingCreate,
    student: Annotated[User, Depends(STUDENTS_ONLY)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
) -> BookingOut:
    """Students only. Locks, validates and inserts in one transaction (booking-engine.md §2).

    ``spot_no``, ``user_id`` and ``booking_date`` are derived on the server. Returns ``201`` with
    the booking and the slot's ``capacity`` and ``booked_count``.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await book_spot(
        session,
        student=student,
        venue_id=body.venue_id,
        start=body.start_time,
        end=body.end_time,
        now=now,
    )
