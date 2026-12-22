"""What an Invite friends link shows before anyone opens it (link previews, ADR-018).

A student shares ``<APP_BASE_URL>/invite?venue=<court id>&start=<ISO start>``. Chat apps fetch
that address without a cookie and read the ``og:`` tags of the small page built here; people who
open it are sent straight on to ``/book?sport=…&venue=…&start=…``, which rings the slot.

The link names a court and a time, and that is all a preview says: the sport, the court, where
it is, the day and the time. Never who booked, whether anyone booked, or whether the time is still
free; the page is the same for every slot of an open court, booked or not.

The parameters are checked strictly (``parse_venue``, ``parse_start``); anything that does not
name an open court of an open sport and the start of one of its slots inside a sane range gives
the generic preview of the app, never an error.
"""

import html
import re
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Final
from urllib.parse import urlencode, urlsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from app.core.time import IST
from app.models.sport import Sport, Venue
from app.repositories.system_settings import get_system_settings
from app.services.invite_card import InviteCard, clean, sport_meta
from app.services.slots import SettingsSnapshot, generate_windows

INVITE_PATH: Final = "/invite"
CARD_PATH: Final = "/invite/card.jpg"

PG_INT_MAX: Final = 2**31 - 1
MAX_PARAM_LENGTH: Final = 64
DAYS_BACK: Final = 30
"""A link stays readable for a month after its day (chats are scrolled back)."""
DAYS_AHEAD: Final = 180
"""Far beyond any booking window: a later start is not a real slot."""

# ASCII digits only: \d would also take "١٢" (Arabic-Indic), which int() reads as 12.
_VENUE: Final = re.compile(r"[0-9]{1,10}")
# ISO 8601 date-time with a UTC offset, as the API writes it: 2026-12-19T19:00:00+05:30.
_START: Final = re.compile(
    r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}"  # date and hour:minute
    r"(?::\d{2}(?:\.\d{1,6})?)?"  # optional seconds and fraction
    r"(?:Z|[+-]\d{2}:\d{2})",  # the offset, required
    re.ASCII,
)

EN_DASH: Final = "\u2013"
_DAYS: Final = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
_MONTHS: Final = (
    "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
)  # fmt: skip

SITE_NAME: Final = "Ahmedabad University Sports Booking"
GENERIC_TITLE: Final = "Book a court at Ahmedabad University"
GENERIC_DESCRIPTION: Final = (
    "Badminton, squash, futsal, cricket and more on campus. "
    "Sign in with your Ahmedabad University account to book."
)


def parse_venue(raw: str | None) -> int | None:
    """A court id: a plain positive integer that fits PostgreSQL's INTEGER, else None."""
    if raw is None or not _VENUE.fullmatch(raw):
        return None
    value = int(raw)
    return value if 0 < value <= PG_INT_MAX else None


def parse_start(raw: str | None) -> datetime | None:
    """An ISO 8601 date-time with an offset, as an aware IST datetime, else None.

    A ``+`` pasted into a link without encoding arrives as a space: it is put back (like
    ``parseDeepLink`` in the SPA). No other spelling is accepted.
    """
    if raw is None or len(raw) > MAX_PARAM_LENGTH:
        return None
    value = re.sub(r" (\d{2}:\d{2})$", r"+\1", raw.strip())
    if not _START.fullmatch(value):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone(IST)


@dataclass(frozen=True, slots=True)
class InviteSlot:
    """A real slot of an open court, as far as a link may tell."""

    sport_id: int
    sport: str
    venue_id: int
    court: str
    start: datetime  # IST
    end: datetime  # IST


async def find_invite_slot(
    session: AsyncSession, venue_id: int | None, start: datetime | None, today: date
) -> InviteSlot | None:
    """The slot the link names, or None when it names nothing real.

    Real means: the court and its sport are open, the day is no more than ``DAYS_BACK`` days ago
    and no more than ``DAYS_AHEAD`` days ahead, and ``start`` is the start of one of the day's
    slot windows or a block-granularity step inside one (a slot left after a block).
    """
    if venue_id is None or start is None:
        return None
    if not today - timedelta(days=DAYS_BACK) <= start.date() <= today + timedelta(days=DAYS_AHEAD):
        return None
    if start.second or start.microsecond:
        return None
    venue = await session.scalar(
        select(Venue)
        .options(joinedload(Venue.sport))
        .join(Sport, Venue.sport_id == Sport.id)
        .where(Venue.id == venue_id, Venue.is_active.is_(True), Sport.is_active.is_(True))
    )
    if venue is None:
        return None
    settings = await get_system_settings(session)
    windows = generate_windows(
        start.date(), SettingsSnapshot.from_row(settings), venue.sport.slot_duration_override
    )
    step = timedelta(minutes=settings.block_granularity_mins)
    for window in windows:
        if window.start <= start < window.end and (start - window.start) % step == timedelta(0):
            return InviteSlot(
                sport_id=venue.sport.id,
                sport=venue.sport.name,
                venue_id=venue.id,
                court=venue.name,
                start=start,
                end=window.end,
            )
    return None


