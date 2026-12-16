"""Closures, verification changes and blocks racing bookings and each other (#59, 8, 13-15, 17).

Nothing here holds a lock on purpose (the gated variants are in ``test_lock_interplay.py`` and
``test_courts_locks.py``): the requests are fired together and PostgreSQL decides the order. Both
orders are legal, so each test accepts either outcome of the booking, but never a CONFIRMED booking
that the other write should have kept out, and never a 500 or a deadlock. Where the booking won,
the other write must then have cancelled it, with exactly one email.

A free race usually goes one way (the block always won it in practice), so the last test forces
the other order: a booking transaction holds its locks and commits first, and the block, sport
closure or verification change must then cancel that booking, once, with one email.
"""

import asyncio
import uuid
from datetime import date

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.errors import ErrorCode
from app.core.time import now_ist
from app.models.enums import Role
from app.models.user import User
from tests.concurrency.harness import (
    LOCK_WAIT_TIMEOUT_SECONDS,
    Race,
    assert_invariants,
    at,
    attempts,
    outcome,
    wait_until_lock_waiters,
)
from tests.conftest import CommittedDb
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = [pytest.mark.db, pytest.mark.slow, pytest.mark.concurrency]

ATTEMPTS = attempts()
CREATED = (201, None)
UNAVAILABLE = (409, ErrorCode.SLOT_UNAVAILABLE)
USER_FOR_UPDATE = text("SELECT id FROM users WHERE id = :id FOR UPDATE")
SPORT_FOR_SHARE = text("SELECT id FROM sports WHERE id = :id FOR SHARE")
VENUE_FOR_UPDATE = text("SELECT id FROM venues WHERE id = :id FOR UPDATE")


async def _send(
    race: Race, staff: User, method: str, path: str, body: dict[str, object]
) -> httpx.Response:
    async with race.client(staff) as client:
        return await client.request(method, path, json=body)


async def _rows(engine: AsyncEngine, sql: str, **params: object) -> list[tuple[object, ...]]:
    async with engine.connect() as conn:
        return [tuple(r) for r in (await conn.execute(text(sql), params)).all()]


