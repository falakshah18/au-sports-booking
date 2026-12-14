"""Plain-sentence error summaries and the CLI's address masking (#81)."""

import pytest

from app.services.email.render import EmailRenderError, UnknownTemplateError
from app.services.email.sender import EmailSendError, classify_smtp_reply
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
        "UnknownTemplateError",
    }


def _subclasses(cls: type[Exception]) -> set[type[Exception]]:
    found: set[type[Exception]] = set()
    for sub in cls.__subclasses__():
        found |= {sub, *_subclasses(sub)}
    return found


def test_every_error_class_the_worker_stores_with_its_message_has_its_own_sentence() -> None:
    """Attack: a new subclass would otherwise read "unexpected reason" to Super admins."""
    owned = {EmailRenderError} | _subclasses(EmailRenderError) | _subclasses(EmailSendError)

    missing = sorted(cls.__name__ for cls in owned if cls.__module__.startswith("app."))
    missing = [name for name in missing if name not in ERROR_SUMMARIES]

    assert missing == []


def test_an_unknown_template_reads_as_an_email_that_could_not_be_built() -> None:
    stored = format_last_error(UnknownTemplateError("No renderer for riya@ahduni.edu.in"))

    assert summarize_error(stored) == "The email couldn't be built from its details"


@pytest.mark.parametrize(
    "stored",
    [
        "SmtpAuthError smtp_code=535: 5.7.8 Username and Password not accepted hunter2",
        "PermanentEmailError smtp_code=550: " + "\u0915\u093e\ufffd" * 200_000,
        "TemporaryEmailError: " + "x" * 1_000_000,
        "\ufffd\ufffd not a class name at all",
        ":",
        " ",
        "smtp_code=550",
    ],
)
def test_huge_odd_or_secret_errors_only_ever_give_a_fixed_sentence(stored: str) -> None:
    summary = summarize_error(stored)

    assert summary in {*ERROR_SUMMARIES.values(), UNKNOWN_ERROR_SUMMARY}
    assert "hunter2" not in (summary or "")


def test_mask_email_keeps_the_first_letter_and_the_domain() -> None:
    assert mask_email("riya.shah@ahduni.edu.in") == "r***@ahduni.edu.in"


@pytest.mark.parametrize(
    ("address", "masked"),
    [("a@ahduni.edu.in", "a***@ahduni.edu.in"), ("no-at-sign", "n***"), ("", "***")],
)
def test_mask_email_never_shows_more_than_one_letter_of_the_name(address: str, masked: str) -> None:
    assert mask_email(address) == masked


def test_the_retry_command_needs_an_id_or_all_failed_with_since() -> None:
    parser = build_parser()
    assert parser.parse_args(["retry", "--all-failed", "--since", "2026-12-01"]).all_failed
    with pytest.raises(SystemExit):
        parser.parse_args(["retry", "--all-failed", "--since", "not-a-date"])
