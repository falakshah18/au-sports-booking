"""Adversarial unit tests for the outbox worker's pure logic (#74): hostile error text, exact
backoff, budget arithmetic at the limits and SMTP reply classification."""

import pytest

from app.services.email.sender import (
    PermanentEmailError,
    QuotaExceededError,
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


# --- classify_smtp_reply: quota only by the reply's own status code --------------------------


@pytest.mark.parametrize(
    ("code", "text", "expected"),
    [
        # Gmail's real quota and rate-limit replies, single and multi-line (smtplib joins lines).
        (550, "5.4.5 Daily user sending limit exceeded. For more information, go to", None),
        (550, "5.4.5 Daily user sending limit exceeded.\n5.4.5  https://support.google.com", None),
        (421, "4.7.0 Try again later, closing connection. (EHLO) - gsmtp", None),
        (454, "4.7.0 Too many login attempts, please try again later.", None),
        # Replies that only quote "5.4.5" or "4.7.0" (an echoed address, a reference) are not
        # quota replies: a permanent failure misread as quota would never fail its row and
        # would pause the whole worker for an hour every time it came round again.
        (550, "5.1.1 <ravi.5.4.5@ahduni.edu.in>: Recipient address rejected", PermanentEmailError),
        (550, "5.1.1 No such user (ref 4.7.0-81)", PermanentEmailError),
        (554, "5.7.1 Message rejected, see 4.7.0 and 5.4.5", PermanentEmailError),
        (421, "4.3.2 Service shutting down (was 4.7.0)", TemporaryEmailError),
        (451, "4.7.0 Temporary server error", TemporaryEmailError),
    ],
)
def test_quota_is_read_from_the_replys_enhanced_status_code_only(
    code: int, text: str, expected: type[Exception] | None
) -> None:
    error = classify_smtp_reply(code, text)
    assert type(error) is (expected or QuotaExceededError)
    assert error.smtp_code == code


# --- classify_smtp_reply: only 5xx is permanent ----------------------------------------------


@pytest.mark.parametrize(
    "code",
    [
        -1,  # smtplib's code for a reply line without a valid 3-digit code (garbled, a proxy)
        0,
        220,  # a well-formed but unexpected success code
        354,
        600,
        999,
    ],
)
def test_a_malformed_or_unexpected_reply_code_is_temporary_not_permanent(code: int) -> None:
    # Only SMTP 5xx is permanent (booking-engine.md section 6). Anything else must not fail the
    # row at once: it is retried and still ends at EMAIL_MAX_ATTEMPTS.
    error = classify_smtp_reply(code, "garbled reply")
    assert type(error) is TemporaryEmailError
    assert error.smtp_code == code


@pytest.mark.parametrize("code", [500, 550, 552, 553, 554, 599])
def test_every_5xx_without_a_quota_or_auth_status_is_permanent(code: int) -> None:
    assert type(classify_smtp_reply(code, "5.0.0 rejected")) is PermanentEmailError
