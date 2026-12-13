"""Renderers for the ID decision (#76), access-expiring and booking-cancelled (#77) emails.

Plain text is the source of truth; the HTML part is the same lines, escaped. Subjects never hold
names or reasons (the sport and day are not personal). Staff-typed text (the reason, sport and
court names) is escaped in HTML and never reaches an error message.
"""

import re
from collections.abc import Mapping
from datetime import date, datetime, timedelta
from html import escape

from pydantic import BaseModel, ValidationError

from app.core.config import get_config
from app.core.time import to_ist
from app.models.enums import EmailTemplate
from app.services.email.payloads import (
    BookingCancelledByAdminPayload,
    CancelledBookingItem,
    VerificationApprovedPayload,
    VerificationExpiringPayload,
    VerificationRevokedPayload,
)
from app.services.email.render import EmailRenderError, RenderedEmail, register_renderer
from app.services.notifications import CancellationCause

MAX_LISTED_BOOKINGS = 20
# The quota line is only for causes where the student can book again (business-rules Rule 2).
_CAN_REBOOK = {
    CancellationCause.STAFF_CANCEL,
    CancellationCause.BLOCK,
    CancellationCause.COURT_CLOSED,
}
_SINGLE_INTRO = {
    CancellationCause.STAFF_CANCEL: "The sports office cancelled your booking:",
    CancellationCause.BLOCK: (
        "The sports office blocked a court you had booked, so your booking was cancelled:"
    ),
    CancellationCause.VERIFICATION_SHORTENED: (
        "Your ID check now ends on {until}, so your booking was cancelled:"
    ),
    CancellationCause.ID_PHOTOS_DELETED: (
        "Your ID photos were deleted, so your booking was cancelled:"
    ),
    CancellationCause.ACCESS_REVOKED: (
        "The sports office stopped your access, so your booking was cancelled:"
    ),
    CancellationCause.STAFF_REMOVED: (
        "Your staff access was removed by the sports office, so your booking was cancelled:"
    ),
}
_PLURAL_INTRO = {
    CancellationCause.STAFF_CANCEL: "The sports office cancelled these bookings:",
    CancellationCause.BLOCK: (
        "The sports office blocked a court you had booked, so these bookings were cancelled:"
    ),
    CancellationCause.VERIFICATION_SHORTENED: (
        "Your ID check end date was changed, so these bookings were cancelled:"
    ),
    CancellationCause.ID_PHOTOS_DELETED: (
        "Your ID photos were deleted, so these bookings were cancelled:"
    ),
    CancellationCause.ACCESS_REVOKED: (
        "The sports office stopped your access, so these bookings were cancelled:"
    ),
    CancellationCause.STAFF_REMOVED: (
        "Your staff access was removed by the sports office, so these bookings were cancelled:"
    ),
}


def _parse[M: BaseModel](model: type[M], payload: Mapping[str, object]) -> M:
    try:
        return model.model_validate(payload)
    except ValidationError:
        # Not chained: pydantic's message quotes the payload values (names, reasons).
        raise EmailRenderError(f"Invalid payload for {model.__name__}.") from None


