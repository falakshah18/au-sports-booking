"""Adversarial unit tests for the outbox worker's pure logic (#74): hostile error text, exact
backoff, budget arithmetic at the limits and SMTP reply classification."""

import pytest

from app.services.email.sender import (
    PermanentEmailError,
    SmtpAuthError,
    TemporaryEmailError,
    classify_smtp_reply,
)
from app.worker.outbox import SEND_TIMEOUT_SECONDS, format_last_error
from app.worker.runner import SHUTDOWN_TIMEOUT_SECONDS

# The app role's idle_in_transaction_session_timeout (security.md; checked against the real role
# in tests/integration/test_db_privileges.py).
APP_ROLE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS = 30

# --- last_error: text PostgreSQL cannot store ------------------------------------------------


@pytest.mark.parametrize(
    "message",
    ["5.1.1 bad\x00reply", "\x00" * 50, "lone surrogate \ud800 in text"],
    ids=["nul", "only-nul", "surrogate"],
)
def test_last_error_never_holds_text_postgresql_rejects(message: str) -> None:
    text = format_last_error(PermanentEmailError(message, smtp_code=550))
    assert "\x00" not in text
    text.encode("utf-8")  # no lone surrogates: asyncpg would refuse to encode them


def test_a_password_split_by_a_nul_is_still_redacted() -> None:
    password = "hunter2-app-password"  # noqa: S105
    error = TemporaryEmailError(f"auth hunter2\x00-app-password rejected for {password}")
    text = format_last_error(error, redact=(password,))
    assert "hunter2" not in text
    assert text == "TemporaryEmailError: auth [REDACTED] rejected for [REDACTED]"


# --- the send bound --------------------------------------------------------------------------


def test_one_send_ends_well_inside_the_idle_transaction_timeout_and_the_shutdown_window() -> None:
    # Room is left for the claim before the send and the row update after it.
    assert SEND_TIMEOUT_SECONDS + 5 <= APP_ROLE_IDLE_IN_TRANSACTION_TIMEOUT_SECONDS
    assert SEND_TIMEOUT_SECONDS + 5 <= SHUTDOWN_TIMEOUT_SECONDS


# --- classify_smtp_reply: authentication -----------------------------------------------------


@pytest.mark.parametrize(
    ("code", "text"),
    [
        # RFC 4954: the server needs a login (SMTP_USERNAME / SMTP_PASSWORD left empty) or TLS
        # first. A configuration problem like a wrong password: pause, never fail the row.
        (530, "5.7.0 Authentication Required. Learn more at https://support.google.com/mail"),
        (530, "5.7.0 Must issue a STARTTLS command first."),
        (534, "5.7.9 Application-specific password required."),
        (535, "5.7.8 Username and Password not accepted."),
    ],
)
def test_authentication_replies_pause_and_never_fail_the_row(code: int, text: str) -> None:
    error = classify_smtp_reply(code, text)
    assert type(error) is SmtpAuthError
    assert error.smtp_code == code
