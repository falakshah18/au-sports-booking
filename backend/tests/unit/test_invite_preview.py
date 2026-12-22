"""What an Invite friends link says before it is opened (``app.services.invite_preview``).

No database: strict parsing of ``venue`` and ``start``, the words ("Sat 19 Dec", "7 \u2013 8 PM"),
the links it builds, and the page, escaped, with nothing about who booked.
"""

import html
import re
from datetime import datetime
from html.parser import HTMLParser
from typing import Final
from urllib.parse import parse_qs, urlsplit

import pytest

from app.core.time import IST
from app.services.invite_preview import (
    GENERIC_TITLE,
    InviteSlot,
    book_path,
    card_url,
    invite_page_html,
    invite_url,
    parse_start,
    parse_venue,
    preview_text,
    public_host,
    short_day,
    time_range,
)

BASE: Final = "https://sportsbooking-ahduni.web.app"
SLOT: Final = InviteSlot(
    sport_id=1,
    sport="Badminton",
    venue_id=3,
    court="Court 3",
    start=datetime(2026, 12, 19, 19, 0, tzinfo=IST),
    end=datetime(2026, 12, 19, 20, 0, tzinfo=IST),
)


def ist(text: str) -> datetime:
    return datetime.fromisoformat(text).astimezone(IST)


# --- Parsing ---------------------------------------------------------------------------------


@pytest.mark.parametrize(("raw", "expected"), [("1", 1), ("42", 42), ("2147483647", 2147483647)])
def test_parse_venue_takes_plain_positive_ints(raw: str, expected: int) -> None:
    assert parse_venue(raw) == expected


@pytest.mark.parametrize(
    "raw",
    [None, "", "0", "-1", "+1", " 1", "1 ", "1.0", "1e3", "0x10", "2147483648", "9" * 11, "١٢",
     "1;DROP TABLE venues", "%31", "1\x00"],
)  # fmt: skip
def test_parse_venue_refuses_everything_else(raw: str | None) -> None:
    assert parse_venue(raw) is None


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("2026-12-19T19:00:00+05:30", "2026-12-19T19:00:00+05:30"),
        ("2026-12-19T19:00+05:30", "2026-12-19T19:00:00+05:30"),
        ("2026-12-19T13:30:00Z", "2026-12-19T19:00:00+05:30"),
        ("2026-12-19T13:30:00+00:00", "2026-12-19T19:00:00+05:30"),
        # A raw "+" in a pasted link arrives as a space.
        ("2026-12-19T19:00:00 05:30", "2026-12-19T19:00:00+05:30"),
        ("2026-12-19T19:00:00.000+05:30", "2026-12-19T19:00:00+05:30"),
    ],
)
def test_parse_start_reads_iso_with_an_offset_into_ist(raw: str, expected: str) -> None:
    parsed = parse_start(raw)
    assert parsed is not None
    assert parsed == ist(expected)
    assert parsed.utcoffset() == ist(expected).utcoffset()


@pytest.mark.parametrize(
    "raw",
    [
        None,
        "",
        "2026-12-19T19:00:00",  # no offset
        "2026-12-19",
        "2026-12-19 19:00:00+05:30",  # space for T
        "2026-02-30T19:00:00+05:30",  # no such day
        "2026-12-19T25:00:00+05:30",
        "2026-12-19T19:00:00+0530",
        "2026-12-19T19:00:00+05:30garbage",
        "<script>alert(1)</script>",
        "2026-12-19T19:00:00+05:30" + " " * 100,
        "9" * 10_000,
        "tomorrow",
        "١٢٠٢-12-19T19:00:00+05:30",
    ],
)
def test_parse_start_refuses_everything_else(raw: str | None) -> None:
    assert parse_start(raw) is None


# --- Words -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        ("2026-12-19T19:00:00+05:30", "2026-12-19T20:00:00+05:30", "7 \u2013 8 PM"),
        ("2026-12-19T19:30:00+05:30", "2026-12-19T20:30:00+05:30", "7:30 \u2013 8:30 PM"),
        ("2026-12-19T11:00:00+05:30", "2026-12-19T12:00:00+05:30", "11 AM \u2013 12 PM"),
        ("2026-12-19T08:00:00+05:30", "2026-12-19T09:30:00+05:30", "8 \u2013 9:30 AM"),
        ("2026-12-19T00:00:00+05:30", "2026-12-19T01:00:00+05:30", "12 \u2013 1 AM"),
        ("2026-12-19T13:30:00Z", "2026-12-19T14:30:00Z", "7 \u2013 8 PM"),  # written in IST
    ],
)
def test_time_range(start: str, end: str, expected: str) -> None:
    assert time_range(ist(start), ist(end)) == expected


def test_short_day_is_english_whatever_the_locale() -> None:
    assert short_day(ist("2026-12-19T19:00:00+05:30")) == "Sat 19 Dec"
    assert short_day(ist("2027-05-04T08:00:00+05:30")) == "Tue 4 May"


@pytest.mark.parametrize(
    ("base", "host"),
    [
        ("https://sportsbooking-ahduni.web.app", "sportsbooking-ahduni.web.app"),
        ("https://sportsbooking-ahduni.web.app/", "sportsbooking-ahduni.web.app"),
        ("http://localhost:5173", "localhost:5173"),
    ],
)
def test_the_printed_address_is_the_configured_host(base: str, host: str) -> None:
    assert public_host(base) == host


