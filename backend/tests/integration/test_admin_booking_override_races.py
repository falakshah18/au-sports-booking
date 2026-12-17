"""Races on ``POST /admin/bookings/{id}/override`` (#56, #57) with real concurrent transactions.

Each side runs in its own session on its own connection (``committed_db``), so the row locks
really decide who wins: exactly one transition, one audit row, one email, never a court taken
twice. Cancel is the only action (no no-show since migration 0025).
"""

import asyncio
import uuid
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, User
from app.models.enums import BookingStatus, Role
from app.schemas.booking_override import OverrideAction
from app.services import booking_overrides
from app.services.bookings import book_spot
from tests.conftest import CommittedDb
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = [pytest.mark.db, pytest.mark.slow]

NOW = datetime(2026, 12, 14, 16, 20, tzinfo=IST)
START, END = datetime(2026, 12, 14, 16, tzinfo=IST), datetime(2026, 12, 14, 17, tzinfo=IST)


async def outcome(
    committed_db: CommittedDb, work: Callable[[AsyncSession], Awaitable[object]]
) -> str:
    async with committed_db.session() as session:
        try:
            await work(session)
        except ApiError as exc:
            await session.rollback()
            return exc.error_code
        return "OK"


def override(
    actor_id: uuid.UUID,
    booking_id: uuid.UUID,
    action: OverrideAction,
    reason: str | None = None,
    now: datetime = NOW,
) -> Callable[[AsyncSession], Awaitable[object]]:
    async def run(session: AsyncSession) -> object:
        actor = await session.get_one(User, actor_id)
        return await booking_overrides.override_booking(
            session,
            actor=actor,
            booking_id=booking_id,
            action=action,
            reason=reason,
            now=now,
        )

    return run


async def count(session: AsyncSession, model: Any) -> int:
    return int((await session.execute(select(func.count()).select_from(model))).scalar_one())


async def test_two_staff_cancelling_one_booking_at_once(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        venue = await make_venue(setup, await make_sport(setup))
        booking = await make_booking(setup, await make_student(setup), venue, START)
        await setup.commit()
        ids = (ravi.id, sonia.id, booking.id)

    results = await asyncio.gather(
        outcome(committed_db, override(ids[0], ids[2], "CANCEL", "Court lights are out")),
        outcome(committed_db, override(ids[1], ids[2], "CANCEL", "Maintenance on the court")),
    )

    assert sorted(results) == ["INVALID_OVERRIDE", "OK"]
    async with committed_db.session() as check:
        stored = await check.get_one(Booking, ids[2])
        assert stored.status == BookingStatus.CANCELLED_BY_ADMIN
        assert await count(check, AuditLog) == 1
        assert await count(check, EmailOutbox) == 1


async def test_cancel_races_a_booking_of_the_same_court(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        venue = await make_venue(setup, await make_sport(setup), capacity=1)
        booking = await make_booking(setup, await make_student(setup), venue, START)
        other = await make_student(setup)
        await setup.commit()
        admin_id, booking_id, other_id, venue_id = admin.id, booking.id, other.id, venue.id

    async def book(session: AsyncSession) -> object:
        student = await session.get_one(User, other_id)
        return await book_spot(
            session, student=student, venue_id=venue_id, start=START, end=END, now=NOW
        )

    cancel, booked = await asyncio.gather(
        outcome(committed_db, override(admin_id, booking_id, "CANCEL", "Court lights are out")),
        outcome(committed_db, book),
    )

    # The cancel always wins; the other student gets the court only if it came after the cancel,
    # and is never double-booked.
    assert cancel == "OK"
    assert booked in {"OK", "SLOT_FULL"}
    async with committed_db.session() as check:
        confirmed = await check.scalar(
            select(func.count()).where(
                Booking.venue_id == venue_id, Booking.status == BookingStatus.CONFIRMED
            )
        )
        assert confirmed == (1 if booked == "OK" else 0)
        assert await count(check, AuditLog) == 1
