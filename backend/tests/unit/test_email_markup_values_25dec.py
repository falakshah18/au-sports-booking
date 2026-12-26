"""Markup and line breaks in every user-controlled value of every email (F-10, 25 Dec 2026).

A cross-browser tester saved a sport named ``<b>Squash</b>``: the pages show it as text (React
escapes it), and these tests check the emails do too. Every value a person types or Google sends
reaches an email through one of four templates: sport and court names, the student's name, the
staff member's reason. Whatever they hold:

- the HTML part has no tag or attribute the layout did not write: the value is shown as text, not
  markup, and not dropped;
- the subject stays one line of printable text (no line break of any kind, no control character,
  no direction override that would show the rest of the line backwards on a lock screen);
- the plain-text part keeps its shape: the same number of lines as with a plain value, so a value
  can never add a line, a fake header or a fake signature;
- the MIME message builds (no header injection) and carries no header the value tried to add.
"""

import re
import uuid
from collections.abc import Callable, Iterator
from datetime import date
from email import message_from_bytes
from email.policy import default
from html.parser import HTMLParser

import pytest

from app.core.config import AppConfig
from app.models.enums import EmailTemplate
from app.services.email import layout
from app.services.email import templates as _templates  # noqa: F401  (registers the renderers)
from app.services.email.formatting import one_line
from app.services.email.render import RenderedEmail, render
from app.services.email.smtp import SmtpSettings, build_message
from app.services.notifications import CancellationCause
from tests.conftest import make_test_config

BASE = "https://sports.example.test"

PLAIN = "Squash"
HOSTILE = [
    "<b>Squash</b>",
    '<script>alert("x")</script>',
    '"><img src=x onerror=alert(1)>',
    "Squash' onmouseover='alert(1)",
    "&lt;b&gt;already escaped&lt;/b&gt;",
    "Squash\r\nBcc: victim@example.com",
    "Squash\nSubject: hijacked",
    "Squash\u2028Line separator\u2029Paragraph",
    "Squash\x85Next line\x0bTab\x0cFeed",
    "Squash\u202egnp.exe",
    "Squash\u2066isolate\u2069 \u202aembed\u202c \u202boverride\u202d",
    "Squash\x00\x1b[31mred",
    "<!-- comment --><style>body{display:none}</style>",
]

# Every tag the shared layout writes (layout.py): nothing else may appear in an HTML part.
LAYOUT_TAGS = {"html", "head", "meta", "title", "body", "table", "tr", "td", "div", "p", "br", "a"}
LINE_BREAKS = re.compile(r"[\r\n\x0b\x0c\x1c-\x1e\x85\u2028\u2029]")
CONTROLS = re.compile(r"[\x00-\x09\x0b-\x1f\x7f-\x9f]")
DIRECTION_CONTROLS = re.compile(r"[\u202a-\u202e\u2066-\u2069]")


@pytest.fixture(autouse=True)
def config(monkeypatch: pytest.MonkeyPatch) -> Iterator[AppConfig]:
    cfg = make_test_config(APP_BASE_URL=BASE + "/")
    monkeypatch.setattr(layout, "get_config", lambda: cfg)
    yield cfg


