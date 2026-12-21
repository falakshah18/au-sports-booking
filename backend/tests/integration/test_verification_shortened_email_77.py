"""The email queued by a shortened ID check, from the real request to the rendered words (#77).

``PATCH /admin/users/{id}/verification`` moves ``verified_until`` earlier, cancels the student's
later bookings and queues one ``BOOKING_CANCELLED_BY_ADMIN`` email (cause
``VERIFICATION_SHORTENED``) in the same transaction. These tests render the outbox row the real
flow stored, so the payload the producer writes and the template that reads it cannot drift
apart, and the wording is the one the docs table and the trigger table agree on: "Your ID check
now ends on {date}".
"""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import EmailOutbox, User
from app.models.enums import BookingStatus, EmailTemplate
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.render import RenderedEmail, render
from tests.conftest import ClientAs, FreezeTime
from tests.factories import (
    make_booking,
    make_settings,
    make_sport,
    make_staff,
    make_student,
    make_venue,
)

pytestmark = pytest.mark.db

NOW = "2026-12-11T09:00:00+05:30"
NEW_END = date(2026, 12, 20)
INTRO_MANY = "Your ID check now ends on 20 Dec 2026, so these bookings were cancelled:"
INTRO_ONE = "Your ID check now ends on 20 Dec 2026, so your booking was cancelled:"


def _ist(day: int, hour: int, minute: int = 0, month: int = 12, year: int = 2026) -> datetime:
    """``hour:minute`` IST on that day as a UTC datetime (IST = UTC + 5:30)."""
    return datetime(year, month, day, hour, minute, tzinfo=UTC) - timedelta(hours=5, minutes=30)


@pytest.fixture(autouse=True)
async def _settings(db_session: AsyncSession) -> None:
    await make_settings(db_session, verification_validity_months=6)


async def _shorten(
    client_as: ClientAs, admin: User, student: User, until: date = NEW_END
) -> dict[str, Any]:
    resp = await client_as(admin).patch(
        f"/api/v1/admin/users/{student.id}/verification", json={"verified_until": until.isoformat()}
    )
    assert resp.status_code == 200, resp.text
    body: dict[str, Any] = resp.json()
    return body


async def _outbox(db: AsyncSession, student: User) -> list[EmailOutbox]:
    stmt = select(EmailOutbox).where(EmailOutbox.to_email == student.email)
    return list((await db.scalars(stmt)).all())


async def _only_cancellation(db: AsyncSession, student: User) -> tuple[EmailOutbox, RenderedEmail]:
    (row,) = await _outbox(db, student)
    assert row.template == EmailTemplate.BOOKING_CANCELLED_BY_ADMIN
    return row, render(row.template, row.payload)


def _list_lines(mail: RenderedEmail) -> list[str]:
    return [line for line in mail.text.splitlines() if line.startswith("- ")]


async def test_a_shortened_check_queues_the_agreed_wording_for_several_bookings(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, full_name="Asha Rao", verified_until=date(2027, 6, 30))
    court = await make_venue(
        db_session, await make_sport(db_session, name="Badminton"), name="Court 2"
    )
    # Booked out of order: the email lists them by start time.
    later = await make_booking(db_session, student, court, _ist(28, 17))
    midnight = await make_booking(db_session, student, court, _ist(21, 0))  # 00:00 IST, day after
    last_day = await make_booking(db_session, student, court, _ist(20, 23, 30))  # still bookable
    earlier = await make_booking(db_session, student, court, _ist(21, 9))

    await _shorten(client_as, admin, student)

    for booking in (midnight, earlier, later):
        await db_session.refresh(booking)
        assert booking.status == BookingStatus.CANCELLED_BY_ADMIN
    await db_session.refresh(last_day)
    assert last_day.status == BookingStatus.CONFIRMED
    row, mail = await _only_cancellation(db_session, student)
    assert row.payload["cause"] == "VERIFICATION_SHORTENED"
    assert row.payload["verified_until"] == "2026-12-20"
    assert [b["booking_id"] for b in row.payload["bookings"]] == [
        str(b.id) for b in (midnight, earlier, later)
    ]
    assert mail.subject == "3 of your sports bookings at Ahmedabad University were cancelled"
    assert mail.text.startswith("Hi Asha,\n\n" + INTRO_MANY + "\n\n")
    assert _list_lines(mail) == [
        "- Badminton · Court 2 · Mon 21 Dec, 12:00\N{EN DASH}1:00 AM",
        "- Badminton · Court 2 · Mon 21 Dec, 9:00\N{EN DASH}10:00 AM",
        "- Badminton · Court 2 · Mon 28 Dec, 5:00\N{EN DASH}6:00 PM",
    ]
    # The stored code is for My bookings to translate; the intro already says why.
    assert "VERIFICATION_EXPIRED" not in mail.text and "Reason:" not in mail.text
    assert "daily limit" not in mail.text
    assert "See my bookings: " in mail.text and "/my-bookings" in mail.text
    assert mail.html is not None
    assert INTRO_MANY in mail.html and "VERIFICATION_EXPIRED" not in mail.html
    assert "end date was changed" not in mail.text + mail.html


