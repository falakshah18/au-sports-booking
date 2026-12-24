"""Booking writes: ``POST /bookings`` (#51) and ``POST /bookings/{id}/cancel`` (#52).

api-design.md "Student Booking". Students, and since 19 Dec 2026 staff booking courts for
themselves (ADR-017); always the caller's own bookings.
"""

import uuid
from datetime import datetime
from typing import Annotated

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_app_config, get_now
from app.api.v1.me import UNAUTHENTICATED_RESPONSE
from app.auth.dependencies import NO_STORE
from app.auth.permissions import require_roles
from app.core.config import AppConfig
from app.core.rate_limit import rate_limit
from app.db.session import get_session
from app.models.enums import Role
from app.models.user import User
from app.schemas.booking import BookingCancel, BookingCreate, BookingOut
from app.services.bookings import book_spot, cancel_own_booking
from app.services.geofence import enforce_campus

router = APIRouter(tags=["booking"])

# One object for the route and its limit, so FastAPI runs the role check once and counts per
# signed-in user (#30, decision H9: never per IP). Every role plays since 19 Dec 2026 (ADR-017);
# what each may book is checked in the service (ID check for students, AU account for staff).
PLAYERS = require_roles(Role.STUDENT, Role.ADMIN, Role.SUPER_ADMIN)


@router.post(
    "/bookings",
    response_model=BookingOut,
    status_code=status.HTTP_201_CREATED,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        400: {
            "description": "`INVALID_WINDOW`: not a bookable slot, outside the window or over; "
            "`LOCATION_REQUIRED` or `LOCATION_TOO_INACCURATE` (a student, campus check on)."
        },
        403: {
            "description": "`ACCOUNT_UNVERIFIED`, `TERMS_NOT_ACCEPTED`, `OUTSIDE_CAMPUS`, "
            "`FORBIDDEN_ROLE` (a personal-account Super admin) or `CSRF_FAILED`."
        },
        404: {"description": "`NOT_FOUND`: unknown court."},
        409: {
            "description": "`SLOT_UNAVAILABLE`, `ALREADY_BOOKED_THIS_SLOT`, `QUOTA_EXCEEDED` "
            "or `SLOT_FULL`."
        },
        429: {
            "description": "`RATE_LIMITED`: more than 10 tries by this user in a minute; "
            "`Retry-After` gives the seconds to wait."
        },
    },
    dependencies=[Depends(rate_limit("booking_create", requires=PLAYERS))],
    summary="Book one spot in one slot",
)
async def create_booking(
    body: BookingCreate,
    user: Annotated[User, Depends(PLAYERS)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    config: Annotated[AppConfig, Depends(get_app_config)],
    response: Response,
) -> BookingOut:
    """Students and staff (for themselves). Locks, validates and inserts in one transaction
    (booking-engine.md §2). A staff member's own booking also writes a
    ``BOOKING_STAFF_SELF_CREATED`` audit row in the same transaction (ADR-017).

    ``spot_no``, ``user_id`` and ``booking_date`` are derived on the server. Returns ``201`` with
    the booking and the slot's ``capacity`` and ``booked_count``.
    """
    response.headers["Cache-Control"] = NO_STORE
    # A student must be on campus (#347); staff are exempt. Before any lock is taken.
    enforce_campus(
        user,
        config,
        latitude=body.latitude,
        longitude=body.longitude,
        accuracy_m=body.accuracy_m,
    )
    return await book_spot(
        session,
        student=user,
        venue_id=body.venue_id,
        start=body.start_time,
        end=body.end_time,
        companions=body.companions,
        now=now,
    )


@router.post(
    "/bookings/{booking_id}/cancel",
    response_model=BookingOut,
    responses=UNAUTHENTICATED_RESPONSE
    | {
        400: {
            "description": "`CANCELLATION_WINDOW_CLOSED`: a `CONFIRMED` booking past its cutoff "
            "and grace window."
        },
        403: {"description": "`FEATURE_DISABLED` or `CSRF_FAILED`."},
        404: {"description": "`NOT_FOUND`: no such booking, or it is someone else's."},
        409: {
            "description": "`BOOKING_ALREADY_CANCELLED`: cancelled by staff or by a block. A "
            "booking you already cancelled yourself is `200` again instead."
        },
        429: {
            "description": "`RATE_LIMITED`: more than 10 cancels by this user in a minute; "
            "`Retry-After` gives the seconds to wait."
        },
    },
    dependencies=[Depends(rate_limit("booking_cancel", requires=PLAYERS))],
    summary="Cancel your own spot",
)
async def cancel_booking(
    booking_id: uuid.UUID,
    user: Annotated[User, Depends(PLAYERS)],
    session: Annotated[AsyncSession, Depends(get_session)],
    now: Annotated[datetime, Depends(get_now)],
    response: Response,
    body: BookingCancel | None = None,
) -> BookingOut:
    """Own bookings only (students and staff). The optional ``reason`` is stored cleaned.

    ``200`` with the updated booking; the spot is free at once and the quota is restored.
    Idempotent: repeating it on a booking you already cancelled (a retry after a lost response,
    a double tap, another tab) is the same ``200`` with the booking as the first cancel left it
    (its reason and time); nothing is written again.
    """
    response.headers["Cache-Control"] = NO_STORE
    return await cancel_own_booking(
        session,
        student=user,
        booking_id=booking_id,
        reason=body.reason if body else None,
        now=now,
    )
