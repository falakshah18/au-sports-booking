"""Plain-sentence error summaries and the CLI's address masking (#81)."""

import pytest

from app.services.email.sender import classify_smtp_reply
from app.services.email_outbox_admin import (
    ERROR_SUMMARIES,
    UNKNOWN_ERROR_SUMMARY,
    summarize_error,
)
from app.worker.outbox import format_last_error
from app.worker.outbox_cli import build_parser, mask_email


def test_no_error_has_no_summary() -> None:
    assert summarize_error(None) is None
    assert summarize_error("") is None


@pytest.mark.parametrize(
    ("code", "text", "expected"),
    [
        (550, "5.1.1 user unknown", "The mail server didn't accept this address"),
        (451, "try later", "Couldn't reach the mail server"),
        (550, "5.4.5 Daily user sending limit exceeded", "The mailbox's daily limit was reached"),
        (535, "bad credentials", "The mail server refused our sign-in"),
    ],
)
def test_summary_follows_the_stored_error_class_and_never_echoes_the_server(
    code: int, text: str, expected: str
) -> None:
    stored = format_last_error(classify_smtp_reply(code, text))

    summary = summarize_error(stored)

    assert summary == expected
    assert text not in (summary or "")


def test_an_unknown_error_class_gets_the_generic_sentence() -> None:
    assert summarize_error(format_last_error(ConnectionResetError("secret@x.in"))) == (
        UNKNOWN_ERROR_SUMMARY
    )


def test_every_known_class_has_a_sentence() -> None:
    assert set(ERROR_SUMMARIES) == {
        "PermanentEmailError",
        "TemporaryEmailError",
        "QuotaExceededError",
        "SmtpAuthError",
        "EmailRenderError",
    }


def test_mask_email_keeps_the_first_letter_and_the_domain() -> None:
    assert mask_email("riya.shah@ahduni.edu.in") == "r***@ahduni.edu.in"


def test_the_retry_command_needs_an_id_or_all_failed_with_since() -> None:
    parser = build_parser()
    assert parser.parse_args(["retry", "--all-failed", "--since", "2026-12-01"]).all_failed
    with pytest.raises(SystemExit):
        parser.parse_args(["retry", "--all-failed", "--since", "not-a-date"])