async def test_a_shortened_check_with_one_booking_says_booking_not_bookings(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, verified_until=date(2027, 6, 30))
    court = await make_venue(db_session)
    await make_booking(db_session, student, court, _ist(22, 17))
    await make_booking(db_session, student, court, _ist(20, 8))  # on the last day: kept

    await _shorten(client_as, admin, student)

    _, mail = await _only_cancellation(db_session, student)
    assert mail.subject.endswith(" booking on Tue 22 Dec at 5:00 PM was cancelled")
    assert f"\n\n{INTRO_ONE}\n\n" in mail.text
    assert "these bookings" not in mail.text
    assert len(_list_lines(mail)) == 1


@pytest.mark.parametrize(
    ("until", "booking_day", "written"),
    [
        (date(2026, 12, 11), (12, 6, 12, 2026), "11 Dec 2026"),  # today in IST, yesterday in UTC
        (date(2026, 12, 31), (1, 6, 1, 2027), "31 Dec 2026"),
    ],
)
async def test_the_new_end_date_is_written_as_typed_at_ist_midnight(
    db_session: AsyncSession,
    client_as: ClientAs,
    frozen_time: FreezeTime,
    until: date,
    booking_day: tuple[int, int, int, int],
    written: str,
) -> None:
    """At 00:30 IST the UTC date is still yesterday's; the email says the date staff typed."""
    frozen_time("2026-12-11T00:30:00+05:30")
    admin = await make_staff(db_session)
    student = await make_student(db_session, verified_until=date(2027, 6, 30))
    court = await make_venue(db_session)
    day, hour, month, year = booking_day
    await make_booking(db_session, student, court, _ist(day, hour, month=month, year=year))

    await _shorten(client_as, admin, student, until=until)

    _, mail = await _only_cancellation(db_session, student)
    assert f"Your ID check now ends on {written}, so your booking was cancelled:" in mail.text


