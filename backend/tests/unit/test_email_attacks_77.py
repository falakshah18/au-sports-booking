"""Attack tests of the access-expiring and booking-cancelled emails (#77), kept as regressions.

Staff-typed reasons, sport and court names and the Google name reach these emails. They are
cleaned where they are typed, but the renderer is the last line: whatever the payload holds, the
subject stays one line of printable text, HTML-special characters are escaped in the HTML part and
left as typed in the text part, and a huge list or a huge reason cannot make the email huge.
"""

import re
import uuid
from collections.abc import Iterator
from datetime import date

import pytest

from app.models.enums import EmailTemplate
from app.services.email import layout
from app.services.email.render import EmailRenderError, RenderedEmail, render
from app.services.email.templates import MAX_LISTED_BOOKINGS
from app.services.notifications import CancellationCause
from tests.conftest import make_test_config

RLO = "‮"
HOSTILE_NAMES = [
    '<script>alert("x")</script>',
    "\"'`&amp;<>",
    f"Asha{RLO}gnp.exe",
    "Asha\x00Rao",
    "🏸🏸🏸 Asha 🏸",
    "Asha\r\nBcc: victim@example.com",
    "{date} {court} {0} %s ${x}",
    "<img src=x onerror=alert(1)>" * 15,
]
CONTROL = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")


@pytest.fixture(autouse=True)
def _fixed_config(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(layout, "get_config", make_test_config)
    yield


def _booking(day: int = 11, **fields: str) -> dict[str, object]:
    return {
        "booking_id": str(uuid.uuid4()),
        "sport_name": "Badminton",
        "venue_name": "Court 2",
        "start_time": f"2026-12-{day:02d}T17:00:00+05:30",
        "end_time": f"2026-12-{day:02d}T18:00:00+05:30",
        **fields,
    }


def _cancel(
    cause: CancellationCause, bookings: list[dict[str, object]], **fields: object
) -> RenderedEmail:
    payload: dict[str, object] = {
        "student_name": "Asha Rao",
        "cause": cause,
        "reason": "Maintenance",
        "bookings": bookings,
        "verified_until": date(2026, 12, 20),
        **fields,
    }
    return render(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, payload)


@pytest.mark.parametrize("cause", list(CancellationCause))
@pytest.mark.parametrize("hostile", HOSTILE_NAMES)
def test_hostile_court_and_sport_names_cannot_break_the_subject_or_the_html(
    cause: CancellationCause, hostile: str
) -> None:
    mail = _cancel(cause, [_booking(sport_name=hostile, venue_name=hostile)])

    assert "\n" not in mail.subject and "\r" not in mail.subject
    assert not CONTROL.search(mail.subject)
    assert mail.html is not None
    # No tag or attribute of the hostile value survives unescaped in the HTML part.
    assert "<script>" not in mail.html and "<img src=x" not in mail.html
    # The header is text: no <img> at all (#107).
    assert "<img" not in mail.html and "cid:" not in mail.html


@pytest.mark.parametrize("hostile", HOSTILE_NAMES)
def test_a_hostile_reason_is_quoted_on_one_line_and_escaped_in_html(hostile: str) -> None:
    mail = _cancel(CancellationCause.BLOCK, [_booking()], reason=hostile)

    assert mail.html is not None
    reason_lines = [ln for ln in mail.text.splitlines() if ln.startswith("Reason: ")]
    assert len(reason_lines) == 1 and reason_lines[0].endswith("”")
    assert "<script>" not in mail.html and "<img src=x" not in mail.html
    assert not CONTROL.search(mail.text) and not CONTROL.search(mail.html)


@pytest.mark.parametrize("hostile", HOSTILE_NAMES)
def test_a_hostile_student_name_only_ever_shows_a_first_word(hostile: str) -> None:
    mail = _cancel(CancellationCause.STAFF_CANCEL, [_booking()], student_name=hostile)
    expiring = render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {"full_name": hostile, "verified_until": "2026-12-31", "days_left": 3},
    )

    for part in (mail, expiring):
        greeting = part.text.split("\n")[0]
        assert greeting.startswith("Hi ") and greeting.endswith(",")
        assert RLO not in greeting and not CONTROL.search(greeting)
        assert part.html is not None
        assert "<script>" not in part.html and "<img src=x" not in part.html


def test_the_longest_reason_is_kept_and_one_character_more_is_refused() -> None:
    longest = "é" * 500
    mail = _cancel(CancellationCause.STAFF_CANCEL, [_booking()], reason=longest)

    assert f"Reason: “{longest}”" in mail.text
    with pytest.raises(EmailRenderError):
        _cancel(CancellationCause.STAFF_CANCEL, [_booking()], reason="é" * 501)
    with pytest.raises(EmailRenderError):
        _cancel(CancellationCause.STAFF_CANCEL, [_booking()], reason="")


def test_a_reason_of_500_html_characters_is_escaped_in_full() -> None:
    reason = ("<&>" * 167)[:500]
    mail = _cancel(CancellationCause.BLOCK, [_booking()], reason=reason)

    assert mail.html is not None
    assert reason not in mail.html and "&lt;&amp;&gt;" * 100 in mail.html


def test_no_bookings_is_refused_and_the_error_does_not_echo_the_payload() -> None:
    with pytest.raises(EmailRenderError) as caught:
        _cancel(CancellationCause.BLOCK, [], student_name="Secret Student", reason="secret reason")

    assert "Secret" not in str(caught.value) and "secret" not in str(caught.value)


