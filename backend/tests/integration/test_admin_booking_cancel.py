"""``POST /api/v1/admin/bookings/{id}/override`` with ``CANCEL`` (#57) against PostgreSQL.

Clock: Monday 2026-12-14 16:20 IST, inside the 16:00-17:00 slot. The role x endpoint matrix is in
tests/authz; the race with the student's own cancel is the last test.
"""

import asyncio
import uuid
from datetime import datetime, timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.time import IST
from app.models import AuditLog, Booking, EmailOutbox, User, Venue
from app.models.enums import AuditAction, BookingStatus, EmailTemplate, Role
from app.services import booking_overrides
from tests.conftest import ClientAs, CommittedDb, FreezeTime
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = "2026-12-14T16:20:00+05:30"
REASON = "Court lights not working"


def at(h: int, m: int = 0, day: int = 14) -> datetime:
    return datetime(2026, 12, day, h, m, tzinfo=IST)


def url(booking: Booking | uuid.UUID) -> str:
    booking_id = booking if isinstance(booking, uuid.UUID) else booking.id
    return f"/api/v1/admin/bookings/{booking_id}/override"


@pytest.fixture(autouse=True)
def _clock(frozen_time: FreezeTime) -> None:
    frozen_time(NOW)


@pytest.fixture
async def staff(db_session: AsyncSession) -> User:
    await make_settings(db_session)
    return await make_staff(db_session, role=Role.RECEPTION_ADMIN)


async def cancel(
    client: httpx.AsyncClient, booking: Booking | uuid.UUID, **body: Any
) -> httpx.Response:
    return await client.post(url(booking), json={"action": "CANCEL", **body})


async def book(client: httpx.AsyncClient, venue: Venue, start: datetime) -> httpx.Response:
    """``POST /bookings`` for the one-hour slot at ``start`` (the student's own booking)."""
    return await client.post(
        "/api/v1/bookings",
        json={
            "venue_id": venue.id,
            "start_time": start.isoformat(),
            "end_time": (start + timedelta(hours=1)).isoformat(),
        },
    )


async def rows(session: AsyncSession, model: Any) -> list[Any]:
    return list((await session.scalars(select(model))).all())