async def test_a_hostile_name_court_and_sport_are_escaped_in_both_parts(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(
        db_session,
        full_name='‮<b>"Asha"</b> 🏸 Rao',
        verified_until=date(2027, 6, 30),
    )
    sport = await make_sport(db_session, name="Bad'min\"ton & <i>Co</i>")
    court = await make_venue(db_session, sport, name='<img src=x onerror="alert(1)">')
    await make_booking(db_session, student, court, _ist(22, 17))
    await make_booking(db_session, student, court, _ist(23, 17))

    await _shorten(client_as, admin, student)

    _, mail = await _only_cancellation(db_session, student)
    assert mail.html is not None
    first_line = mail.text.split("\n")[0]
    assert first_line.startswith("Hi ") and "‮" not in first_line
    for raw in ("<img src=x", "<b>", "<i>Co</i>", "‮"):
        assert raw not in mail.html
    assert "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;" in mail.html
    assert "Bad&#x27;min&quot;ton &amp; &lt;i&gt;Co&lt;/i&gt;" in mail.html
    # The plain-text part is not HTML: the values are written as stored.
    assert '<img src=x onerror="alert(1)">' in mail.text
    assert "\n" not in mail.subject and "\r" not in mail.subject
    assert INTRO_MANY in mail.text and INTRO_MANY in mail.html


async def test_more_than_20_bookings_list_20_and_count_the_rest(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, verified_until=date(2027, 6, 30))
    court = await make_venue(db_session)
    for offset in range(25):
        await make_booking(db_session, student, court, _ist(22, 17) + timedelta(days=offset))

    await _shorten(client_as, admin, student)

    row, mail = await _only_cancellation(db_session, student)
    assert len(row.payload["bookings"]) == 25
    assert mail.subject == "25 of your sports bookings at Ahmedabad University were cancelled"
    assert len(_list_lines(mail)) == 20  # the 21st to 25th are only counted
    assert "…and 5 more — see My bookings" in mail.text
    assert mail.html is not None and "…and 5 more — see My bookings" in mail.html


async def test_no_other_student_is_named_or_emailed(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, full_name="Asha Rao", verified_until=date(2027, 6, 30))
    friend = await make_student(
        db_session, full_name="Zubin Mehta", verified_until=date(2027, 6, 30)
    )
    court = await make_venue(db_session, capacity=4)
    await make_booking(db_session, student, court, _ist(22, 17))
    kept = await make_booking(db_session, friend, court, _ist(22, 17))

    await _shorten(client_as, admin, student)

    assert await _outbox(db_session, friend) == []
    await db_session.refresh(kept)
    assert kept.status == BookingStatus.CONFIRMED
    _, mail = await _only_cancellation(db_session, student)
    for part in (mail.text, mail.html or ""):
        assert "Zubin" not in part and "Mehta" not in part and friend.email not in part
        assert str(student.id) not in part and student.email not in part


@pytest.mark.parametrize("until", [date(2026, 12, 11), date(2027, 6, 30), date(2027, 7, 15)])
async def test_a_change_that_cancels_nothing_queues_no_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime, until: date
) -> None:
    """Today, the same date again and an extension: nothing is cancelled, nothing is queued."""
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, verified_until=date(2027, 6, 30))
    court = await make_venue(db_session)
    booking = await make_booking(db_session, student, court, _ist(11, 17))  # today, 5 PM IST

    await _shorten(client_as, admin, student, until=until)

    assert await _outbox(db_session, student) == []
    await db_session.refresh(booking)
    assert booking.status == BookingStatus.CONFIRMED


async def test_a_booking_the_student_already_cancelled_is_not_in_the_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, verified_until=date(2027, 6, 30))
    court = await make_venue(db_session)
    await make_booking(
        db_session, student, court, _ist(22, 9), status=BookingStatus.CANCELLED_BY_USER
    )
    live = await make_booking(db_session, student, court, _ist(23, 9))

    await _shorten(client_as, admin, student)

    row, _ = await _only_cancellation(db_session, student)
    assert [b["booking_id"] for b in row.payload["bookings"]] == [str(live.id)]


async def test_a_double_submit_of_the_same_shortening_queues_one_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    student = await make_student(db_session, verified_until=date(2027, 6, 30))
    court = await make_venue(db_session)
    await make_booking(db_session, student, court, _ist(22, 17))

    await _shorten(client_as, admin, student)
    await _shorten(client_as, admin, student)  # the second one changes nothing

    assert len(await _outbox(db_session, student)) == 1


async def test_two_students_shortened_by_two_requests_each_get_their_own_email(
    db_session: AsyncSession, client_as: ClientAs, frozen_time: FreezeTime
) -> None:
    frozen_time(NOW)
    admin = await make_staff(db_session)
    court = await make_venue(db_session)
    students = [await make_student(db_session, verified_until=date(2027, 6, 30)) for _ in range(2)]
    for student in students:
        await make_booking(db_session, student, court, _ist(22, 17))

    for student in students:
        await _shorten(client_as, admin, student)

    for student in students:
        row, mail = await _only_cancellation(db_session, student)
        assert row.to_email == student.email
        assert uuid.UUID(row.payload["bookings"][0]["booking_id"])
        assert INTRO_ONE in mail.text