async def _booked_then_cancelled(
    engine: AsyncEngine, user_id: uuid.UUID, reason: str | None
) -> None:
    """The one booking of ``user_id`` is CANCELLED_BY_ADMIN (``reason``) with one email waiting."""
    rows = await _rows(
        engine,
        "SELECT status, cancellation_reason FROM bookings WHERE user_id = :u",
        u=user_id,
    )
    assert len(rows) == 1, rows
    assert rows[0][0] == "CANCELLED_BY_ADMIN", rows
    if reason is not None:
        assert rows[0][1] == reason, rows
    emails = await _rows(
        engine,
        "SELECT count(*) FROM email_outbox e JOIN users u ON u.email = e.to_email WHERE u.id = :u",
        u=user_id,
    )
    assert emails == [(1,)], emails


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.parametrize("closing", ["court", "sport"])
async def test_closing_racing_a_booking_refuses_or_cancels_it(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, closing: str, attempt: int
) -> None:
    """Scenarios 13 and 14: refused (SLOT_UNAVAILABLE) or made and then cancelled with one email."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        sport = await make_sport(setup)
        court = await make_venue(setup, sport, capacity=4)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        student = await make_student(setup)
        await setup.commit()
    path = (
        f"/api/v1/admin/venues/{court.id}"
        if closing == "court"
        else f"/api/v1/admin/sports/{sport.id}"
    )

    booked, closed = await race.together(
        race.book(student, court.id, at(10)),
        _send(race, admin, "PATCH", path, {"is_active": False}),
    )

    assert closed.status_code == 200, closed.text
    if booked.status_code == 201:
        await _booked_then_cancelled(migrated_engine, student.id, None)
    else:
        assert outcome(booked) == UNAVAILABLE
        assert await _rows(migrated_engine, "SELECT 1 FROM bookings") == []
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.parametrize("action", ["add", "reopen"])
async def test_closing_a_sport_racing_a_court_add_or_reopen(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, action: str, attempt: int
) -> None:
    """Scenario 14: the add or reopen wins first or gets SPORT_INACTIVE (gated proof elsewhere)."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        sport = await make_sport(setup)
        court = await make_venue(setup, sport, capacity=4, is_active=(action == "add"))
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        await setup.commit()
    if action == "add":
        other = _send(
            race, admin, "POST", "/api/v1/admin/venues", {"sport_id": sport.id, "name": "Court 9"}
        )
    else:
        other = _send(race, admin, "PATCH", f"/api/v1/admin/venues/{court.id}", {"is_active": True})

    closed, changed = await race.together(
        _send(race, admin, "PATCH", f"/api/v1/admin/sports/{sport.id}", {"is_active": False}), other
    )

    assert closed.status_code == 200, closed.text
    assert (changed.status_code, changed.json().get("error_code")) in {
        (201 if action == "add" else 200, None),
        (409, "SPORT_INACTIVE"),
    }, changed.text


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_shortening_verified_until_racing_a_booking(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """Scenario 15: refused (403 ACCOUNT_UNVERIFIED) or made and cancelled VERIFICATION_EXPIRED."""
    async with committed_db.session() as setup:
        await make_settings(setup, advance_booking_days=1)
        court = await make_venue(setup, capacity=4)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        student = await make_student(setup, verified_until=date(2026, 12, 31))
        await setup.commit()

    booked, patched = await race.together(
        race.book(student, court.id, at(10, 15)),
        _send(
            race,
            admin,
            "PATCH",
            f"/api/v1/admin/users/{student.id}/verification",
            {"verified_until": "2026-12-14"},
        ),
    )

    assert patched.status_code == 200, patched.text
    if booked.status_code == 201:
        await _booked_then_cancelled(migrated_engine, student.id, "VERIFICATION_EXPIRED")
    else:
        assert outcome(booked) == (403, ErrorCode.ACCOUNT_UNVERIFIED)
        assert await _rows(migrated_engine, "SELECT 1 FROM bookings") == []
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
@pytest.mark.concurrency_fast
async def test_block_racing_a_booking_refuses_or_cancels_it(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """Scenario 8, the real endpoint: SLOT_UNAVAILABLE, or made then CANCELLED_BY_ADMIN + email."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=4)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        student = await make_student(setup)
        await setup.commit()

    booked, blocked = await race.together(
        race.book(student, court.id, at(10)),
        _send(
            race,
            admin,
            "POST",
            "/api/v1/admin/blocks",
            {
                "venue_ids": [court.id],
                "start_time": "10:00",
                "end_time": "11:00",
                "reason": "Practice",
                "dates": ["2026-12-14"],
            },
        ),
    )

    assert blocked.status_code == 201, blocked.text
    if booked.status_code == 201:
        await _booked_then_cancelled(migrated_engine, student.id, None)
    else:
        assert outcome(booked) == UNAVAILABLE
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("attempt", ATTEMPTS)
async def test_block_court_closure_and_revoke_cancel_each_booking_once(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, attempt: int
) -> None:
    """Scenario 17: three bulk cancellations over the same bookings; one cancel each."""
    async with committed_db.session() as setup:
        await make_settings(setup)
        court = await make_venue(setup, capacity=4)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        approver = await make_staff(setup, role=Role.SUPER_ADMIN)
        students = [await make_student(setup) for _ in range(4)]
        for student in students:
            await make_booking(setup, student, court, at(10))
        await setup.commit()

    responses = await race.together(
        _send(
            race,
            admin,
            "POST",
            "/api/v1/admin/blocks",
            {
                "venue_ids": [court.id],
                "start_time": "10:00",
                "end_time": "11:00",
                "reason": "Practice",
                "dates": ["2026-12-14"],
            },
        ),
        _send(race, approver, "PATCH", f"/api/v1/admin/venues/{court.id}", {"is_active": False}),
        _send(
            race,
            approver,
            "PATCH",
            f"/api/v1/admin/users/{students[0].id}/status",
            {"status": "REVOKED", "reason": "ID does not match"},
        ),
    )

    assert all(r.status_code < 500 for r in responses), [r.text for r in responses]
    assert all(r.status_code in {200, 201, 409} for r in responses), [r.text for r in responses]
    assert await _rows(migrated_engine, "SELECT 1 FROM bookings WHERE status = 'CONFIRMED'") == []
    emails = await _rows(
        migrated_engine,
        "SELECT to_email, count(*) FROM email_outbox "
        "WHERE template = 'BOOKING_CANCELLED_BY_ADMIN' GROUP BY to_email HAVING count(*) > 1",
    )
    assert emails == [], f"a student was emailed twice: {emails}"
    assert await _rows(migrated_engine, "SELECT count(*) FROM bookings") == [(4,)]
    await assert_invariants(migrated_engine, now=now_ist())


@pytest.mark.parametrize("write", ["block", "sport", "verification"])
async def test_a_booking_committed_first_is_then_cancelled_with_one_email(
    race: Race, committed_db: CommittedDb, migrated_engine: AsyncEngine, write: str
) -> None:
    """Scenarios 8, 14 and 15, the "made, then cancelled" half, forced rather than left to luck.

    A booking transaction holds its locks (users -> sports FOR SHARE -> venues FOR UPDATE) and
    inserts the booking; the block save (court lock), the sport closure (sport FOR UPDATE) or the
    verification PATCH (student row) must wait for it, then see it and cancel it, emailing once.
    """
    async with committed_db.session() as setup:
        await make_settings(setup, advance_booking_days=1)
        sport = await make_sport(setup)
        court = await make_venue(setup, sport, capacity=4)
        admin = await make_staff(setup, role=Role.SUPER_ADMIN)
        student = await make_student(setup, verified_until=date(2026, 12, 31))
        await setup.commit()
    requests: dict[str, tuple[str, str, dict[str, object]]] = {
        "block": (
            "POST",
            "/api/v1/admin/blocks",
            {
                "venue_ids": [court.id],
                "start_time": "10:00",
                "end_time": "11:00",
                "reason": "Practice",
                "dates": ["2026-12-15"],
            },
        ),
        "sport": ("PATCH", f"/api/v1/admin/sports/{sport.id}", {"is_active": False}),
        "verification": (
            "PATCH",
            f"/api/v1/admin/users/{student.id}/verification",
            {"verified_until": "2026-12-14"},
        ),
    }
    method, path, body = requests[write]

    async with committed_db.session() as booking_tx:
        await booking_tx.execute(USER_FOR_UPDATE, {"id": student.id})
        await booking_tx.execute(SPORT_FOR_SHARE, {"id": sport.id})
        await booking_tx.execute(VENUE_FOR_UPDATE, {"id": court.id})
        await make_booking(booking_tx, student, court, at(10, 15))
        task = asyncio.create_task(_send(race, admin, method, path, body))
        await wait_until_lock_waiters(migrated_engine, 1)
        assert not task.done()
        await booking_tx.commit()

    response = await asyncio.wait_for(task, LOCK_WAIT_TIMEOUT_SECONDS)
    assert response.status_code in {200, 201}, response.text
    reason = "VERIFICATION_EXPIRED" if write == "verification" else None
    await _booked_then_cancelled(migrated_engine, student.id, reason)
    await assert_invariants(migrated_engine, now=now_ist())