def _one_line(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _first_name(full_name: str | None) -> str:
    parts = (full_name or "").split()
    return parts[0] if parts else "there"


def _day(d: date | datetime) -> str:
    return f"{d:%a} {d.day} {d:%b}"


def _time(dt: datetime) -> str:
    return f"{dt.hour % 12 or 12}:{dt:%M} {dt:%p}"


def _link(path: str) -> str:
    return get_config().APP_BASE_URL.rstrip("/") + path


def _html(paragraphs: list[str], button: tuple[str, str]) -> str:
    body = "".join(
        f'<p style="margin:0 0 12px">{escape(p)}</p>'.replace("\n", "<br>") for p in paragraphs
    )
    label, url = button
    return (
        '<div style="font-family:Arial,sans-serif;font-size:15px;color:#222;max-width:560px">'
        f"{body}"
        f'<p><a href="{escape(url, quote=True)}" style="background:#1a56db;color:#fff;'
        'padding:10px 18px;border-radius:6px;text-decoration:none;display:inline-block">'
        f"{escape(label)}</a></p></div>"
    )


@register_renderer(EmailTemplate.VERIFICATION_EXPIRING)
def render_verification_expiring(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(VerificationExpiringPayload, payload)
    until = f"{data.verified_until.day} {data.verified_until:%b %Y}"
    after = data.verified_until + timedelta(days=1)
    when = {0: "that's today", 1: "that's tomorrow"}.get(data.days_left)
    when = when or f"in {data.days_left} days"
    months = f"{data.renewal_months} month" + ("s" if data.renewal_months != 1 else "")
    paragraphs = [
        f"Hi {_first_name(data.full_name)},",
        f"You can book courts until {until} ({when}).",
        f"We check ID cards again every {months}, so courts are kept for current students.",
        "What happens next:\n"
        f"- Until {until} you can book as usual.\n"
        f"- From {after.day} {after:%b %Y} the app will ask you to re-check your ID: confirm "
        "your programme and year, and send new photos of both sides of your card. Staff usually "
        "approve within a few days.\n"
        "- If this date looks wrong, visit the sports office.",
        "You don't need to do anything today.",
    ]
    url = _link("/profile")
    text = "\n\n".join(paragraphs) + f"\n\nOpen AU Sports Booking: {url}\n"
    return RenderedEmail(
        subject=f"Your AU sports booking access ends on {until}",
        text=text,
        html=_html(paragraphs, ("Open AU Sports Booking", url)),
    )


def _line(b: CancelledBookingItem) -> str:
    start, end = to_ist(b.start_time), to_ist(b.end_time)
    begin = _time(start)
    if start.strftime("%p") == end.strftime("%p"):
        begin = begin[:-3]  # "5:00-6:00 PM", but "11:00 AM-12:00 PM"
    span = f"{_day(start)}, {begin}\N{EN DASH}{_time(end)}"
    return f"- {_one_line(b.sport_name)} · {_one_line(b.venue_name)} · {span}"


def _intro(data: BookingCancelledByAdminPayload) -> str:
    many = len(data.bookings) > 1
    if data.cause == CancellationCause.VERIFICATION_SHORTENED:
        if data.verified_until is None:
            raise EmailRenderError("Invalid payload for BookingCancelledByAdminPayload.")
        until = f"{data.verified_until.day} {data.verified_until:%b %Y}"
        if many:
            return f"Your ID check now ends on {until}, so these bookings were cancelled:"
        return _SINGLE_INTRO[data.cause].format(until=until)
    if data.cause == CancellationCause.COURT_CLOSED:
        venues = {b.venue_name for b in data.bookings}
        court = _one_line(next(iter(venues))) if len(venues) == 1 else "a court"
        return f"The sports office has closed {court} for bookings, so " + (
            "these bookings were cancelled:" if many else "your booking was cancelled:"
        )
    return (_PLURAL_INTRO if many else {**_PLURAL_INTRO, **_SINGLE_INTRO})[data.cause]


@register_renderer(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN)
def render_booking_cancelled_by_admin(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(BookingCancelledByAdminPayload, payload)
    bookings = data.bookings
    if len(bookings) == 1:
        first = bookings[0]
        start = to_ist(first.start_time)
        subject = (
            f"Your {_one_line(first.sport_name)} booking on {_day(start)} at {_time(start)} "
            "was cancelled"
        )
    else:
        subject = f"{len(bookings)} of your AU sports bookings were cancelled"
    lines = [_line(b) for b in bookings[:MAX_LISTED_BOOKINGS]]
    if len(bookings) > MAX_LISTED_BOOKINGS:
        lines.append(f"…and {len(bookings) - MAX_LISTED_BOOKINGS} more — see My bookings")
    rebook = data.cause in _CAN_REBOOK
    paragraphs = [
        f"Hi {_first_name(data.student_name)},",
        _intro(data),
        "\n".join(lines),
        f"Reason: “{_one_line(data.reason)}”",
    ]
    if rebook:
        paragraphs.append(
            "These bookings don't count towards your daily limit, so you can book another time."
        )
    label, url = (
        ("Book another time", _link("/book"))
        if rebook
        else ("See my bookings", _link("/my-bookings"))
    )
    return RenderedEmail(
        subject=subject,
        text="\n\n".join(paragraphs) + f"\n\n{label}: {url}\n",
        html=_html(paragraphs, (label, url)),
    )


_REUPLOAD_TIPS = (
    "Sending new photos takes about a minute:\n"
    "- Fit all 4 corners of the card in the frame\n"
    "- Hold steady until the text is sharp\n"
    "- Avoid glare from lights or windows"
)


@register_renderer(EmailTemplate.VERIFICATION_APPROVED)
def render_verification_approved(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(VerificationApprovedPayload, payload)
    until = f"{data.verified_until.day} {data.verified_until:%B %Y}"
    paragraphs = [
        f"Hi {_first_name(data.full_name)},",
        "Good news: the sports office has checked your ID card. You can now book a spot on "
        "AU's sports courts.",
        f"Your access lasts until {until}. We'll email you before it ends.",
        'Playing with friends? Book your spot, then tap "Invite friends" to send them the '
        "link. Each friend books their own spot.",
    ]
    url = _link("/book")
    return RenderedEmail(
        subject="You can now book AU sports courts",
        text="\n\n".join(paragraphs) + f"\n\nBook a court: {url}\n",
        html=_html(paragraphs, ("Book a court", url)),
    )


@register_renderer(EmailTemplate.VERIFICATION_REVOKED)
def render_verification_revoked(payload: Mapping[str, object]) -> RenderedEmail:
    data = _parse(VerificationRevokedPayload, payload)
    # The reason is the exact sentence the student sees on /rejected: quoted, never re-worded.
    if data.kind == "access_revoked":
        subject = "Your AU sports booking access has been stopped"
        paragraphs = [
            f"Hi {_first_name(data.full_name)},",
            "The sports office has stopped your access to AU Sports Booking, so you can't book "
            "courts for now.",
            f'Reason from the sports office:\n"{data.reason}"',
            "If your details or ID card need updating, open the app and send new ID photos. "
            "If you think this is a mistake, visit the sports office.",
        ]
        label = "Open AU Sports Booking"
    else:
        subject = "Please send your AU ID photos again"
        paragraphs = [
            f"Hi {_first_name(data.full_name)},",
            "The sports office couldn't accept your ID card photos, so you can't book courts yet.",
            f'Message from the sports office:\n"{data.reason}"',
            _REUPLOAD_TIPS,
        ]
        label = "Send new photos"
    url = _link(data.reupload_path)
    return RenderedEmail(
        subject=subject,
        text="\n\n".join(paragraphs) + f"\n\n{label}: {url}\n",
        html=_html(paragraphs, (label, url)),
    )
