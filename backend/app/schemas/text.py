"""Plain-text hygiene shared by request schemas that take free text (terms rules, #89).

The checks are the ones every text a staff member types gets: lone surrogates and direction
controls are refused, the text is composed (Unicode NFC) and spaces and invisible characters are
trimmed from both ends (joiners inside are kept, as Gujarati, Hindi and emoji need them), and a
control character left inside is refused, not removed.
"""

import unicodedata
from typing import Final

from app.schemas.admin_users import BLANK_CHARACTERS

__all__ = ["PLAIN_TEXT_MESSAGE", "clean_text_line"]

PLAIN_TEXT_MESSAGE: Final = "Write this as plain text."

# Direction controls (embeddings, overrides, isolates) can make a text display backwards in a list
# and the Activity log; none of them is ever needed, so they are refused.
_DIRECTION_CONTROLS: Final = frozenset("\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")


def _is_invisible(ch: str) -> bool:
    """A character that draws nothing: a format character (category ``Cf``: zero-width spaces and
    joiners, BOM, soft hyphen, direction marks) or a blank letter (Hangul filler, braille blank).
    """
    return unicodedata.category(ch) == "Cf" or ch in BLANK_CHARACTERS


def _trim(text: str) -> str:
    """``text`` without spaces or invisible characters at either end (joiners inside are kept)."""
    start, end = 0, len(text)
    while start < end and (text[start].isspace() or _is_invisible(text[start])):
        start += 1
    while end > start and (text[end - 1].isspace() or _is_invisible(text[end - 1])):
        end -= 1
    return text[start:end]


def clean_text_line(value: str) -> str:
    """``value`` composed (NFC) and trimmed, as plain single-line-safe text, possibly empty.

    Lone surrogates (a JSON ``"\\ud800"`` escape, which cannot be stored as UTF-8) and direction
    controls anywhere, and control characters left inside, raise ``ValueError``.
    """
    if any(unicodedata.category(ch) == "Cs" or ch in _DIRECTION_CONTROLS for ch in value):
        raise ValueError(PLAIN_TEXT_MESSAGE)
    text = _trim(unicodedata.normalize("NFC", value))
    if any(unicodedata.category(ch) == "Cc" for ch in text):
        raise ValueError(PLAIN_TEXT_MESSAGE)
    return text