def test_preview_text_is_two_short_lines_and_names_only_the_slot() -> None:
    text = preview_text(SLOT)
    assert text.title == "Badminton, Sat 19 Dec, 7 \u2013 8 PM"
    assert len(text.title) <= 60
    assert text.description == (
        "You're invited to play. Court 3, University Centre, Level 1, Ahmedabad University."
    )
    assert text.alt == "Invite card: Badminton, Court 3, Sat 19 Dec, 7 \u2013 8 PM."


def test_preview_text_without_a_slot_is_the_apps_own() -> None:
    assert preview_text(None).title == GENERIC_TITLE


# --- Links -----------------------------------------------------------------------------------


def test_links_are_absolute_canonical_and_round_trip() -> None:
    url = urlsplit(invite_url(BASE + "/", SLOT))
    assert (url.scheme, url.netloc, url.path) == (
        "https",
        "sportsbooking-ahduni.web.app",
        "/invite",
    )
    assert parse_qs(url.query) == {"venue": ["3"], "start": ["2026-12-19T19:00:00+05:30"]}
    picture = urlsplit(card_url(BASE, SLOT))
    assert picture.path == "/invite/card.jpg"
    assert parse_qs(picture.query) == parse_qs(url.query)
    assert card_url(BASE, None) == BASE + "/invite/card.jpg"


def test_people_go_to_the_book_pages_deep_link() -> None:
    target = urlsplit(book_path(SLOT))
    assert target.path == "/book"
    assert parse_qs(target.query) == {
        "sport": ["1"],
        "venue": ["3"],
        "start": ["2026-12-19T19:00:00+05:30"],
    }
    assert book_path(None) == "/book"


# --- The page --------------------------------------------------------------------------------


class _Meta(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.meta: dict[str, str] = {}
        self.tags: list[str] = []
        self.links: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.tags.append(tag)
        values = {k: v or "" for k, v in attrs}
        key = values.get("property") or values.get("name") or values.get("http-equiv")
        if tag == "meta" and key:
            self.meta[key] = values.get("content", "")
        if tag == "a":
            self.links.append(values.get("href", ""))


def _parse(page: str) -> _Meta:
    parser = _Meta()
    parser.feed(page)
    return parser


def test_the_page_has_every_preview_tag() -> None:
    page = _parse(invite_page_html(SLOT, BASE))
    m = page.meta
    assert m["og:title"] == "Badminton, Sat 19 Dec, 7 \u2013 8 PM"
    assert m["og:description"].startswith("You're invited to play. Court 3")
    assert m["og:url"] == invite_url(BASE, SLOT)
    assert m["og:image"] == card_url(BASE, SLOT)
    assert m["og:image"].startswith("https://")
    assert (m["og:image:width"], m["og:image:height"], m["og:image:type"]) == (
        "1200",
        "630",
        "image/jpeg",
    )
    assert m["og:site_name"] == "Ahmedabad University Sports Booking"
    assert m["twitter:card"] == "summary_large_image"
    assert m["twitter:image"] == m["og:image"]
    assert m["robots"] == "noindex"
    assert m["refresh"] == "0; url=" + book_path(SLOT)
    assert page.links == [book_path(SLOT)]


def test_the_page_has_no_script_and_no_outside_resource() -> None:
    page = invite_page_html(SLOT, BASE)
    parsed = _parse(page)
    assert "script" not in parsed.tags
    assert not {"img", "link", "iframe", "style", "form", "object"} & set(parsed.tags)
    assert "on" not in {attr[:2] for attr in re.findall(r"\s([a-z-]+)=", page)}


@pytest.mark.parametrize("slot", [SLOT, None], ids=["slot", "generic"])
def test_no_preview_calls_the_university_au(slot: InviteSlot | None) -> None:
    """Owner, 22 Dec 2026: it is always "Ahmedabad University", never "AU", in anything shown."""
    page = invite_page_html(slot, BASE)
    text = preview_text(slot)
    for shown in (page, text.title, text.description, text.alt, *_parse(page).meta.values()):
        assert re.search(r"\bAU\b", shown) is None, shown
    assert "Ahmedabad University" in page


def test_a_page_without_a_slot_is_generic_and_sends_people_to_book() -> None:
    page = _parse(invite_page_html(None, BASE))
    assert page.meta["og:title"] == GENERIC_TITLE
    assert page.meta["og:image"] == BASE + "/invite/card.jpg"
    assert page.meta["og:url"] == BASE + "/"
    assert page.meta["refresh"] == "0; url=/book"


@pytest.mark.parametrize(
    ("sport", "court"),
    [
        ("<script>alert(1)</script>", "Court 1"),
        ('Badminton" onload="alert(1)', "Court '1'"),
        ("</title><script>x</script>", "<img src=x onerror=alert(1)>"),
        ("A & B", "&lt;already&gt;"),
    ],
)
def test_every_value_is_escaped(sport: str, court: str) -> None:
    slot = InviteSlot(1, sport, 3, court, SLOT.start, SLOT.end)
    page = invite_page_html(slot, BASE)
    parsed = _parse(page)
    assert "script" not in parsed.tags
    assert "img" not in parsed.tags
    assert "<script>" not in page
    assert html.escape(sport, quote=True) in page
    # What a crawler reads back is the name itself.
    assert parsed.meta["og:title"].startswith(sport.strip())


def test_the_page_never_says_who_booked_or_whether_the_slot_is_taken() -> None:
    page = invite_page_html(SLOT, BASE).lower()
    for word in ("booked by", "@", "email", "full", "free", "available", "taken", "student"):
        assert word not in page, word
