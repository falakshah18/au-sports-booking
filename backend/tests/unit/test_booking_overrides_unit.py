"""``cancel_reason`` (#57; R1, H22) and the optional no-show note (#56), no database."""

import pytest

from app.core.errors import ApiError
from app.schemas.booking_override import (
    CANCEL_REASON_MAX_LENGTH,
    CANCEL_REASON_MIN_LENGTH,
    NOTE_MAX_LENGTH,
)
from app.services.booking_overrides import cancel_reason, no_show_note

GUJARATI = "\u0a95\u0acb\u0ab0\u0acd\u0a9f \u0aac\u0a82\u0aa7"  # "court closed", with a virama


def test_limits_are_the_decided_ones() -> None:
    assert (CANCEL_REASON_MIN_LENGTH, CANCEL_REASON_MAX_LENGTH, NOTE_MAX_LENGTH) == (5, 500, 500)


@pytest.mark.parametrize(
    "reason",
    [
        None,
        "",
        "    ",
        "abcd",
        "\u200b\u200c\u200d\u2060\ufeff" * 3,
        "\u3164\u115f\u2800\u034f\uffa0",  # Hangul fillers, braille blank, grapheme joiner
        "a\u200bb\u200bc\u200bd",
        "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069abcd",
        "\x00\x07\x1b\x7fabcd",
        "x" * 501,
        " " * 10 + "x" * 501,
        "\ud800abcde",
        "abcde\udfff",
    ],
)
def test_refused(reason: str | None) -> None:
    with pytest.raises(ApiError) as caught:
        cancel_reason(reason)

    assert (caught.value.status_code, caught.value.error_code) == (400, "INVALID_OVERRIDE")


@pytest.mark.parametrize(
    ("reason", "cleaned"),
    [
        ("abcde", "abcde"),
        ("x" * 500, "x" * 500),
        ("\t\n x" + "y" * 499 + " \r\n", "x" + "y" * 499),  # 500 once trimmed
        ("Court\r\n\r\nlights\t\tbroken", "Court lights broken"),
        ("\u200bCourt lights broken\ufeff", "Court lights broken"),
        ("a\u200db\u200cc d e", "a\u200db\u200cc d e"),  # joiners inside are kept
        (GUJARATI, GUJARATI),
    ],
)
def test_cleaned(reason: str, cleaned: str) -> None:
    assert cancel_reason(reason) == cleaned


@pytest.mark.parametrize(
    ("note", "kept"),
    [
        (None, None),
        ("", None),
        ("   \u200b\u200d  ", None),  # nothing visible: no note
        ("left\n\nearly", "left early"),
        ("left\x00 early", "left early"),
        ("\u202eleft early", "left early"),
        ("x" * 500, "x" * 500),
        ("ok", "ok"),  # a note has no minimum length
    ],
)
def test_no_show_note_is_cleaned_and_optional(note: str | None, kept: str | None) -> None:
    assert no_show_note(note) == kept


@pytest.mark.parametrize("note", ["x" * 501, "left \ud800 early"])
def test_no_show_note_refused(note: str) -> None:
    with pytest.raises(ApiError) as caught:
        no_show_note(note)

    assert (caught.value.status_code, caught.value.error_code) == (400, "INVALID_OVERRIDE")