class _Markup(HTMLParser):
    """Collects the tags, attributes and visible text of an HTML part."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.tags: set[str] = set()
        self.attributes: list[tuple[str, str, str | None]] = []
        self.comments: list[str] = []
        self.text: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.tags.add(tag)
        self.attributes.extend((tag, name, value) for name, value in attrs)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self.handle_starttag(tag, attrs)

    def handle_comment(self, data: str) -> None:
        self.comments.append(data)

    def handle_data(self, data: str) -> None:
        self.text.append(data)


def _markup(mail: RenderedEmail) -> _Markup:
    assert mail.html is not None
    parser = _Markup()
    parser.feed(mail.html)
    parser.close()
    return parser


def _booking(sport: str = "Badminton", court: str = "Court 2", day: int = 11) -> dict[str, object]:
    return {
        "booking_id": str(uuid.uuid4()),
        "sport_name": sport,
        "venue_name": court,
        "start_time": f"2026-12-{day:02d}T17:00:00+05:30",
        "end_time": f"2026-12-{day:02d}T18:00:00+05:30",
    }


def _cancelled(
    cause: CancellationCause, *, sport: str = "Badminton", court: str = "Court 2", **fields: object
) -> RenderedEmail:
    payload: dict[str, object] = {
        "student_name": "Asha Rao",
        "cause": cause,
        "reason": "Court maintenance",
        "bookings": [_booking(sport, court)],
        "verified_until": date(2026, 12, 20),
        **fields,
    }
    return render(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, payload)


def _cancelled_two(cause: CancellationCause, value: str) -> RenderedEmail:
    """Two bookings: the list lines, the plural intro and the count subject."""
    payload: dict[str, object] = {
        "student_name": value,
        "cause": cause,
        "reason": value,
        "bookings": [_booking(value, value, 11), _booking(value, "Court 3", 12)],
        "verified_until": date(2026, 12, 20),
    }
    return render(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, payload)


def _revoked(kind: str, value: str) -> RenderedEmail:
    return render(
        EmailTemplate.VERIFICATION_REVOKED,
        {
            "full_name": value,
            # The reason must keep 5 visible characters: the value is quoted after a fixed start.
            "reason": f"Photo unclear: {value}",
            "reason_code": "PHOTO_UNCLEAR",
            "reupload_path": "/onboarding/photos",
            "kind": kind,
        },
    )


def _approved(value: str) -> RenderedEmail:
    return render(
        EmailTemplate.VERIFICATION_APPROVED, {"full_name": value, "verified_until": "2027-06-30"}
    )


def _expiring(value: str) -> RenderedEmail:
    return render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {"full_name": value, "verified_until": "2026-12-31", "days_left": 3},
    )


# Every template and every user-controlled field, each as one function of the value.
EMAILS: dict[str, Callable[[str], RenderedEmail]] = {
    **{
        f"cancelled-{cause.value}-sport": (lambda v, c=cause: _cancelled(c, sport=v))
        for cause in CancellationCause
    },
    **{
        f"cancelled-{cause.value}-court": (lambda v, c=cause: _cancelled(c, court=v))
        for cause in CancellationCause
    },
    "cancelled-student-name": lambda v: _cancelled(CancellationCause.STAFF_CANCEL, student_name=v),
    "cancelled-reason": lambda v: _cancelled(CancellationCause.BLOCK, reason=v),
    **{
        f"cancelled-two-{cause.value}": (lambda v, c=cause: _cancelled_two(c, v))
        for cause in CancellationCause
    },
    "revoked-id_rejected": lambda v: _revoked("id_rejected", v),
    "revoked-access_revoked": lambda v: _revoked("access_revoked", v),
    "approved": _approved,
    "expiring": _expiring,
}


@pytest.mark.parametrize("hostile", HOSTILE)
@pytest.mark.parametrize("email", list(EMAILS))
def test_the_html_part_has_only_the_layouts_markup(email: str, hostile: str) -> None:
    mail = EMAILS[email](hostile)
    markup = _markup(mail)

    assert markup.tags <= LAYOUT_TAGS, f"{email}: tags {markup.tags - LAYOUT_TAGS}"
    assert markup.comments == []
    for tag, name, value in markup.attributes:
        assert not name.startswith("on"), f"{email}: {tag} has {name}"
        if name == "href":
            assert value is not None and value.startswith(BASE + "/"), f"{email}: href {value}"


@pytest.mark.parametrize("email", list(EMAILS))
def test_markup_in_a_value_is_shown_as_text(email: str) -> None:
    """``<b>Squash</b>`` reads ``<b>Squash</b>``: escaped, not dropped and not bold."""
    mail = EMAILS[email]("<b>Squash</b>")
    visible = "".join(_markup(mail).text)
    assert mail.html is not None

    # A name shows as its first word ("Hi <b>Squash</b>,"), everything else in full.
    assert "<b>Squash</b>" in visible
    assert "&lt;b&gt;Squash&lt;/b&gt;" in mail.html
    assert "<b>" not in mail.html
    # The text part keeps the characters as typed: plain text has nothing to escape.
    assert "<b>Squash</b>" in mail.text and "&lt;" not in mail.text


@pytest.mark.parametrize("hostile", HOSTILE)
@pytest.mark.parametrize("email", list(EMAILS))
def test_the_subject_stays_one_line_of_printable_text(email: str, hostile: str) -> None:
    subject = EMAILS[email](hostile).subject

    assert not LINE_BREAKS.search(subject), f"{email}: {subject!r}"
    assert not CONTROLS.search(subject), f"{email}: {subject!r}"
    assert not DIRECTION_CONTROLS.search(subject), f"{email}: {subject!r}"
    assert subject.isprintable(), f"{email}: {subject!r}"


@pytest.mark.parametrize("hostile", HOSTILE)
@pytest.mark.parametrize("email", list(EMAILS))
def test_the_text_part_keeps_its_lines(email: str, hostile: str) -> None:
    plain = EMAILS[email](PLAIN).text
    mail = EMAILS[email](hostile).text

    assert len(mail.split("\n")) == len(plain.split("\n")), f"{email}: {mail!r}"
    assert "\r" not in mail
    for line in mail.split("\n"):
        assert not LINE_BREAKS.search(line), f"{email}: {line!r}"
        assert not CONTROLS.search(line), f"{email}: {line!r}"
        assert not DIRECTION_CONTROLS.search(line), f"{email}: {line!r}"
    # The footer is the email's own: a value cannot add a second signature line.
    assert mail.count("\n-- \n") == 1


@pytest.mark.parametrize("hostile", HOSTILE)
@pytest.mark.parametrize("email", list(EMAILS))
def test_the_message_builds_without_an_extra_header(email: str, hostile: str) -> None:
    settings = SmtpSettings(host="smtp.test", port=25, security="none", from_address="a@b.test")
    message = build_message(settings, "student@ahduni.edu.in", EMAILS[email](hostile))

    # Read back as a mail server would: only the headers the sender wrote, each once. (A body
    # line may start with "Bcc:" after a quoted-printable soft break: that is text, not a header.)
    parsed = message_from_bytes(message.as_bytes(), policy=default)
    assert [name.lower() for name in parsed] == [
        "from",
        "to",
        "subject",
        "mime-version",
        "content-type",
    ]
    assert parsed["Subject"] == message["Subject"]
    assert not LINE_BREAKS.search(str(parsed["Subject"]))


def test_one_line_drops_direction_controls_and_keeps_joiners() -> None:
    assert one_line("Squash\u202egnp\u2066x\u2069 \u202aa\u202b\u202c\u202d\u2067\u2068b") == (
        "Squashgnpx ab"
    )
    # Joiners stay: a family emoji (ZWJ) and a Devanagari conjunct (ZWJ) read as typed.
    assert one_line("👨\u200d👩\u200d👧 क्\u200dष") == "👨\u200d👩\u200d👧 क्\u200dष"
