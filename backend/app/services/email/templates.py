"""Renderers for the ID decision (#76), access-expiring and booking-cancelled (#77) emails.

Each renderer writes plain-text paragraphs and hands them to ``layout.compose``, which builds the
text and HTML parts from the same lines with the shared header, button and footer. Subjects never
hold names or reasons, because they show on phone lock screens (the sport and day are not
personal). Staff-typed text (the reason, sport and court names) is escaped in HTML and never
reaches an error message.
"""

import re
from collections.abc import Mapping
from datetime import timedelta

from pydantic import BaseModel, ValidationError

from app.core.time import to_ist
from app.models.enums import EmailTemplate
from app.services.court_plan import court_names_phrase
from app.services.email.formatting import (
    first_name,
    format_date,
    format_day,
    format_short_date,
    format_slot,
    format_time,
    one_line,
)
from app.services.email.layout import compose, link
from app.services.email.payloads import (
    BookingCancelledByAdminPayload,
    CancelledBookingItem,
    VerificationApprovedPayload,
    VerificationExpiringPayload,
    VerificationRevokedPayload,
)
from app.services.email.render import EmailRenderError, RenderedEmail, register_renderer
from app.services.notifications import REJECTED_PATH, CancellationCause

MAX_LISTED_BOOKINGS = 20
_PLACEHOLDER = re.compile(r"\{(date|court|sport)\}")
# ``cancellation_reason`` stored by the expiry sweep and a shortened ID check (database.md).
VERIFICATION_EXPIRED_CODE = "VERIFICATION_EXPIRED"
# The quota line is only for causes where the student can book again (business-rules Rule 2).
_CAN_REBOOK = {
    CancellationCause.STAFF_CANCEL,
    CancellationCause.BLOCK,
    CancellationCause.COURT_CLOSED,
    CancellationCause.SPORT_CLOSED,
}
# The intro line of each cause: (one booking, several bookings). ``{date}`` is the new end date of
# a shortened ID check, ``{court}`` the closed court(s) ("Court 2", "Court 3 and Court 4") and
# ``{sport}`` the closed sport ("Badminton"). These are the words of the "Cancellation
# email wording" table in docs/03-architecture/booking-engine.md; a unit test compares the two.
CANCELLATION_INTROS: dict[CancellationCause, tuple[str, str]] = {
    CancellationCause.STAFF_CANCEL: (
        "The sports office cancelled your booking:",
        "The sports office cancelled these bookings:",
    ),
    CancellationCause.BLOCK: (
        "The sports office blocked a court you had booked, so your booking was cancelled:",
        "The sports office blocked a court you had booked, so these bookings were cancelled:",
    ),
    CancellationCause.VERIFICATION_SHORTENED: (
        "Your ID check now ends on {date}, so your booking was cancelled:",
        "Your ID check now ends on {date}, so these bookings were cancelled:",
    ),
    CancellationCause.COURT_CLOSED: (
        "The sports office has closed {court} for bookings, so your booking was cancelled:",
        "The sports office has closed {court} for bookings, so these bookings were cancelled:",
    ),
    CancellationCause.SPORT_CLOSED: (
        "The sports office has closed {sport} for bookings, so your booking was cancelled:",
        "The sports office has closed {sport} for bookings, so these bookings were cancelled:",
    ),
    CancellationCause.ID_PHOTOS_DELETED: (
        "Your ID photos were deleted, so your booking was cancelled:",
        "Your ID photos were deleted, so these bookings were cancelled:",
    ),
    CancellationCause.ACCESS_REVOKED: (
        "The sports office stopped your access, so your booking was cancelled:",
        "The sports office stopped your access, so these bookings were cancelled:",
    ),
    CancellationCause.STAFF_REMOVED: (
        "Your staff access was removed by the sports office, so your booking was cancelled:",
        "Your staff access was removed by the sports office, so these bookings were cancelled:",
    ),
}


def _parse[M: BaseModel](model: type[M], payload: Mapping[str, object]) -> M:
    try:
        return model.model_validate(payload)
    except ValidationError:
        # Not chained: pydantic's message quotes the payload values (names, reasons).
        raise EmailRenderError(f"Invalid payload for {model.__name__}.") from None


