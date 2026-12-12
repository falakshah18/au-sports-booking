"""Attacks on ``SmtpEmailSender`` (#145) against an in-process SMTP server (aiosmtpd): header and
recipient injection, hostile replies, TLS downgrades, huge bodies, and secrets."""

import socket
import time

import pytest

from app.services.email.render import RenderedEmail
from app.services.email.sender import PermanentEmailError, TemporaryEmailError
from app.services.email.smtp import SMTP_TIMEOUT_SECONDS, SmtpEmailSender, SmtpSettings
from app.worker.outbox import SEND_TIMEOUT_SECONDS
from tests.fake_smtp import GOOD_PASSWORD, GOOD_USERNAME, FakeSmtpServer, smtp_server  # noqa: F401

pytestmark = pytest.mark.filterwarnings("ignore:Requiring AUTH:UserWarning")

MESSAGE = RenderedEmail(subject="Your ID was approved", text="Plain body")


def _sender(server: FakeSmtpServer, **overrides: object) -> SmtpEmailSender:
    values: dict[str, object] = {
        "host": "127.0.0.1",
        "port": server.port,
        "security": "none",
        "from_address": "AU Sports Booking <sender@example.test>",
        "username": GOOD_USERNAME,
        "password": GOOD_PASSWORD,
        "timeout": 5,
    }
    values.update(overrides)
    return SmtpEmailSender(SmtpSettings(**values))  # type: ignore[arg-type]


# --- header injection through the subject ----------------------------------------------------


@pytest.mark.parametrize(
    "subject",
    [
        "Approved\r\nBcc: attacker@evil.test",
        "Approved\nBcc: attacker@evil.test",
        "Approved\rX-Injected: 1",
        "Approved\u2028Bcc: attacker@evil.test",  # Unicode line separator
        "Approved\x0bBcc: attacker@evil.test",  # vertical tab: also a line break to the parser
    ],
)
async def test_a_subject_with_a_line_break_is_a_permanent_failure_and_sends_nothing(
    smtp_server: FakeSmtpServer,  # noqa: F811
    subject: str,
) -> None:
    # Retrying cannot fix the rendered subject, so it must not burn EMAIL_MAX_ATTEMPTS retries
    # (an unexpected exception counts as temporary), and no injected header may go out.
    with pytest.raises(PermanentEmailError) as caught:
        await _sender(smtp_server).send("student@example.test", RenderedEmail(subject, "body"))

    assert "attacker" not in str(caught.value)  # the value is not echoed into last_error
    assert smtp_server.messages == []
    assert smtp_server.logins == []  # refused before connecting


# --- recipient injection ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "to_email",
    [
        "victim@example.test, attacker@evil.test",  # a list: both would get the email
        "victim@example.test,attacker@evil.test",
        "Victim <attacker@evil.test>",  # a display name hiding another address
        "victim@example.test\r\nBcc: attacker@evil.test",
        "victim@example.test attacker@evil.test",
        "victim@example.test\x00attacker@evil.test",
        "victim@example.test\u2028",
        "",
        "no-at-sign",
        "two@at@signs.test",
        "@example.test",
        "victim@",
    ],
)
async def test_anything_but_one_plain_recipient_is_refused_before_connecting(
    smtp_server: FakeSmtpServer,  # noqa: F811
    to_email: str,
) -> None:
    with pytest.raises(PermanentEmailError) as caught:
        await _sender(smtp_server).send(to_email, MESSAGE)

    assert "attacker" not in str(caught.value)
    assert smtp_server.envelopes == []
    assert smtp_server.logins == []


async def test_the_envelope_goes_to_exactly_the_row_recipient(
    smtp_server: FakeSmtpServer,  # noqa: F811
) -> None:
    await _sender(smtp_server).send("student@example.test", MESSAGE)

    assert smtp_server.envelopes == [("sender@example.test", ["student@example.test"])]


# --- timeouts --------------------------------------------------------------------------------


def test_a_stalled_smtp_operation_gives_up_within_the_workers_send_bound() -> None:
    # The worker stops waiting after SEND_TIMEOUT_SECONDS and records a retry, but the blocking
    # smtplib thread keeps its connection until its own socket timeout: a longer timeout could
    # still deliver the email after the retry was scheduled, and a stopping worker waits for
    # that thread before the process exits.
    assert SMTP_TIMEOUT_SECONDS <= SEND_TIMEOUT_SECONDS
    settings = SmtpSettings(host="h", port=1, security="none", from_address="a@example.test")
    assert settings.timeout == SMTP_TIMEOUT_SECONDS


async def test_a_server_that_accepts_but_never_greets_is_a_quick_temporary_failure() -> None:
    with socket.socket() as silent:
        silent.bind(("127.0.0.1", 0))
        silent.listen(1)  # the kernel completes the handshake; nobody ever answers
        settings = SmtpSettings(
            host="127.0.0.1",
            port=silent.getsockname()[1],
            security="none",
            from_address="a@example.test",
            timeout=0.5,
        )
        started = time.monotonic()
        with pytest.raises(TemporaryEmailError, match="connection problem"):
            await SmtpEmailSender(settings).send("student@example.test", MESSAGE)
    assert time.monotonic() - started < 5
