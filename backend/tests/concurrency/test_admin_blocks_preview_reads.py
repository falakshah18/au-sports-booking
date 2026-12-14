"""The block clash previews (#65) take no lock: they answer while a save holds the court.

A ``gate`` session holds what a block save holds (the court ``FOR UPDATE``, the block rows and the
booking rows ``FOR UPDATE``); both previews must still answer at once, from the committed rows,
and leave nothing waiting.
"""

import asyncio
import uuid

import pytest
from sqlalchemy import select

from app.models import AdminBlock, Booking
from app.services.blocks_preemption import lock_venues
from tests.concurrency.harness import Race, at
from tests.conftest import CommittedDb
from tests.factories import (
    make_block,
    make_booking,
    make_settings,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

PATH = "/api/v1/admin/blocks"
NO_WAIT_SECONDS = 5


async def test_both_previews_answer_while_a_save_holds_the_court_and_rows(
    race: Race, committed_db: CommittedDb
) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup)
        admin = await make_staff(setup)
        booking = await make_booking(setup, await make_student(setup), court, at(10))
        block = await make_block(
            setup, court, at(12), at(13), recurrence_group_id=uuid.uuid4(), created_by=admin
        )
        await setup.commit()

    async with committed_db.session() as gate:
        await lock_venues(gate, [court.id])
        await gate.execute(select(AdminBlock.id).where(AdminBlock.id == block.id).with_for_update())
        await gate.execute(select(Booking.id).where(Booking.id == booking.id).with_for_update())
        async with race.client(admin) as client:
            create = client.post(
                f"{PATH}/preview",
                json={
                    "venue_ids": [court.id],
                    "start_time": "10:00",
                    "end_time": "11:00",
                    "reason": "Practice",
                    "dates": ["2026-12-14"],
                },
            )
            edit = client.patch(
                f"{PATH}/{block.id}",
                params={"scope": "series"},
                json={"start_time": "10:00", "end_time": "11:00"},
            )
            created, edited = await asyncio.wait_for(asyncio.gather(create, edit), NO_WAIT_SECONDS)
        await gate.rollback()

    for resp in (created, edited):
        assert resp.status_code == 200, resp.text
        assert [b["booking_id"] for b in resp.json()["bookings"]] == [str(booking.id)]
    async with committed_db.session() as check:
        row = await check.get_one(AdminBlock, block.id)
        assert (row.start_time, row.end_time) == (at(12), at(13))
