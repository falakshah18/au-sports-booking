"""Privacy notice bodies: ``GET /privacy`` and ``GET``/``POST /admin/privacy`` (21 Dec 2026)."""

import unicodedata
from typing import Annotated, Final

from pydantic import AfterValidator, BaseModel, ConfigDict, StrictStr, StringConstraints

from app.schemas.dates import IstDateTime
from app.schemas.text import clean_text_line

__all__ = [
    "BUILT_IN_PRIVACY_VERSION",
    "PRIVACY_BODY_MAX_LENGTH",
    "PRIVACY_BODY_MAX_RAW_LENGTH",
    "AdminPrivacy",
    "PrivacyNotice",
    "PublishPrivacyRequest",
]

PRIVACY_BODY_MAX_LENGTH: Final = 20_000
"""Longest notice, after cleaning (the built-in one is about 5,000 characters)."""
PRIVACY_BODY_MAX_RAW_LENGTH: Final = 50_000
"""Longest text accepted before cleaning: room for the spaces, blank lines and Windows line
endings cleaning removes. Cleaning is Python work on the event loop (about 2 s for a 1 MB body of
short lines, the most the API reads), so a longer body is refused on its length alone, before any
line is cleaned."""
BUILT_IN_PRIVACY_VERSION: Final = "built-in"
"""The ``version`` reported before the first publication: the app shows its built-in notice."""
BODY_REQUIRED_MESSAGE: Final = "Write the privacy notice before you publish it."
BODY_TOO_LONG_MESSAGE: Final = (
    f"Keep the privacy notice to {PRIVACY_BODY_MAX_LENGTH:,} characters or fewer."
)
BODY_PLAIN_TEXT_MESSAGE: Final = "Write the privacy notice as plain text."


def clean_body(value: str) -> str:
    """The notice as stored: Unix line endings, each line cleaned as plain text (no control or
    direction characters, ends trimmed), at most one blank line in a row, no blank lines at the
    start or end, composed (NFC), 1-20,000 characters. Raises ``ValueError`` (``422``)."""
    if len(value) > PRIVACY_BODY_MAX_RAW_LENGTH:
        raise ValueError(BODY_TOO_LONG_MESSAGE)
    lines: list[str] = []
    for raw in value.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        try:
            line = clean_text_line(raw)
        except ValueError as exc:
            raise ValueError(BODY_PLAIN_TEXT_MESSAGE) from exc
        if line or (lines and lines[-1]):
            lines.append(line)
    while lines and not lines[-1]:
        lines.pop()
    body = unicodedata.normalize("NFC", "\n".join(lines))
    if not body:
        raise ValueError(BODY_REQUIRED_MESSAGE)
    if len(body) > PRIVACY_BODY_MAX_LENGTH:
        raise ValueError(BODY_TOO_LONG_MESSAGE)
    return body


class PrivacyNotice(BaseModel):
    """``GET /privacy``: the published notice, or ``body: null`` (version ``built-in``) before the
    first publication, when the page shows its built-in text."""

    model_config = ConfigDict(extra="forbid")

    version: str
    body: str | None
    published_at: IstDateTime | None


class AdminPrivacy(PrivacyNotice):
    """``GET``/``POST /admin/privacy``: the notice as the editor sees it, and who published it."""

    published_by_name: str | None


class PublishPrivacyRequest(BaseModel):
    """Body of ``POST /admin/privacy``: the whole notice as text, and ``based_on_version``, the
    version the editor was opened on (``built-in`` before the first publication). When another
    version was published since, it is refused (``409 PRIVACY_VERSION_CHANGED``)."""

    model_config = ConfigDict(extra="forbid")

    based_on_version: Annotated[str, StringConstraints(strict=True, min_length=1, max_length=20)]
    body: Annotated[StrictStr, AfterValidator(clean_body)]