# --- Words ---------------------------------------------------------------------------------------


def short_day(moment: datetime) -> str:
    """The day as ``Sat 19 Dec``, in English whatever the server's locale."""
    return f"{_DAYS[moment.weekday()]} {moment.day} {_MONTHS[moment.month - 1]}"


def _clock(moment: datetime) -> tuple[str, str]:
    hour = moment.hour % 12 or 12
    text = str(hour) if moment.minute == 0 else f"{hour}:{moment.minute:02d}"
    return text, "AM" if moment.hour < 12 else "PM"


def time_range(start: datetime, end: datetime) -> str:
    """``7 - 8 PM``, ``7:30 - 8:30 PM``, ``11 AM - 12 PM`` (IST; written with an en dash)."""
    (a, a_half), (b, b_half) = _clock(start.astimezone(IST)), _clock(end.astimezone(IST))
    return (
        f"{a} {EN_DASH} {b} {b_half}"
        if a_half == b_half
        else f"{a} {a_half} {EN_DASH} {b} {b_half}"
    )


def public_host(base_url: str) -> str:
    """The host people see printed on the card: ``APP_BASE_URL`` without the scheme."""
    parts = urlsplit(base_url.strip())
    return parts.netloc or base_url.strip().removeprefix("https://").removeprefix("http://")


def card_for(slot: InviteSlot, base_url: str) -> InviteCard:
    return InviteCard(
        sport=slot.sport,
        court=slot.court,
        day=short_day(slot.start),
        time=time_range(slot.start, slot.end),
        address=public_host(base_url),
    )


def _query(slot: InviteSlot) -> dict[str, str]:
    return {"venue": str(slot.venue_id), "start": slot.start.isoformat()}


def invite_url(base_url: str, slot: InviteSlot) -> str:
    """The canonical link of a slot (``og:url``)."""
    return f"{base_url.rstrip('/')}{INVITE_PATH}?{urlencode(_query(slot))}"


def card_url(base_url: str, slot: InviteSlot | None) -> str:
    """The absolute address of the preview picture."""
    base = base_url.rstrip("/") + CARD_PATH
    return f"{base}?{urlencode(_query(slot))}" if slot else base


def book_path(slot: InviteSlot | None) -> str:
    """Where a person is sent: the Book page's old Invite friends deep link (BookPage.tsx)."""
    if slot is None:
        return "/book"
    return "/book?" + urlencode({"sport": str(slot.sport_id), **_query(slot)})


@dataclass(frozen=True, slots=True)
class PreviewText:
    title: str
    description: str
    alt: str


def preview_text(slot: InviteSlot | None) -> PreviewText:
    """``og:title`` fits two lines of a chat bubble: "Badminton, Sat 19 Dec, 7 - 8 PM"."""
    if slot is None:
        return PreviewText(
            GENERIC_TITLE, GENERIC_DESCRIPTION, "Sports Booking, Ahmedabad University"
        )
    sport, court = clean(slot.sport, 60), clean(slot.court, 60)
    when = f"{short_day(slot.start)}, {time_range(slot.start, slot.end)}"
    where = sport_meta(sport).where
    place = f"{court}, {where}" if where else court
    return PreviewText(
        title=f"{sport}, {when}",
        description=f"You're invited to play. {place}, Ahmedabad University.",
        alt=f"Invite card: {sport}, {court}, {when}.",
    )


def invite_page_html(slot: InviteSlot | None, base_url: str) -> str:
    """The page chat apps read and people pass through. Every value is HTML-escaped; no script
    (a meta refresh and a plain link send people on)."""
    text = preview_text(slot)
    url = invite_url(base_url, slot) if slot else base_url.rstrip("/") + "/"
    target = book_path(slot)

    def e(value: str) -> str:
        return html.escape(value, quote=True)

    meta = [
        ("property", "og:type", "website"),
        ("property", "og:site_name", SITE_NAME),
        ("property", "og:title", text.title),
        ("property", "og:description", text.description),
        ("property", "og:url", url),
        ("property", "og:image", card_url(base_url, slot)),
        ("property", "og:image:type", "image/jpeg"),
        ("property", "og:image:width", "1200"),
        ("property", "og:image:height", "630"),
        ("property", "og:image:alt", text.alt),
        ("name", "twitter:card", "summary_large_image"),
        ("name", "twitter:title", text.title),
        ("name", "twitter:description", text.description),
        ("name", "twitter:image", card_url(base_url, slot)),
        ("name", "description", text.description),
        ("name", "robots", "noindex"),
    ]
    tags = "\n".join(f'<meta {kind}="{e(key)}" content="{e(value)}">' for kind, key, value in meta)
    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>{e(text.title)}</title>
{tags}
<meta http-equiv="refresh" content="0; url={e(target)}">
</head>
<body>
<h1>{e(text.title)}</h1>
<p>{e(text.description)}</p>
<p><a href="{e(target)}">Open Ahmedabad University Sports Booking</a></p>
</body>
</html>
"""
