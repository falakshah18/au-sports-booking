"""Attacks on #43's GET /me fields, kept as regression tests: IST midnight, what the cancelled
count must not count, staff and other statuses, and nothing leaking between students.
"""

from datetime import UTC, date, datetime

import httpx
import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.enums import BookingStatus, Role, VerificationStatus
from app.models.user import User
from tests.conftest import ClientAs, FreezeTime
from tests.factories import make_booking, make_settings, make_staff, make_student, make_venue

pytestmark = pytest.mark.db

S = VerificationStatus


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session)


@pytest.mark.parametrize(
    ("now", "status", "expired_on"),
    [
        # 11:59 PM IST on the last day (6:29 PM UTC): still approved.
        ("2026-12-20T23:59:00+05:30", "APPROVED", None),
        # 12:00:30 AM IST the next day is still 20 Dec in UTC: already expired in IST.
        ("2026-12-21T00:00:30+05:30", "EXPIRED", "2026-12-20"),
    ],
)
async def test_expired_on_turns_on_at_ist_midnight(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    now: str,
    status: str,
    expired_on: str | None,
) -> None:
    frozen_time(now)
    student = await make_student(db_session, status=S.APPROVED, verified_until=date(2026, 12, 20))

    me = (await client_as(student).get("/api/v1/me")).json()

    assert (me["verification_status"], me["expired_on"]) == (status, expired_on)


async def test_the_count_only_counts_expiry_cancellations_after_the_end_date(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time("2026-12-22T10:00:00+05:30")
    student = await make_student(db_session, status=S.EXPIRED, verified_until=date(2026, 12, 20))
    other = await make_student(db_session, status=S.EXPIRED, verified_until=date(2026, 12, 20))
    court = await make_venue(db_session)

    def at(day: int, hour: int = 4) -> datetime:
        return datetime(2026, 12, day, hour, tzinfo=UTC)

    async def expired(owner: User, start: datetime) -> None:
        await make_booking(
            db_session,
            owner,
            court,
            start,
            status=BookingStatus.CANCELLED_BY_ADMIN,
            cancellation_reason="VERIFICATION_EXPIRED",
        )

    await expired(student, at(23))  # counted
    await expired(student, at(24))  # counted
    await expired(student, at(20))  # on the last day: not after
    await make_booking(
        db_session,
        student,
        court,
        at(25),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="Court repairs",
    )
    await make_booking(db_session, student, court, at(26), status=BookingStatus.CANCELLED_BY_USER)
    await expired(other, at(27))  # someone else's

    me = (await client_as(student).get("/api/v1/me")).json()

    assert (me["expired_on"], me["cancelled_after_expiry_count"]) == ("2026-12-20", 2)


@pytest.mark.parametrize("status", [S.PENDING, S.REVOKED])
async def test_a_past_end_date_on_a_waiting_or_rejected_student_is_not_an_expiry(
    db_session: AsyncSession, client_as: ClientAs, status: S
) -> None:
    student = await make_student(db_session, status=status, verified_until=date(2020, 1, 31))
    court = await make_venue(db_session)
    await make_booking(
        db_session,
        student,
        court,
        datetime(2020, 2, 3, 4, tzinfo=UTC),
        status=BookingStatus.CANCELLED_BY_ADMIN,
        cancellation_reason="VERIFICATION_EXPIRED",
    )

    me = (await client_as(student).get("/api/v1/me")).json()

    assert (me["expired_on"], me["cancelled_after_expiry_count"]) == (None, 0)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
async def test_staff_never_expire(
    db_session: AsyncSession, client_as: ClientAs, role: Role
) -> None:
    staff = await make_staff(db_session, role=role)

    me = (await client_as(staff).get("/api/v1/me")).json()

    assert (me["expired_on"], me["cancelled_after_expiry_count"]) == (None, 0)


async def test_signed_out_gets_no_body(client: httpx.AsyncClient) -> None:
    resp = await client.get("/api/v1/me")

    assert resp.status_code == 401
    assert "expired_on" not in resp.text