async def test_cancel_one_player_keeps_the_others(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    venue = await make_venue(db_session, sport, name="Court 1", capacity=3)
    aarav = await make_student(db_session, full_name="Aarav Patel", email="aarav@ahduni.edu.in")
    other = await make_student(db_session)
    target = await make_booking(db_session, aarav, venue, at(16), spot_no=1)
    kept = await make_booking(db_session, other, venue, at(16), spot_no=2)

    resp = await cancel(client_as(staff), target, reason=f"  {REASON}  ")

    assert resp.status_code == 200, resp.text
    assert resp.headers["cache-control"] == "no-store"
    assert resp.json() == {
        "booking": {
            "id": str(target.id),
            "status": "CANCELLED_BY_ADMIN",
            "spot_no": 1,
            "no_show_at": None,
            "no_show_by_name": None,
            "cancellation_reason": REASON,
        },
        "slot": {
            "venue_id": venue.id,
            "start": "2026-12-14T16:00:00+05:30",
            "end": "2026-12-14T17:00:00+05:30",
            "capacity": 3,
            "booked_count": 1,
            "spots_left": 2,
            "no_show_count": 0,
        },
    }
    await db_session.refresh(kept)
    assert kept.status == BookingStatus.CONFIRMED
    (mail,) = await rows(db_session, EmailOutbox)
    assert (mail.template, mail.to_email, mail.status) == (
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
        "aarav@ahduni.edu.in",
        "PENDING",
    )
    assert mail.payload == {
        "student_name": "Aarav Patel",
        "cause": "STAFF_CANCEL",
        "reason": REASON,
        "bookings": [
            {
                "booking_id": str(target.id),
                "sport_name": "Badminton",
                "venue_name": "Court 1",
                "start_time": "2026-12-14T16:00:00+05:30",
                "end_time": "2026-12-14T17:00:00+05:30",
            }
        ],
    }
    (audit,) = await rows(db_session, AuditLog)
    assert audit.action_type == AuditAction.BOOKING_CANCELLED_BY_STAFF
    assert audit.actor_id == staff.id
    assert audit.details["before"] == {"status": "CONFIRMED"}
    assert audit.details["after"] == {"status": "CANCELLED_BY_ADMIN", "cancellation_reason": REASON}
    assert audit.details["student_id"] == str(aarav.id)
    # The booking row stays, so the Activity log reads the student, court and time from it
    # (record_audit: a stored label is only for a deleted target, and never a student's name).
    assert "target_label" not in audit.details


async def test_future_day_booking_can_be_cancelled_and_spot_reused(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session), capacity=1)
    student = await make_student(db_session)
    later = await make_booking(db_session, student, venue, at(10, day=16))

    resp = await cancel(client_as(staff), later, reason=REASON)

    assert resp.status_code == 200, resp.text
    replacement = await make_booking(
        db_session, await make_student(db_session), venue, at(10, day=16)
    )
    assert replacement.spot_no == 1  # the freed spot is reusable (partial unique index)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"reason": None},
        {"reason": ""},
        {"reason": " \t "},
        {"reason": "abcd"},  # 4 visible characters: the minimum is 5 (R1, H22)
        {"reason": "  abcd \n "},
        {"reason": "\u200b" * 10},  # zero-width spaces draw nothing
        {"reason": "ab\u200b\u200dcd"},  # 4 the student can see
        {"reason": "\u202e\u202d\u2066ab\u2069"},  # direction controls are removed
        {"reason": "\x00\x01\x7fabc"},  # control characters are removed
        {"reason": "x" * 501},
        {"reason": "x" * 499 + "\u200d" + "xx"},  # 501 in all (the email carries at most 500)
    ],
)
async def test_bad_reason_is_invalid_override_and_writes_nothing(
    db_session: AsyncSession, client_as: ClientAs, staff: User, body: dict[str, Any]
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await cancel(client_as(staff), booking, **body)

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_OVERRIDE"
    assert "5 to 500" in resp.json()["message"]
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await rows(db_session, EmailOutbox) == []
    assert await rows(db_session, AuditLog) == []


async def test_lone_surrogate_reason_is_invalid_override_not_a_500(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await client_as(staff).post(
        url(booking),
        content=b'{"action": "CANCEL", "reason": "Court \\ud800 lights out"}',
        headers={"Content-Type": "application/json"},
    )

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_OVERRIDE"
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED


@pytest.mark.parametrize(
    ("sent", "stored"),
    [
        ("abcde", "abcde"),  # exactly 5
        ("x" * 500, "x" * 500),  # exactly 500 (H22 replaces G19's 300)
        ("  " + "y" * 500 + "\n\n ", "y" * 500),  # trimmed before counting
        ("Court\n\nlights\tbroken", "Court lights broken"),  # each run of breaks is one space
        ("\u202eCourt lights out\u202c", "Court lights out"),  # direction controls removed
        ("\u200b\ufeffCourt lights out\u200b", "Court lights out"),  # invisible ends trimmed
        ("Court\x00 lights out", "Court lights out"),
        # Joiners inside the text are kept: Hindi conjuncts and emoji sequences need them.
        ("कोर्ट बं\u200dद है, क्षमा करें", "कोर्ट बं\u200dद है, क्षमा करें"),
        ("Rain 🌧️ again 👨\u200d👩\u200d👧", "Rain 🌧️ again 👨\u200d👩\u200d👧"),
        ('<b>Court</b> & "lights"', '<b>Court</b> & "lights"'),  # plain text, stored as typed
    ],
)
async def test_reason_is_cleaned_like_a_reject_reason(
    db_session: AsyncSession, client_as: ClientAs, staff: User, sent: str, stored: str
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await cancel(client_as(staff), booking, reason=sent)

    assert resp.status_code == 200, resp.text
    assert resp.json()["booking"]["cancellation_reason"] == stored
    await db_session.refresh(booking)
    assert booking.cancellation_reason == stored
    (mail,) = await rows(db_session, EmailOutbox)
    assert mail.payload["reason"] == stored  # the email says what My bookings says
    (audit,) = await rows(db_session, AuditLog)
    assert audit.details["after"]["cancellation_reason"] == stored


@pytest.mark.parametrize(
    "state",
    ["ended", "CANCELLED_BY_USER", "CANCELLED_BY_ADMIN", "NO_SHOW"],
)
async def test_not_cancellable_booking_is_invalid_override(
    db_session: AsyncSession, client_as: ClientAs, staff: User, state: str
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    student = await make_student(db_session)
    if state == "ended":
        booking = await make_booking(db_session, student, venue, at(15))
    else:
        extra: dict[str, Any] = {"no_show_at": at(16, 10)} if state == "NO_SHOW" else {}
        booking = await make_booking(
            db_session, student, venue, at(16), status=BookingStatus(state), **extra
        )

    resp = await cancel(client_as(staff), booking, reason=REASON)

    assert resp.status_code == 400
    assert resp.json()["error_code"] == "INVALID_OVERRIDE"
    assert await rows(db_session, EmailOutbox) == []
    assert await rows(db_session, AuditLog) == []


async def test_unknown_booking_is_404(client_as: ClientAs, staff: User) -> None:
    resp = await cancel(client_as(staff), uuid.uuid4(), reason=REASON)

    assert resp.status_code == 404
    assert resp.json()["error_code"] == "NOT_FOUND"


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN])
async def test_admins_may_cancel(db_session: AsyncSession, client_as: ClientAs, role: Role) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await cancel(client_as(await make_staff(db_session, role=role)), booking, reason=REASON)

    assert resp.status_code == 200, resp.text


async def test_view_only_and_student_are_refused(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    venue = await make_venue(db_session, await make_sport(db_session))
    owner = await make_student(db_session)
    booking = await make_booking(db_session, owner, venue, at(16))

    view_only = await cancel(
        client_as(await make_staff(db_session, role=Role.VIEW_ONLY)), booking, reason=REASON
    )
    student = await cancel(client_as(owner), booking, reason=REASON)

    assert (view_only.status_code, view_only.json()["error_code"]) == (403, "FORBIDDEN_ROLE")
    assert (student.status_code, student.json()["error_code"]) == (403, "FORBIDDEN")
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED


async def test_outbox_failure_rolls_the_cancellation_back(
    db_session: AsyncSession, staff: User, monkeypatch: pytest.MonkeyPatch
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    await db_session.commit()  # the setup survives the rollback below

    async def boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("outbox down")

    monkeypatch.setattr(booking_overrides, "enqueue_booking_cancelled", boom)
    with pytest.raises(RuntimeError):
        await booking_overrides.override_booking(
            db_session,
            actor=staff,
            booking_id=booking.id,
            action="CANCEL",
            reason=REASON,
            now=at(16, 20),
        )
    await db_session.rollback()  # what get_session does on an error

    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await rows(db_session, AuditLog) == []


@pytest.mark.slow
async def test_loses_to_a_student_cancel_that_holds_the_row(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        actor = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        venue = await make_venue(setup, await make_sport(setup))
        booking = await make_booking(setup, await make_student(setup), venue, at(16))
        await setup.commit()
        booking_id, actor_id = booking.id, actor.id

    async def staff_cancel() -> BaseException | None:
        async with committed_db.session() as session:
            user = await session.get(User, actor_id)
            assert user is not None
            try:
                await booking_overrides.override_booking(
                    session,
                    actor=user,
                    booking_id=booking_id,
                    action="CANCEL",
                    reason=REASON,
                    now=at(16, 20),
                )
            except ApiError as exc:
                return exc
            return None

    async with committed_db.session() as student_side:
        # Student cancel holds the row lock; staff waits, then sees the new status.
        await student_side.execute(
            update(Booking)
            .where(Booking.id == booking_id)
            .values(status=BookingStatus.CANCELLED_BY_USER)
        )
        racing = asyncio.create_task(staff_cancel())
        await asyncio.sleep(0.5)
        assert not racing.done()
        await student_side.commit()
        error = await racing

    assert isinstance(error, ApiError)
    assert error.error_code == "INVALID_OVERRIDE"
    async with committed_db.session() as check:
        assert await rows(check, EmailOutbox) == []
        assert await rows(check, AuditLog) == []


# --- Audit follow-ups: the Activity log, the quota and spot coming back, boundaries and attacks ---


async def test_activity_log_names_the_student_court_and_time(
    db_session: AsyncSession, client_as: ClientAs
) -> None:
    await make_settings(db_session)
    admin = await make_staff(db_session, role=Role.SUPER_ADMIN, full_name="Ravi Kumar")
    sport = await make_sport(db_session, name="Badminton")
    venue = await make_venue(db_session, sport, name="Court 1")
    aarav = await make_student(db_session, full_name="Aarav Patel")
    booking = await make_booking(db_session, aarav, venue, at(16))
    assert (await cancel(client_as(admin), booking, reason=REASON)).status_code == 200

    resp = await client_as(admin).get("/api/v1/admin/audit-logs")

    assert resp.status_code == 200, resp.text
    (item,) = resp.json()["items"]
    assert item["summary"] == (
        "Ravi Kumar cancelled Aarav Patel's booking (Badminton · Court 1, 14 Dec, 4:00 PM)"
    )
    assert item["details"]["after"]["cancellation_reason"] == REASON


async def test_quota_and_the_spot_come_back_through_the_booking_api(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    sport = await make_sport(db_session, name="Badminton")
    court_1 = await make_venue(db_session, sport, name="Court 1", capacity=1)
    court_2 = await make_venue(db_session, sport, name="Court 2", capacity=1)
    aarav = await make_student(db_session)
    walk_in = await make_student(db_session)
    booking = await make_booking(db_session, aarav, court_1, at(16))
    refused = await book(client_as(aarav), court_2, at(18))
    assert refused.status_code == 409  # the default quota: one Badminton booking a day

    assert (await cancel(client_as(staff), booking, reason=REASON)).status_code == 200

    rebooked = await book(client_as(aarav), court_2, at(18))
    assert rebooked.status_code == 201, rebooked.text  # quota restored
    # 40 minutes are left in the 16:00 slot (walk-in cut-off 15): the freed court is bookable.
    taken = await book(client_as(walk_in), court_1, at(16))
    assert taken.status_code == 201, taken.text
    assert taken.json()["spot_no"] == 1


@pytest.mark.parametrize(("clock", "expected"), [("16:59:59", 200), ("17:00:00", 400)])
async def test_a_booking_can_be_cancelled_until_its_end(
    db_session: AsyncSession,
    client_as: ClientAs,
    staff: User,
    frozen_time: FreezeTime,
    clock: str,
    expected: int,
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))
    frozen_time(f"2026-12-14T{clock}+05:30")

    resp = await cancel(client_as(staff), booking, reason=REASON)

    assert resp.status_code == expected, resp.text


@pytest.mark.parametrize("action", ["NO_SHOW", "UNDO_NO_SHOW"])
async def test_no_show_actions_are_not_available_yet(
    db_session: AsyncSession, client_as: ClientAs, staff: User, action: str
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await client_as(staff).post(url(booking), json={"action": action})

    assert resp.status_code == 400, resp.text
    assert resp.json()["error_code"] == "INVALID_OVERRIDE"
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED


@pytest.mark.parametrize(
    "body",
    [
        {"action": "cancel", "reason": REASON},
        {"action": "DELETE", "reason": REASON},
        {"action": None, "reason": REASON},
        {"reason": REASON},
        {"action": "CANCEL", "reason": 12345},
        {"action": "CANCEL", "reason": True},
        {"action": "CANCEL", "reason": [REASON]},
        {"action": "CANCEL", "reason": {"text": REASON}},
        {"action": "CANCEL", "reason": REASON, "notify": False},
        {"action": "CANCEL", "reason": REASON, "status": "CONFIRMED"},
    ],
)
async def test_malformed_body_is_a_validation_error(
    db_session: AsyncSession, client_as: ClientAs, staff: User, body: dict[str, Any]
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    resp = await client_as(staff).post(url(booking), json=body)

    assert resp.status_code == 422, resp.text
    assert resp.json()["error_code"] == "VALIDATION_ERROR"
    assert await rows(db_session, EmailOutbox) == []


@pytest.mark.parametrize("booking_id", ["not-a-uuid", "1", "00000000-0000-0000-0000-00000000000g"])
async def test_bad_booking_id_is_a_validation_error(
    client_as: ClientAs, staff: User, booking_id: str
) -> None:
    resp = await client_as(staff).post(
        f"/api/v1/admin/bookings/{booking_id}/override", json={"action": "CANCEL", "reason": REASON}
    )

    assert resp.status_code == 422


async def test_signed_out_and_no_csrf_are_refused(
    db_session: AsyncSession, client_as: ClientAs, client: httpx.AsyncClient, staff: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))
    no_csrf = client_as(staff)
    del no_csrf.headers["X-CSRF-Token"]

    signed_out = await client.post(
        url(booking),
        json={"action": "CANCEL", "reason": REASON},
        headers={"Origin": "https://sports.ahduni.edu.in"},
    )
    forged = await no_csrf.post(url(booking), json={"action": "CANCEL", "reason": REASON})

    assert signed_out.status_code in (401, 403)
    assert forged.status_code == 403
    assert forged.json()["error_code"] == "CSRF_FAILED"
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED
    assert await rows(db_session, EmailOutbox) == []


async def test_a_second_cancel_of_the_same_booking_is_refused(
    db_session: AsyncSession, client_as: ClientAs, staff: User
) -> None:
    venue = await make_venue(db_session, await make_sport(db_session))
    booking = await make_booking(db_session, await make_student(db_session), venue, at(16))

    first = await cancel(client_as(staff), booking, reason=REASON)
    second = await cancel(client_as(staff), booking, reason="Another reason entirely")

    assert (first.status_code, second.status_code) == (200, 400)
    await db_session.refresh(booking)
    assert booking.cancellation_reason == REASON
    assert len(await rows(db_session, EmailOutbox)) == 1
    assert len(await rows(db_session, AuditLog)) == 1


@pytest.mark.slow
async def test_two_staff_cancelling_at_once_send_one_email(committed_db: CommittedDb) -> None:
    async with committed_db.session() as setup:
        await make_settings(setup)
        ravi = await make_staff(setup, role=Role.RECEPTION_ADMIN)
        sonia = await make_staff(setup, role=Role.SUPER_ADMIN)
        venue = await make_venue(setup, await make_sport(setup))
        booking = await make_booking(setup, await make_student(setup), venue, at(16))
        await setup.commit()
        booking_id, actor_ids = booking.id, (ravi.id, sonia.id)

    async def staff_cancel(actor_id: uuid.UUID, reason: str) -> str:
        async with committed_db.session() as session:
            user = await session.get(User, actor_id)
            assert user is not None
            try:
                await booking_overrides.override_booking(
                    session,
                    actor=user,
                    booking_id=booking_id,
                    action="CANCEL",
                    reason=reason,
                    now=at(16, 20),
                )
            except ApiError as exc:
                await session.rollback()
                return exc.error_code
            return "OK"

    outcomes = await asyncio.gather(
        staff_cancel(actor_ids[0], "Lights are not working"),
        staff_cancel(actor_ids[1], "Court floor is wet now"),
    )

    assert sorted(outcomes) == ["INVALID_OVERRIDE", "OK"]
    async with committed_db.session() as check:
        assert len(await rows(check, EmailOutbox)) == 1
        (audit,) = await rows(check, AuditLog)
        stored = await check.get(Booking, booking_id)
        assert stored is not None
        assert audit.details["after"]["cancellation_reason"] == stored.cancellation_reason
