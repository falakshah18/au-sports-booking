"""The privacy notice body a Super admin publishes: cleaning and validation (21 Dec 2026).

``clean_body`` (``app/schemas/privacy.py``) runs on ``POST /admin/privacy`` before anything is
written; ``PublishPrivacyRequest`` is the whole request body. No database needed.
"""

from typing import Any

import pytest
from pydantic import ValidationError

from app.schemas import privacy as privacy_schema
from app.schemas.privacy import (
    BODY_PLAIN_TEXT_MESSAGE,
    BODY_REQUIRED_MESSAGE,
    BODY_TOO_LONG_MESSAGE,
    BUILT_IN_PRIVACY_VERSION,
    PRIVACY_BODY_MAX_LENGTH,
    AdminPrivacy,
    PrivacyNotice,
    PublishPrivacyRequest,
    clean_body,
)


def _refused(value: str) -> str:
    with pytest.raises(ValueError) as error:
        clean_body(value)
    return str(error.value)


# --- cleaning ------------------------------------------------------------------------------------


def test_windows_and_old_mac_line_endings_become_unix() -> None:
    assert clean_body("## Who we are\r\nThe Sports Office.\rSecond line.") == (
        "## Who we are\nThe Sports Office.\nSecond line."
    )


def test_each_line_is_trimmed_of_spaces_tabs_and_invisible_characters_at_its_ends() -> None:
    assert clean_body("  ## Heading \t\n\u200b- a bullet\ufeff \n\u00a0text\u00a0") == (
        "## Heading\n- a bullet\ntext"
    )


def test_runs_of_blank_lines_collapse_to_one_and_the_ends_lose_theirs() -> None:
    raw = "\n\n \n## One\n\n\n\n   \n\u200b\nTwo\n\n\nThree\n\n \n"

    assert clean_body(raw) == "## One\n\nTwo\n\nThree"


def test_the_text_is_composed() -> None:
    assert clean_body("Cafe\u0301") == "Caf\u00e9"


def test_joiners_inside_a_line_are_kept() -> None:
    """Gujarati, Hindi and emoji need zero-width joiners inside a word."""
    gujarati = "ક્\u200dષ"
    family = "\U0001f468\u200d\U0001f469\u200d\U0001f467"

    assert clean_body(f"{gujarati} {family}") == f"{gujarati} {family}"


def test_html_is_kept_as_plain_text() -> None:
    """The page renders the body as text, never HTML, so the server stores it as written."""
    markup = "<script>alert(1)</script> & <b>bold</b> &amp; [link](javascript:alert(1))"

    assert clean_body(markup) == markup


def test_a_clean_text_is_unchanged() -> None:
    text = "## Who we are\nThe Sports Office.\n\n- One\n- Two"

    assert clean_body(text) == text
    assert clean_body(clean_body(text)) == text


# --- refused ------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("", id="empty"),
        pytest.param("\n\n\n", id="only-newlines"),
        pytest.param("  \r\n\t\r\n \u00a0 ", id="only-blank-lines"),
        pytest.param("\u200b\n\ufeff\n\u2060", id="only-invisible-lines"),
    ],
)
def test_empty_text_is_refused(value: str) -> None:
    assert _refused(value) == BODY_REQUIRED_MESSAGE


@pytest.mark.parametrize(
    "value",
    [
        pytest.param("a\x00b", id="nul"),
        pytest.param("a\tb", id="tab-inside-a-line"),
        pytest.param("a\x0bb", id="vertical-tab"),
        pytest.param("a\x0cb", id="form-feed"),
        pytest.param("a\x7fb", id="del"),
        pytest.param("a\x85b", id="next-line-c1"),
        pytest.param("a\x1bb", id="escape"),
        pytest.param("Safe\u202eexe.txt", id="right-to-left-override"),
        pytest.param("a\u202ab", id="left-to-right-embedding"),
        pytest.param("a\u2066b\u2069", id="isolates"),
        pytest.param("\u202e", id="only-a-direction-control"),
        pytest.param("ok\n\u202e", id="direction-control-on-its-own-line"),
        pytest.param("a\ud800b", id="lone-surrogate"),
    ],
)
def test_control_and_direction_characters_are_refused(value: str) -> None:
    assert _refused(value) == BODY_PLAIN_TEXT_MESSAGE