@pytest.mark.parametrize("count", [1, 2, MAX_LISTED_BOOKINGS, MAX_LISTED_BOOKINGS + 1, 500])
def test_any_number_of_bookings_lists_at_most_20_and_counts_the_rest(count: int) -> None:
    mail = _cancel(CancellationCause.BLOCK, [_booking() for _ in range(count)])

    listed = mail.text.count("\n- Badminton")
    assert listed == min(count, MAX_LISTED_BOOKINGS)
    extra = count - MAX_LISTED_BOOKINGS
    assert (f"…and {extra} more — see My bookings" in mail.text) is (extra > 0)
    assert mail.subject == (
        "Your Badminton booking on Fri 11 Dec at 5:00 PM was cancelled"
        if count == 1
        else f"{count} of your sports bookings at Ahmedabad University were cancelled"
    )
    assert len(mail.text) < 6_000 and mail.html is not None and len(mail.html) < 20_000


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_singular_and_plural_never_mix(cause: CancellationCause) -> None:
    one = _cancel(cause, [_booking()]).text
    many = _cancel(cause, [_booking(11), _booking(12)]).text

    # The daily-limit line too (raters, 22 Dec 2026: "These bookings don't count" for one booking).
    assert "these bookings" not in one.lower()
    assert "your booking was cancelled" not in many
    assert ("these bookings" in many) or cause is CancellationCause.STAFF_CANCEL


@pytest.mark.parametrize(
    ("start", "end", "day", "slot"),
    [
        (
            "2026-12-11T18:30:00+00:00",
            "2026-12-11T19:30:00+00:00",
            "Sat 12 Dec",
            "12:00\u20131:00 AM",
        ),
        (
            "2026-12-11T18:29:00+00:00",
            "2026-12-11T19:29:00+00:00",
            "Fri 11 Dec",
            "11:59 PM\u201312:59 AM",
        ),
        (
            "2026-12-11T06:30:00+00:00",
            "2026-12-11T07:30:00+00:00",
            "Fri 11 Dec",
            "12:00\u20131:00 PM",
        ),
        (
            "2026-12-31T18:00:00+00:00",
            "2026-12-31T19:00:00+00:00",
            "Thu 31 Dec",
            "11:30 PM\u201312:30 AM",
        ),
    ],
)
def test_times_are_shown_in_ist_across_midnight_and_noon(
    start: str, end: str, day: str, slot: str
) -> None:
    mail = _cancel(CancellationCause.STAFF_CANCEL, [_booking(start_time=start, end_time=end)])

    assert f"{day}, {slot}" in mail.text
    assert f"on {day} at " in mail.subject


@pytest.mark.parametrize(
    ("verified_until", "days_left", "after"),
    [
        ("2026-12-31", 0, "1 Jan 2027"),  # the day after rolls over the year
        ("2028-02-29", 1, "1 Mar 2028"),  # a leap day
        ("2026-12-11", 0, "12 Dec 2026"),
        ("2027-01-01", 365, "2 Jan 2027"),
    ],
)
def test_the_reminder_dates_roll_over_months_years_and_leap_days(
    verified_until: str, days_left: int, after: str
) -> None:
    mail = render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {"full_name": "Asha Rao", "verified_until": verified_until, "days_left": days_left},
    )

    assert f"From {after} the app will ask you to re-check your ID" in mail.text
    assert mail.html is not None and f"From {after}" in mail.html


@pytest.mark.parametrize(
    "payload",
    [
        {"full_name": "A", "verified_until": "not-a-date", "days_left": 1},
        {"full_name": "A", "verified_until": "2026-12-31", "days_left": -1},
        {"full_name": "A", "verified_until": "2026-12-31", "days_left": "soon"},
        {"full_name": "A", "verified_until": "2026-12-31", "days_left": 1, "renewal_months": 0},
        {"full_name": "A", "verified_until": "2026-12-31", "days_left": 1, "renewal_months": 61},
        {"full_name": "A", "days_left": 1},
    ],
)
def test_a_bad_reminder_payload_is_refused_without_echoing_it(payload: dict[str, object]) -> None:
    with pytest.raises(EmailRenderError) as caught:
        render(EmailTemplate.VERIFICATION_EXPIRING, payload)

    assert "not-a-date" not in str(caught.value) and "soon" not in str(caught.value)


def test_a_reminder_for_a_student_without_a_name_says_hi_there() -> None:
    mail = render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {"full_name": None, "verified_until": "2026-12-31", "days_left": 2},
    )

    assert mail.text.startswith("Hi there,\n")


def test_one_line_drops_control_characters_and_folds_whitespace() -> None:
    from app.services.email.formatting import one_line

    assert one_line("a\x00b\x1b[31m c\r\n\td\x85e\u2028f\x7f") == "ab[31m c d e f"
    assert one_line("\x00\x00") == ""


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_the_daily_limit_line_matches_the_count(cause: CancellationCause) -> None:
    one = _cancel(cause, [_booking()]).text
    many = _cancel(cause, [_booking(11), _booking(12)]).text
    if "daily limit" not in one:
        return  # this cause does not offer rebooking
    assert "This booking doesn't count towards your daily limit" in one
    assert "These bookings don't count towards your daily limit" in many