@register_renderer(EmailTemplate.VERIFICATION_EXPIRING)
def render_verification_expiring(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(VerificationExpiringPayload, payload)
    until = format_short_date(data.verified_until)
    after = data.verified_until + timedelta(days=1)
    when = {0: "that's today", 1: "that's tomorrow"}.get(data.days_left)
    when = when or f"in {data.days_left} days"
    months = f"{data.renewal_months} month" + ("s" if data.renewal_months != 1 else "")
    paragraphs = [
        f"Hi {first_name(data.full_name)},",
        f"You can book courts until {until} ({when}).",
        f"We check ID cards again every {months}, so courts are kept for current students.",
        "What happens next:\n"
        f"- Until {until} you can book as usual.\n"
        f"- From {format_short_date(after)} the app will ask you to re-check your ID: "
        "send new photos of both sides of your card. Staff usually approve within a few days.\n"
        "- If this date looks wrong, visit the sports office.",
        "You don't need to do anything today.",
    ]
    return compose(
        f"Your sports booking access at Ahmedabad University ends on {until}",
        paragraphs,
        ("Open Sports Booking", link("/profile")),
    )


def _line(b: CancelledBookingItem) -> str:
    span = format_slot(b.start_time, b.end_time)
    return f"- {one_line(b.sport_name)} · {one_line(b.venue_name)} · {span}"


def _intro(data: BookingCancelledByAdminPayload) -> str:
    one, several = CANCELLATION_INTROS[data.cause]
    until = ""
    if data.cause == CancellationCause.VERIFICATION_SHORTENED:
        if data.verified_until is None:
            raise EmailRenderError("Invalid payload for BookingCancelledByAdminPayload.")
        until = format_short_date(data.verified_until)
    # The names the student's own bookings carry: one court, or "Court 3 and Court 4".
    court = one_line(court_names_phrase(b.venue_name for b in data.bookings))
    sports = {b.sport_name for b in data.bookings}
    sport = one_line(next(iter(sports))) if len(sports) == 1 else "a sport"
    # One pass, not ``format`` or chained ``replace``: a name with braces comes out as typed.
    line = one if len(data.bookings) == 1 else several
    values = {"date": until, "court": court, "sport": sport}
    return _PLACEHOLDER.sub(lambda m: values[m[1]], line)


@register_renderer(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN)
def render_booking_cancelled_by_admin(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(BookingCancelledByAdminPayload, payload)
    bookings = data.bookings
    if len(bookings) == 1:
        first = bookings[0]
        start = to_ist(first.start_time)
        subject = (
            f"Your {one_line(first.sport_name)} booking on {format_day(start)} at "
            f"{format_time(start)} "
            "was cancelled"
        )
    else:
        subject = f"{len(bookings)} of your sports bookings at Ahmedabad University were cancelled"
    lines = [_line(b) for b in bookings[:MAX_LISTED_BOOKINGS]]
    if len(bookings) > MAX_LISTED_BOOKINGS:
        lines.append(f"…and {len(bookings) - MAX_LISTED_BOOKINGS} more — see My bookings")
    rebook = data.cause in _CAN_REBOOK
    paragraphs = [
        f"Hi {first_name(data.student_name)},",
        _intro(data),
        "\n".join(lines),
    ]
    if data.reason != VERIFICATION_EXPIRED_CODE:
        # The code is for My bookings to translate; the intro already says why (#42).
        paragraphs.append(f"Reason: “{one_line(data.reason)}”")
    if rebook:
        # Singular for one booking (raters, 22 Dec 2026: "These bookings" for a single one).
        which = "This booking doesn't" if len(bookings) == 1 else "These bookings don't"
        paragraphs.append(f"{which} count towards your daily limit, so you can book another time.")
    button = (
        ("Book another time", link("/book"))
        if rebook
        else ("See my bookings", link("/my-bookings"))
    )
    return compose(subject, paragraphs, button)


_REUPLOAD_TIPS = (
    "Sending new photos takes about a minute:\n"
    "- Fit all 4 corners of the card in the frame\n"
    "- Hold steady until the text is sharp\n"
    "- Avoid glare from lights or windows"
)


@register_renderer(EmailTemplate.VERIFICATION_APPROVED)
def render_verification_approved(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(VerificationApprovedPayload, payload)
    paragraphs = [
        f"Hi {first_name(data.full_name)},",
        "Good news: the sports office has checked your ID card. You can now book a court on "
        "the University's sports courts.",
        f"Your access lasts until {format_date(data.verified_until)}. We'll email you before it "
        "ends.",
        'Playing with friends? Book the court, then tap "Invite friends" to share the '
        "details. Your friends play on your court and don't need to book separately.",
    ]
    return compose(
        "You can now book sports courts at Ahmedabad University",
        paragraphs,
        ("Book a court", link("/book")),
    )


@register_renderer(EmailTemplate.VERIFICATION_REVOKED)
def render_verification_revoked(payload: Mapping[str, object]) -> RenderedEmail:
    """ID photos rejected or access stopped; new photos in the app or a visit to the office (H16).

    The reason is the exact sentence the student sees on /rejected: quoted, never re-worded, and
    never mapped from ``reason_code``.
    """
    data = _parse(VerificationRevokedPayload, payload)
    greeting = f"Hi {first_name(data.full_name)},"
    reupload = data.can_reupload
    if data.kind == "access_revoked":
        subject = "Your sports booking access at Ahmedabad University has been stopped"
        paragraphs = [
            greeting,
            "The sports office has stopped your access to Ahmedabad University Sports Booking, so "
            "you can't book courts for now.",
            f'Reason from the sports office:\n"{data.reason}"',
            (
                "If your details or ID card need updating, open the app and send new ID photos. "
                "If you think this is a mistake, visit the sports office."
                if reupload
                else "To get your access back, please visit the sports office."
            ),
        ]
        label = "Open Sports Booking"
    else:
        subject = (
            "Please send your ID card photos again"
            if reupload
            else "The sports office couldn't accept your ID card photos"
        )
        paragraphs = [
            greeting,
            "The sports office couldn't accept your ID card photos, so you can't book courts yet.",
            f'Message from the sports office:\n"{data.reason}"',
            (
                _REUPLOAD_TIPS
                if reupload
                else "Please visit the sports office to sort this out. You can't send new photos "
                "in the app for now."
            ),
        ]
        label = "Send new photos" if reupload else "Open Sports Booking"
    url = link(data.reupload_path if reupload else REJECTED_PATH)
    return compose(subject, paragraphs, (label, url))