def test_the_limit_is_counted_after_cleaning() -> None:
    at_limit = "x" * PRIVACY_BODY_MAX_LENGTH

    assert clean_body(at_limit) == at_limit
    # Trailing spaces and Windows line endings do not count.
    lines = ["x" * 99] * 200
    assert len("\n".join(lines)) == PRIVACY_BODY_MAX_LENGTH - 1
    assert clean_body("  \r\n".join(lines) + "  ") == "\n".join(lines)
    assert _refused(at_limit + "x") == BODY_TOO_LONG_MESSAGE


def test_characters_outside_the_basic_plane_count_once() -> None:
    assert len(clean_body("\U0001f3f8" * PRIVACY_BODY_MAX_LENGTH)) == PRIVACY_BODY_MAX_LENGTH
    assert _refused("\U0001f3f8" * (PRIVACY_BODY_MAX_LENGTH + 1)) == BODY_TOO_LONG_MESSAGE


def test_a_huge_body_is_refused_before_any_line_is_cleaned(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Cleaning is Python work on the event loop: about 2 s for a 1 MB request (the API's body
    cap) of short lines, 8 s for 3 MB. A body far past anything the editor sends is refused on
    its length first, even when cleaning would have shrunk it under the limit (here a million
    blank lines)."""
    calls = 0
    original = privacy_schema.clean_text_line  # type: ignore[attr-defined]

    def counting(value: str) -> str:
        nonlocal calls
        calls += 1
        return original(value)

    monkeypatch.setattr(privacy_schema, "clean_text_line", counting)

    for huge in ("a" + "\n" * 1_000_000 + "b", "ab\n" * 1_000_000, "x" * 5_000_000):
        assert _refused(huge) == BODY_TOO_LONG_MESSAGE
    assert calls == 0


def test_raw_text_up_to_the_raw_limit_is_still_cleaned() -> None:
    """The raw limit leaves room for what cleaning removes (spaces, blank lines, CRLF)."""
    raw_limit = privacy_schema.PRIVACY_BODY_MAX_RAW_LENGTH
    assert raw_limit >= 2 * PRIVACY_BODY_MAX_LENGTH
    padded = "x" * PRIVACY_BODY_MAX_LENGTH + " " * (raw_limit - PRIVACY_BODY_MAX_LENGTH)

    assert clean_body(padded) == "x" * PRIVACY_BODY_MAX_LENGTH
    assert _refused(padded + " ") == BODY_TOO_LONG_MESSAGE


# --- the request body -----------------------------------------------------------------------------


def _request(**fields: Any) -> PublishPrivacyRequest:
    return PublishPrivacyRequest.model_validate(
        {"based_on_version": BUILT_IN_PRIVACY_VERSION, "body": "## Hi\nText.", **fields}
    )


def test_a_good_request_is_cleaned() -> None:
    request = _request(body="  ## Hi \r\n\r\n\r\nText. ")

    assert request.body == "## Hi\n\nText."
    assert request.based_on_version == "built-in"


@pytest.mark.parametrize(
    "fields",
    [
        pytest.param({"based_on_version": ""}, id="empty-version"),
        pytest.param({"based_on_version": "x" * 21}, id="version-too-long"),
        pytest.param({"based_on_version": 20261222}, id="version-a-number"),
        pytest.param({"based_on_version": None}, id="version-null"),
        pytest.param({"body": 42}, id="body-a-number"),
        pytest.param({"body": ["## Hi"]}, id="body-a-list"),
        pytest.param({"body": None}, id="body-null"),
        pytest.param({"body": b"## Hi"}, id="body-bytes"),
        pytest.param({"version": "2026-12-22"}, id="extra-version"),
        pytest.param({"published_by": "someone"}, id="extra-publisher"),
    ],
)
def test_bad_requests_are_refused(fields: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        _request(**fields)


@pytest.mark.parametrize("missing", ["based_on_version", "body"])
def test_both_fields_are_required(missing: str) -> None:
    fields = {"based_on_version": "built-in", "body": "Text."}
    del fields[missing]

    with pytest.raises(ValidationError):
        PublishPrivacyRequest.model_validate(fields)


def test_a_version_at_twenty_characters_is_accepted() -> None:
    assert _request(based_on_version="2026-12-22.123456789").based_on_version == (
        "2026-12-22.123456789"
    )


def test_the_public_answer_never_names_the_publisher() -> None:
    assert set(PrivacyNotice.model_fields) == {"version", "body", "published_at"}
    assert set(AdminPrivacy.model_fields) == {
        "version",
        "body",
        "published_at",
        "published_by_name",
    }
