"""What an email log event says about a failed send (logging.md: never the recipient, the payload
or an exception's message). On 19 Dec 2026 the only live email was retried four times with no
clue why: a connection-level failure has no SMTP code, so the log said nothing at all. The
exception's class name is safe and is enough to tell a timeout from a refused connection or a
TLS problem."""

import socket
import ssl
import uuid

import pytest

from app.models import EmailOutbox
from app.models.enums import EmailTemplate
from app.services.email.sender import PermanentEmailError, TemporaryEmailError
from app.worker.outbox import _fields


def _email() -> EmailOutbox:
    return EmailOutbox(
        id=uuid.uuid4(),
        to_email="private.person@ahduni.edu.in",
        template=EmailTemplate.VERIFICATION_APPROVED,
        payload={"name": "Privatename"},
        attempts=2,
    )


@pytest.mark.parametrize(
    ("exc", "expected"),
    [
        (TimeoutError("timed out talking to smtp.gmail.com for private.person"), "TimeoutError"),
        (ConnectionRefusedError(111, "Connection refused"), "ConnectionRefusedError"),
        (socket.gaierror(-2, "Name or service not known"), "gaierror"),
        (ssl.SSLError("bad handshake for Privatename"), "SSLError"),
        (TemporaryEmailError("try later Privatename", smtp_code=None), "TemporaryEmailError"),
    ],
)
def test_a_failed_send_logs_the_error_class_and_nothing_from_its_message(
    exc: Exception, expected: str
) -> None:
    fields = _fields(_email(), exc)
    assert fields["error_type"] == expected
    dumped = repr(fields).lower()
    assert "private.person" not in dumped
    assert "privatename" not in dumped
    assert "smtp.gmail.com" not in dumped
    assert "timed out" not in dumped


def test_an_smtp_reply_keeps_its_code_too() -> None:
    fields = _fields(_email(), PermanentEmailError("550 no such user", smtp_code=550))
    assert fields["smtp_code"] == 550
    assert fields["error_type"] == "PermanentEmailError"


def test_a_sent_email_has_no_error_fields() -> None:
    fields = _fields(_email())
    assert "error_type" not in fields
    assert "smtp_code" not in fields
