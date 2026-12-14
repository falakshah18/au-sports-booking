"""Races on ``POST /admin/bookings/{id}/override`` (#56, #57) with real concurrent transactions.

Each side runs in its own session on its own connection (``committed_db``), so the row locks
really decide who wins: exactly one transition, one audit row, never a spot taken twice.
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


async def test_two_undos_for_one_free_spot(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        venue = await make_venue(setup, await make_sport(setup), capacity=2)
        a = await make_booking(setup, await make_student(setup), venue, START)
        b = await make_booking(setup, await make_student(setup), venue, START)
        for booking in (a, b):
            booking.status = BookingStatus.NO_SHOW
            booking.no_show_at = NOW
        await setup.flush()
        await make_booking(setup, await make_student(setup), venue, START)  # a walk-in
        await setup.commit()
        ids = (ravi.id, sonia.id, a.id, b.id, venue.id)

    results = await asyncio.gather(
        outcome(committed_db, override(ids[0], ids[2], "UNDO_NO_SHOW")),
        outcome(committed_db, override(ids[1], ids[3], "UNDO_NO_SHOW")),
    )

    assert sorted(results) == ["OK", "SLOT_FULL"]
    async with committed_db.session() as check:
        spots = (
            await check.scalars(
                select(Booking.spot_no).where(
                    Booking.venue_id == ids[4], Booking.status == BookingStatus.CONFIRMED
                )
            )
        ).all()
        assert sorted(spots) == [1, 2]
        assert await count(check, AuditLog) == 1


@pytest.mark.parametrize(
    ("cutoff", "now"),
    [
        (15, NOW),
        # Cut-off 0: the freed court can be booked until the very end of the game.
        (0, datetime(2026, 12, 14, 16, 59, 30, tzinfo=IST)),
    ],
)
async def test_undo_races_a_walk_in_for_the_last_spot(
    committed_db: CommittedDb, cutoff: int, now: datetime
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup, walk_in_cutoff_mins=cutoff)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        venue = await make_venue(setup, await make_sport(setup), capacity=1)
        booking = await make_booking(setup, await make_student(setup), venue, START)
        booking.status = BookingStatus.NO_SHOW
        booking.no_show_at = NOW
        walk_in = await make_student(setup)
        await setup.commit()
        admin_id, booking_id, walk_in_id, venue_id = admin.id, booking.id, walk_in.id, venue.id

    async def book(session: AsyncSession) -> object:
        student = await session.get_one(User, walk_in_id)
        return await book_spot(
            session, student=student, venue_id=venue_id, start=START, end=END, now=now
        )

    undo, walk_in_result = await asyncio.gather(
        outcome(committed_db, override(admin_id, booking_id, "UNDO_NO_SHOW", now=now)),
        outcome(committed_db, book),
    )

    assert sorted([undo, walk_in_result]) == ["OK", "SLOT_FULL"]
    if walk_in_result == "OK":
        # After the game the undo is still refused: the spot is taken (never a second booking
        # for one spot, never a 500 from the spot-number index).
        after_game = datetime(2026, 12, 14, 17, 30, tzinfo=IST)
        later = await outcome(
            committed_db, override(admin_id, booking_id, "UNDO_NO_SHOW", now=after_game)
        )
        assert later == "SLOT_FULL"
    async with committed_db.session() as check:
        confirmed = await check.scalar(
            select(func.count()).where(
                Booking.venue_id == venue_id, Booking.status == BookingStatus.CONFIRMED
            )
        )
        assert confirmed == 1


async def test_no_show_and_cancel_of_one_booking_at_once(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        venue = await make_venue(setup, await make_sport(setup), capacity=2)
        booking = await make_booking(setup, await make_student(setup), venue, START)
        await setup.commit()
        ids = (ravi.id, sonia.id, booking.id)

    results = await asyncio.gather(
        outcome(committed_db, override(ids[0], ids[2], "NO_SHOW")),
        outcome(committed_db, override(ids[1], ids[2], "CANCEL", "Court lights are out")),
    )

    assert sorted(results) == ["INVALID_OVERRIDE", "OK"]
    async with committed_db.session() as check:
        stored = await check.get_one(Booking, ids[2])
        assert await count(check, AuditLog) == 1
        emails = await count(check, EmailOutbox)
        if stored.status == BookingStatus.NO_SHOW:
            assert emails == 0
        else:
            assert (stored.status, emails) == (BookingStatus.CANCELLED_BY_ADMIN, 1)
