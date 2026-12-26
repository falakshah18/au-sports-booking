"""Rendering of the access-expiring and booking-cancelled emails (#77)."""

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


@pytest.fixture(autouse=True)
def _fixed_config(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """No environment: no DATABASE_URL, JWT_SECRET or .env file needed to render."""
    monkeypatch.setattr(layout, "get_config", make_test_config)
    yield


def _booking(day: int = 11, hour: int = 17, venue: str = "Court 2") -> dict[str, object]:
    return {
        "booking_id": str(uuid.uuid4()),
        "sport_name": "Badminton",
        "venue_name": venue,
        "start_time": f"2026-12-{day:02d}T{hour:02d}:00:00+05:30",
        "end_time": f"2026-12-{day:02d}T{hour + 1:02d}:00:00+05:30",
    }


def _cancel(
    cause: str,
    bookings: list[dict[str, object]],
    reason: str = "Maintenance",
    verified_until: date | None = None,
) -> RenderedEmail:
    if cause == CancellationCause.VERIFICATION_SHORTENED and verified_until is None:
        verified_until = date(2026, 12, 31)
    return render(
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
        {
            "student_name": "Asha Rao",
            "cause": cause,
            "reason": reason,
            "bookings": bookings,
            "verified_until": verified_until,
        },
    )


@pytest.mark.parametrize(
    ("days", "phrase"), [(0, "that's today"), (1, "that's tomorrow"), (30, "in 30 days")]
)
def test_expiring(days: int, phrase: str) -> None:
    mail = render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {"full_name": "Asha Rao", "verified_until": "2026-12-31", "days_left": days},
    )
    assert mail.subject == "Your sports booking access at Ahmedabad University ends on 31 Dec 2026"
    assert mail.text.startswith("Hi Asha,")
    assert phrase in mail.text
    assert "every 6 months" in mail.text
    assert "From 1 Jan 2027" in mail.text
    assert mail.html is not None and "/profile" in mail.html


def test_expiring_uses_configured_renewal_months() -> None:
    mail = render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {
            "full_name": "Asha Rao",
            "verified_until": "2026-12-31",
            "days_left": 30,
            "renewal_months": 12,
        },
    )

    assert "We check ID cards again every 12 months" in mail.text
    assert mail.html is not None and "every 12 months" in mail.html


def test_expiring_rejects_negative_days_without_echoing_payload() -> None:
    with pytest.raises(EmailRenderError) as caught:
        render(
            EmailTemplate.VERIFICATION_EXPIRING,
            {"full_name": "Secret Name", "verified_until": date(2026, 12, 31), "days_left": -1},
        )
    assert "Secret" not in str(caught.value)


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_cancel_every_cause_one_and_three(cause: CancellationCause) -> None:
    one = _cancel(cause, [_booking()])
    assert one.subject == "Your Badminton booking on Fri 11 Dec at 5:00 PM was cancelled"
    assert "- Badminton · Court 2 · Fri 11 Dec, 5:00\N{EN DASH}6:00 PM" in one.text
    assert "Reason: “Maintenance”" in one.text
    three = _cancel(cause, [_booking(11), _booking(12), _booking(13)])
    assert three.subject == "3 of your sports bookings at Ahmedabad University were cancelled"
    assert three.text.count("- Badminton") == 3
    rebook = cause in {"STAFF_CANCEL", "BLOCK", "COURT_CLOSED", "SPORT_CLOSED"}
    # Singular for one booking, plural for several (raters, 22 Dec 2026).
    assert ("This booking doesn't count towards your daily limit" in one.text) is rebook
    assert ("These bookings don't count towards your daily limit" in three.text) is rebook
    assert ("/book\n" in one.text) is rebook
    assert ("/my-bookings" in one.text) is not rebook


def test_cancel_intro_wording() -> None:
    assert (
        "closed Court 2 for bookings, so your booking" in _cancel("COURT_CLOSED", [_booking()]).text
    )
    mixed = _cancel("COURT_CLOSED", [_booking(venue="Court 1"), _booking(venue="Court 2")])
    assert "closed Court 1 and Court 2 for bookings, so these bookings" in mixed.text
    many = _cancel(
        "COURT_CLOSED", [_booking(venue=f"Court {n}", day=10 + n) for n in (5, 2, 4, 3, 1)]
    )
    assert "closed Court 1, Court 2 and 3 other courts for bookings, so these" in many.text
    assert (
        "closed Badminton for bookings, so your booking"
        in _cancel("SPORT_CLOSED", [_booking()]).text
    )
    assert (
        "closed Badminton for bookings, so these bookings"
        in _cancel("SPORT_CLOSED", [_booking(), _booking(12, venue="Court 3")]).text
    )
    for cause in (
        CancellationCause.VERIFICATION_SHORTENED,
        CancellationCause.ID_PHOTOS_DELETED,
        CancellationCause.ACCESS_REVOKED,
        CancellationCause.STAFF_REMOVED,
    ):
        assert "these bookings were cancelled" not in _cancel(cause, [_booking()]).text
    shortened = _cancel(CancellationCause.VERIFICATION_SHORTENED, [_booking()])
    assert "Your ID check now ends on 31 Dec 2026, so your booking was cancelled:" in shortened.text
    shortened_many = _cancel(CancellationCause.VERIFICATION_SHORTENED, [_booking(), _booking(12)])
    assert (
        "Your ID check now ends on 31 Dec 2026, so these bookings were cancelled:"
        in shortened_many.text
    )


