"""``GET /terms`` response body: the current version of the terms and conditions (#150, G27)."""

import unicodedata
from typing import Annotated, Final, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictStr,
    StringConstraints,
    field_validator,
)

from app.schemas.dates import IstDateTime
from app.schemas.text import clean_text_line
from app.services.terms import LOCKED_RULES, TERMS_VERSION_MAX_LENGTH

__all__ = [
    "TERMS_RULES_MAX_COUNT",
    "TERMS_RULE_MAX_LENGTH",
    "AcceptTermsRequest",
    "AdminTerms",
    "PublishTermsRequest",
    "TermsResponse",
]

TERMS_RULE_MAX_LENGTH: Final = 500
"""Longest single rule (sentence), after trimming."""
TERMS_RULES_MAX_COUNT: Final = 40
"""Most rules in one version (a typo guard; the page is a short list)."""
RULE_REQUIRED_MESSAGE: Final = "Write each rule as a sentence, or remove the empty line."
RULE_TOO_LONG_MESSAGE: Final = f"Keep each rule to {TERMS_RULE_MAX_LENGTH} characters or fewer."
RULE_PLAIN_TEXT_MESSAGE: Final = "Write the rules as plain text."
ONLY_LOCKED_RULES_MESSAGE: Final = "Write at least one rule."


class TermsResponse(BaseModel):
    """The text a student accepts before they send ID photos (every time), and its version.

    ``rules`` are plain sentences, shown as a list (never HTML). The terms page adds the link to
    the privacy notice (#103). A student accepts by sending ``terms_accepted=true`` with
    ``terms_version = version`` to ``POST /me/terms``.
    """

    model_config = ConfigDict(extra="forbid")

    version: str
    rules: list[str]


class AcceptTermsRequest(BaseModel):
    """Body of ``POST /me/terms``: the student ticked "I have read and agree" (#150, ADR-014).

    ``terms_accepted`` must be the JSON value ``true``, ``terms_version`` the version the
    student was shown (``GET /terms``) and ``privacy_version`` the privacy notice version they were
    shown (``GET /me`` ``terms.privacy_current_version``, the same as ``GET /privacy``; product
    owner, 22 Dec 2026): the one tick agrees to both. Anything else is ``422 VALIDATION_ERROR``.
    A version that is not the current one is ``400 INVALID_ONBOARDING`` (the service checks it).
    """

    model_config = ConfigDict(extra="forbid")

    terms_accepted: Literal[True]
    terms_version: Annotated[
        str, StringConstraints(strict=True, min_length=1, max_length=TERMS_VERSION_MAX_LENGTH)
    ]
    # ``users.privacy_version`` is VARCHAR(20) too (migration 0028).
    privacy_version: Annotated[
        str, StringConstraints(strict=True, min_length=1, max_length=TERMS_VERSION_MAX_LENGTH)
    ]

    @field_validator("terms_accepted", mode="before")
    @classmethod
    def _json_true_only(cls, value: object) -> object:
        # Not "true", 1 or 1.0: only the JSON value true is a tick.
        if value is not True:
            raise ValueError("Tick the box to accept the terms and conditions.")
        return value


def clean_rule(value: str) -> str:
    """One rule as stored: composed (NFC), trimmed, 1-500 characters of plain text.

    Plain-text hygiene (``clean_text_line``: lone surrogates, direction controls and control
    characters are refused; invisible characters at the ends are trimmed), then the length limit.
    Raises ``ValueError`` (``422 VALIDATION_ERROR``) with a sentence the editor can show.
    """
    try:
        text = clean_text_line(value)
    except ValueError as exc:
        raise ValueError(RULE_PLAIN_TEXT_MESSAGE) from exc
    if not text:
        raise ValueError(RULE_REQUIRED_MESSAGE)
    if len(text) > TERMS_RULE_MAX_LENGTH:
        raise ValueError(RULE_TOO_LONG_MESSAGE)
    return unicodedata.normalize("NFC", text)


def without_locked_rules(rules: list[str]) -> list[str]:
    """The editable rules: ``rules`` without any copy of a locked rule (decided 16 Dec 2026).

    The locked rules are not part of the editable list; the server puts them first in every
    version, so a client that sends one (anywhere, or twice) changes nothing. Only the exact
    sentence (after cleaning) is a copy: a changed one is an ordinary rule. Raises ``ValueError``
    when nothing else is left.
    """
    editable = [rule for rule in rules if rule not in LOCKED_RULES]
    if not editable:
        raise ValueError(ONLY_LOCKED_RULES_MESSAGE)
    return editable


class PublishTermsRequest(BaseModel):
    """Body of ``POST /admin/terms``: the full list of editable rules to publish as a new version
    (any locked rules, none since #291, are added first by the server), and
    ``based_on_version``: the version the editor was opened on. When another version was published
    since, the publication is refused (``409 TERMS_VERSION_CHANGED``, decided 16 Dec 2026)."""

    model_config = ConfigDict(extra="forbid")

    based_on_version: Annotated[
        str, StringConstraints(strict=True, min_length=1, max_length=TERMS_VERSION_MAX_LENGTH)
    ]

    rules: Annotated[
        list[Annotated[StrictStr, AfterValidator(clean_rule)]],
        Field(max_length=TERMS_RULES_MAX_COUNT),
        AfterValidator(without_locked_rules),
    ]


class AdminTerms(BaseModel):
    """The rules students agree to now, for ``GET``/``POST /admin/terms``.

    ``locked_rules`` (empty today) would come first for students and can't be edited;
    ``rules`` are the editable ones, in order. ``published_at`` and ``published_by_name`` are
    ``null`` for the built-in first version.
    """

    model_config = ConfigDict(extra="forbid")

    version: str
    locked_rules: list[str]
    rules: list[str]
    published_at: IstDateTime | None
    published_by_name: str | None
