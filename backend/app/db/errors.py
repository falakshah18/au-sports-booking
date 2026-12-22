"""Helpers for reading database errors raised through SQLAlchemy and asyncpg.

``map_integrity_error`` turns the unique and exclusion violations the API documents into the
409s of error-handling.md ("Database errors are mapped, never returned raw"). Services call it
around the ``flush()`` / ``commit()`` that can hit a constraint::

    try:
        await session.commit()
    except IntegrityError as exc:
        mapped = map_integrity_error(exc)
        if mapped is None:
            raise  # logged as a generic 500; the database message never reaches the client
        raise mapped from exc
"""

import logging
from collections.abc import Mapping
from types import MappingProxyType
from typing import Final

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError

from app.core.errors import (
    ApiError,
    ErrorCode,
    handle_api_error,
    unexpected_error_response,
)
from app.db.error_info import constraint_name, sqlstate

logger = logging.getLogger(__name__)

UNIQUE_VIOLATION: Final = "23505"
EXCLUSION_VIOLATION: Final = "23P01"

CONSTRAINT_ERRORS: Final[Mapping[str, tuple[int, ErrorCode, str]]] = MappingProxyType(
    {
        # The two partial unique indexes on bookings: the database backstop of the booking
        # transaction (booking-engine.md §2 step 11).
        "uq_bookings_venue_start_user": (
            409,
            ErrorCode.ALREADY_BOOKED_THIS_SLOT,
            "You already have a spot at this time.",
        ),
        "uq_bookings_venue_start_spot": (409, ErrorCode.SLOT_FULL, "Sorry, that spot just went."),
        # The only exclusion constraint (23P01): two blocks overlapping on one court.
        "ex_admin_blocks_no_overlap": (
            409,
            ErrorCode.SLOT_UNAVAILABLE,
            "This overlaps another block on the same court.",
        ),
    }
)
"""Constraint name -> ``(status, code, message)`` for constraints with their own meaning."""

CALLER_HANDLED_CONSTRAINTS: Final[frozenset[str]] = frozenset(
    {
        # Email collisions are not "that name is already used": sign-in inserts with
        # ON CONFLICT (email) DO NOTHING and adding staff answers 409 ALREADY_STAFF (#68).
        "uq_users_email",
        # The scheduler's run-log insert catches this: another worker already ran the job (#78).
        "uq_job_runs_job_name_run_date",
        # Publications run under the publish advisory lock and pick an unused version
        # (``publish_terms``, #89), so two never insert the same one; a clash would be a bug.
        "uq_terms_versions_version",
        # The same for privacy notices (``publish_privacy``, 21 Dec 2026, migration 0027).
        "uq_privacy_versions_version",
    }
)
"""Unique constraints whose callers decide the answer, so they are never mapped here."""

DUPLICATE_RESOURCE_CONSTRAINTS: Final[frozenset[str]] = frozenset(
    {
        "uq_programs_name",
        "uq_sports_name",
        "uq_venues_sport_id_name",
    }
)
"""Unique constraints that deliberately answer ``409 DUPLICATE_RESOURCE`` through the fallback.

``test_db_error_coverage`` requires every unique or exclusion constraint in the migrated schema to
be here, in ``CONSTRAINT_ERRORS``, in ``CALLER_HANDLED_CONSTRAINTS`` or a primary key, so adding a
constraint without deciding its answer fails the suite instead of becoming a wrong code or a 500.
"""

PRIMARY_KEY_PREFIX: Final = "pk_"
"""Primary keys (``pk_<table>``, also ``23505``) are never a duplicate name: a clash is a bug."""

DUPLICATE_RESOURCE_ERROR: Final[tuple[int, ErrorCode, str]] = (
    409,
    ErrorCode.DUPLICATE_RESOURCE,
    "That name is already used.",
)
"""Any other ``unique_violation``: the name-style ones (``uq_sports_name``, ``uq_programs_name``,
``uq_venues_sport_id_name``)."""


def map_integrity_error(exc: IntegrityError) -> ApiError | None:
    """Return the documented ``ApiError`` for ``exc``, or ``None`` when it has no API meaning.

    A constraint in ``CONSTRAINT_ERRORS`` gets its own error; any other ``unique_violation``
    (``23505``) is ``409 DUPLICATE_RESOURCE``, except primary keys (``pk_*``) and those in
    ``CALLER_HANDLED_CONSTRAINTS``. Those and everything else (CHECK, foreign key, NOT NULL)
    return ``None``: the caller handles or re-raises it, and an unhandled one is logged (without
    row values, logging.md) and answered with a generic ``500``.
    The returned error never carries the database message or the constraint name.
    """
    name = constraint_name(exc)
    if name in CALLER_HANDLED_CONSTRAINTS or (name or "").startswith(PRIMARY_KEY_PREFIX):
        return None
    mapped = CONSTRAINT_ERRORS.get(name or "")
    if mapped is None and sqlstate(exc) == UNIQUE_VIOLATION:
        mapped = DUPLICATE_RESOURCE_ERROR
    if mapped is None:
        return None
    status_code, error_code, message = mapped
    return ApiError(status_code, error_code, message)


async def handle_integrity_error(request: Request, exc: Exception) -> JSONResponse:
    """App-wide handler: no database error text ever reaches a client.

    A violation with a documented meaning becomes its 409 envelope. Everything else (CHECK,
    foreign key, NOT NULL, unmapped primary keys and caller-handled constraints that escaped)
    is a programming error: it is logged at ERROR, with the traceback but never row values
    (``app.core.logging``), and answered with the generic ``500 SERVER_ERROR`` envelope.
    Service-level checks still run first; this is the safety net for races and missed checks.
    """
    if not isinstance(exc, IntegrityError):
        return await unexpected_error_response(request, exc)
    mapped = map_integrity_error(exc)
    if mapped is None:
        return await unexpected_error_response(request, exc)
    logger.warning(
        "Database constraint mapped to %s %s (sqlstate=%s, constraint=%s)",
        mapped.status_code,
        mapped.error_code.value,
        sqlstate(exc),
        constraint_name(exc),
    )
    return await handle_api_error(request, mapped)


def register_database_error_handlers(app: FastAPI) -> None:
    """Attach ``handle_integrity_error`` to the application (called from ``create_app()``)."""
    app.add_exception_handler(IntegrityError, handle_integrity_error)


__all__ = [
    "CALLER_HANDLED_CONSTRAINTS",
    "CONSTRAINT_ERRORS",
    "DUPLICATE_RESOURCE_CONSTRAINTS",
    "constraint_name",
    "handle_integrity_error",
    "map_integrity_error",
    "register_database_error_handlers",
    "sqlstate",
]
