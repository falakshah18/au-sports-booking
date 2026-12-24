"""The #77 wording is one thing: the template, the docs table and the text snapshots agree.

The audit found "Your ID check end date was changed" in a copy block while the trigger table and
the template said "Your ID check now ends on {date}". The docs table in
``docs/03-architecture/booking-engine.md`` ("Cancellation email wording") is the written copy; the
tests here render every cause and every ``days_left`` and compare with it, and pin each intro
line independently, so a wording change must touch the code, the docs and the snapshots together.
"""

import re
from collections.abc import Iterator
from datetime import date
from pathlib import Path

import pytest

from app.models.enums import EmailTemplate
from app.services.email import layout, preview, templates
from app.services.email.render import RenderedEmail, render
from app.services.notifications import CancellationCause
from tests.conftest import make_test_config

DOC = Path(__file__).resolve().parents[3] / "docs" / "03-architecture" / "booking-engine.md"
SNAPSHOTS = Path(__file__).resolve().parents[1] / "email" / "snapshots"
UNTIL = date(2026, 12, 31)
UNTIL_TEXT = "31 Dec 2026"

# The agreed intro line of each cause: (one booking, several bookings). ``{date}`` is the new end
# date of a shortened ID check, ``{court}`` the closed court(s) and ``{sport}`` the closed sport.
INTROS = {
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
CAN_REBOOK = {
    CancellationCause.STAFF_CANCEL,
    CancellationCause.BLOCK,
    CancellationCause.COURT_CLOSED,
    CancellationCause.SPORT_CLOSED,
}


@pytest.fixture(autouse=True)
def _fixed_config(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setattr(layout, "get_config", lambda: make_test_config(APP_BASE_URL=preview.BASE))
    yield


def _cancel(cause: CancellationCause, count: int) -> RenderedEmail:
    payload = preview.sample_payload(
        EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, cause=cause, bookings=count
    )
    payload["verified_until"] = UNTIL
    if cause is CancellationCause.COURT_CLOSED:
        for item in payload["bookings"]:
            item["venue_name"] = "Court 4"
    return render(EmailTemplate.BOOKING_CANCELLED_BY_ADMIN, payload)


def _intro_line(mail: RenderedEmail) -> str:
    """The second paragraph of the text part: the line between the greeting and the list."""
    return mail.text.split("\n\n")[1]


def _fill(line: str) -> str:
    return (
        line.replace("{date}", UNTIL_TEXT)
        .replace("{court}", "Court 4")
        .replace("{sport}", "Badminton")
    )


def test_every_cause_has_an_agreed_intro() -> None:
    assert set(INTROS) == set(CancellationCause)


@pytest.mark.parametrize("cause", list(CancellationCause))
@pytest.mark.parametrize("count", [1, 2, 3])
def test_the_intro_of_every_cause_and_count(cause: CancellationCause, count: int) -> None:
    one, several = INTROS[cause]

    assert _intro_line(_cancel(cause, count)) == _fill(one if count == 1 else several)


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_the_shortened_date_is_the_only_new_information_in_an_intro(
    cause: CancellationCause,
) -> None:
    """A date appears in the intro of a shortened ID check and nowhere else."""
    for count in (1, 3):
        has_date = UNTIL_TEXT in _intro_line(_cancel(cause, count))
        assert has_date is (cause is CancellationCause.VERIFICATION_SHORTENED)


def test_the_renderer_has_one_intro_per_cause_and_no_second_wording() -> None:
    """The template keeps one table, whose lines are the ones the renderer sends."""
    table = templates.CANCELLATION_INTROS

    assert set(table) == set(CancellationCause)
    assert {cause: tuple(pair) for cause, pair in table.items()} == INTROS


def test_no_stale_wording_is_left_in_the_template_source() -> None:
    source = Path(templates.__file__).read_text(encoding="utf-8")

    assert "end date was changed" not in source


# --- The docs table ------------------------------------------------------------------------

_SECTION = re.compile(
    r"^#{2,4} Cancellation email wording \(#77\)\n(?P<body>.*?)(?=^#{1,4} |\Z)", re.M | re.S
)
_ROW = re.compile(r"^\| `(?P<key>[A-Z_0-9a-z ]+)` \|(?P<cells>.*)\|\s*$", re.M)


def _doc_rows() -> dict[str, list[str]]:
    match = _SECTION.search(DOC.read_text(encoding="utf-8"))
    assert match, "booking-engine.md has no 'Cancellation email wording (#77)' section"
    rows: dict[str, list[str]] = {}
    for row in _ROW.finditer(match["body"]):
        rows[row["key"]] = [cell.strip().strip("`") for cell in row["cells"].split("|")]
    return rows


def test_the_docs_table_lists_every_cause_in_the_agreed_words() -> None:
    rows = _doc_rows()

    for cause, (one, several) in INTROS.items():
        assert cause.value in rows, f"{cause.value} is missing from the docs table"
        cells = rows[cause.value]
        # Cells are quoted with typographic quotes in the docs so that "{court}" reads as a name.
        assert cells[0].strip('“”"') == one
        assert cells[1].strip('“”"') == several


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_the_docs_table_agrees_with_the_rendered_email(cause: CancellationCause) -> None:
    cells = _doc_rows()[cause.value]
    one, several = (_fill(c.strip('“”"')) for c in cells[:2])

    assert _intro_line(_cancel(cause, 1)) == one
    assert _intro_line(_cancel(cause, 2)) == several
    mail = _cancel(cause, 1)
    # "This booking doesn't count" for one, "These bookings don't count" for several.
    quota = "count towards your daily limit" in mail.text
    assert (cells[2] == "yes") is quota
    assert (cells[2] == "yes") is (cause in CAN_REBOOK)
    button = "Book another time" if cause in CAN_REBOOK else "See my bookings"
    assert cells[3] == button
    assert f"\n{button}: " in mail.text


@pytest.mark.parametrize(
    ("days", "phrase"),
    [(0, "that's today"), (1, "that's tomorrow"), (2, "in 2 days"), (30, "in 30 days")],
)
def test_the_reminder_says_when_in_the_documented_words(days: int, phrase: str) -> None:
    rows = _doc_rows()
    key = {0: "days_left 0", 1: "days_left 1"}.get(days, "days_left 2 or more")
    documented = rows[key][0].replace("{days_left}", str(days))
    payload = preview.sample_payload(EmailTemplate.VERIFICATION_EXPIRING, days_left=days)
    mail = render(EmailTemplate.VERIFICATION_EXPIRING, payload)

    assert documented == phrase
    assert f"You can book courts until 30 Jun 2027 ({phrase})." in mail.text


@pytest.mark.parametrize(("months", "words"), [(1, "1 month"), (2, "2 months"), (6, "6 months")])
def test_the_reminder_names_the_renewal_period_singular_or_plural(months: int, words: str) -> None:
    mail = render(
        EmailTemplate.VERIFICATION_EXPIRING,
        {
            "full_name": "Asha Rao",
            "verified_until": UNTIL,
            "days_left": 5,
            "renewal_months": months,
        },
    )

    assert f"We check ID cards again every {words}, so courts" in mail.text


# --- The snapshots say the same -----------------------------------------------------------


@pytest.mark.parametrize("cause", list(CancellationCause))
def test_the_text_snapshots_carry_the_agreed_intro(cause: CancellationCause) -> None:
    for count, index in ((1, 0), (3, 1)):
        path = SNAPSHOTS / f"cancelled_{cause.value.lower()}_{count}.txt"
        line = (
            INTROS[cause][index]
            .replace("{date}", "20 Dec 2026")
            .replace("{court}", "Court 4")
            .replace("{sport}", "Badminton")
        )

        assert f"\n\n{line}\n\n" in path.read_text(encoding="utf-8")