def test_cancel_lists_at_most_20() -> None:
    mail = _cancel("BLOCK", [_booking(hour=6) for _ in range(MAX_LISTED_BOOKINGS + 5)])
    assert mail.text.count("- Badminton") == MAX_LISTED_BOOKINGS
    assert "…and 5 more — see My bookings" in mail.text


def test_cancel_escapes_html_and_leaks_no_ids() -> None:
    mail = _cancel("BLOCK", [_booking()], reason='<script>alert("x")</script>')
    assert mail.html is not None
    assert "<script>" not in mail.html and "&lt;script&gt;" in mail.html
    for part in (mail.text, mail.html):
        assert "booking_id" not in part and "Rao" not in part


def test_cancel_subject_has_no_reason_or_name_and_stays_one_line() -> None:
    mail = _cancel("STAFF_CANCEL", [_booking()], reason="secret reason")
    assert "secret" not in mail.subject and "Asha" not in mail.subject
    assert "\n" not in mail.subject


def test_cancel_rejects_empty_bookings_and_unknown_cause() -> None:
    for bad in (_cancel_args("BLOCK", []), _cancel_args("NOPE", [_booking()])):
        with pytest.raises(EmailRenderError):
            render(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, bad)


def test_shortened_verification_requires_new_end_date() -> None:
    with pytest.raises(EmailRenderError):
        render(
            EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
            _cancel_args(CancellationCause.VERIFICATION_SHORTENED, [_booking()]),
        )


def _cancel_args(cause: str, bookings: list[dict[str, object]]) -> dict[str, object]:
    return {"student_name": "A", "cause": cause, "reason": "r", "bookings": bookings}


def test_a_shortened_check_never_shows_the_stored_code_as_the_reason() -> None:
    """``VERIFICATION_EXPIRED`` is a code for My bookings to translate; the intro already says
    the new end date, so the email has no reason line instead of quoting the code (#42)."""
    mail = _cancel(
        CancellationCause.VERIFICATION_SHORTENED, [_booking()], reason="VERIFICATION_EXPIRED"
    )

    assert "VERIFICATION_EXPIRED" not in mail.text
    assert mail.html is not None and "VERIFICATION_EXPIRED" not in mail.html
    assert "Reason:" not in mail.text
    assert "Your ID check now ends on 31 Dec 2026" in mail.text


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_hostile_values_are_escaped_in_html_and_kept_verbatim_in_text(
    cause: CancellationCause, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Staff-typed reason, sport and court names and the Google name, for every cause (#77)."""
    monkeypatch.setattr(
        layout, "get_config", lambda: make_test_config(APP_BASE_URL="https://uat.example.org/")
    )
    reason = ("مرحبا 🏸 <b>x</b> & \u202egnp.exe ") * 15  # 30 lines' worth, RTL, emoji
    reason = reason[:500]
    booking = {
        **_booking(),
        "sport_name": "Badminton\r\nBcc: victim@example.com",
        "venue_name": '<img src=x onerror="alert(1)">',
    }
    mail = render(
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN,
        {
            "student_name": "\u202eAsha🏸 Rao",
            "cause": cause,
            "reason": reason,
            "bookings": [booking, {**booking, "booking_id": str(uuid.uuid4())}],
            "verified_until": date(2026, 12, 31),
        },
    )

    assert mail.html is not None
    assert "\r" not in mail.subject and "\n" not in mail.subject
    assert "<img src=x" not in mail.html and "<b>x</b>" not in mail.html
    assert "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;" in mail.html
    assert "Hi Asha🏸," in mail.text and "\u202e" not in mail.text.split("\n")[0]
    # The words as typed; the direction override (it would show the rest of the line backwards)
    # is dropped (F-10, 25 Dec 2026), as it already was from the name.
    assert "\u202e" not in mail.text and "\u202e" not in mail.html
    if cause is not CancellationCause.VERIFICATION_SHORTENED:
        assert f"Reason: “{reason.replace(chr(0x202E), '').strip()}”" in mail.text
    assert '<img src=x onerror="alert(1)">' in mail.text  # plain text is not HTML-escaped
    assert "https://uat.example.org/book" in mail.text or (
        "https://uat.example.org/my-bookings" in mail.text
    )
    assert "//book" not in mail.text and "//my-bookings" not in mail.text
