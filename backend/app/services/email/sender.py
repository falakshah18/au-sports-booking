"""The sender protocol the outbox worker calls, its typed errors and a console sender.

The worker only knows ``EmailSender``. The SMTP implementation (Mailpit in development, the
temporary Gmail mailbox for now, an AU mailbox later; #145) plugs in by implementing ``send`` and
raising the errors below:

- ``TemporaryEmailError``: connection error, timeout, SMTP ``4xx``. Retried with backoff.
- ``PermanentEmailError``: SMTP ``5xx`` such as an unknown recipient. The row fails at once.
- ``QuotaExceededError``: the mailbox's sending limit (``550 5.4.5``, ``421 4.7.0``,
  ``454 4.7.0``). Not an attempt; the worker pauses.
- ``SmtpAuthError``: SMTP ``535`` (and ``530`` / ``534``: a login or TLS is required, or the
  password is the wrong kind). Not an attempt; the worker pauses (a configuration problem).

``classify_smtp_reply`` maps a reply code and text onto these classes.
"""

import logging
from typing import Protocol

from app.services.email.render import RenderedEmail

logger = logging.getLogger(__name__)


class EmailSendError(Exception):
    """Base class of the errors a sender raises. ``smtp_code`` is None for non-SMTP failures."""

    def __init__(self, message: str, *, smtp_code: int | None = None) -> None:
        super().__init__(message)
        self.smtp_code = smtp_code


class TemporaryEmailError(EmailSendError):
    """Worth retrying later (connection error, timeout, SMTP 4xx)."""


class PermanentEmailError(EmailSendError):
    """Retrying cannot help (SMTP 5xx such as an unknown recipient)."""


class QuotaExceededError(EmailSendError):
    """The mailbox's sending limit was reached; not an attempt, the worker pauses."""


class SmtpAuthError(EmailSendError):
    """SMTP authentication failed or is required (530, 534, 535); not an attempt, the worker
    pauses."""


class EmailSender(Protocol):
    """Delivers one rendered message. Returns once the server accepted it."""

    async def send(self, to_email: str, message: RenderedEmail) -> None:
        """Send ``message`` to ``to_email`` or raise an ``EmailSendError`` subclass."""
        ...


_QUOTA_MARKERS = ("5.4.5", "4.7.0")
# RFC 4954: 530 authentication (or STARTTLS) required, 534 mechanism too weak (Gmail: "5.7.9
# Application-specific password required"), 535 credentials invalid. All are configuration
# problems that a later try with fixed settings can pass, so they must never fail the row.
_AUTH_CODES = frozenset({530, 534, 535})


def classify_smtp_reply(code: int, message: str) -> EmailSendError:
    """Map an SMTP reply to the typed error the worker understands (for SMTP implementations)."""
    if code in _AUTH_CODES:
        return SmtpAuthError(message, smtp_code=code)
    if code in (421, 454, 550) and any(marker in message for marker in _QUOTA_MARKERS):
        return QuotaExceededError(message, smtp_code=code)
    if 400 <= code < 500:
        return TemporaryEmailError(message, smtp_code=code)
    return PermanentEmailError(message, smtp_code=code)


class ConsoleEmailSender:
    """Development stand-in: logs that a message was "sent" and delivers nothing.

    It never logs the recipient, subject or body (PII-free logs).
    """

    async def send(self, to_email: str, message: RenderedEmail) -> None:
        """Pretend to send."""
        logger.info("email.console_sent", extra={"body_chars": len(message.text)})
