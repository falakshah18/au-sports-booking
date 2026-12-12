"""An in-process SMTP server (aiosmtpd) for sender tests (#145): records mail, can refuse it."""

import socket
from collections.abc import Iterator
from email.message import EmailMessage
from email.parser import BytesParser
from email.policy import default
from typing import Any

import pytest
from aiosmtpd.controller import Controller
from aiosmtpd.smtp import SMTP, AuthResult, Envelope, LoginPassword, Session

GOOD_USERNAME = "sender@example.test"
GOOD_PASSWORD = "app-password-1234"  # noqa: S105


class _Handler:
    def __init__(self, server: "FakeSmtpServer") -> None:
        self._server = server

    async def handle_RCPT(
        self, smtp: SMTP, session: Session, envelope: Envelope, address: str, rcpt_options: Any
    ) -> str:
        if self._server.rcpt_reply is not None:
            return self._server.rcpt_reply
        envelope.rcpt_tos.append(address)
        return "250 OK"

    async def handle_DATA(self, smtp: SMTP, session: Session, envelope: Envelope) -> str:
        parsed = BytesParser(policy=default).parsebytes(bytes(envelope.original_content or b""))
        self._server.messages.append(parsed)
        return "250 Message accepted"


class FakeSmtpServer:
    """Runs on a free local port; ``messages`` holds what it accepted."""

    def __init__(self, *, require_auth: bool = True) -> None:
        self.messages: list[EmailMessage] = []
        self.rcpt_reply: str | None = None
        self.logins: list[tuple[str, str]] = []
        self._controller = Controller(
            _Handler(self),
            hostname="127.0.0.1",
            port=_free_port(),
            authenticator=self._authenticate,
            auth_required=require_auth,
            auth_require_tls=False,
            auth_exclude_mechanism=["LOGIN"],  # one mechanism, so one 535 like Gmail replies
        )

    def _authenticate(
        self, server: SMTP, session: Session, envelope: Envelope, mechanism: str, data: Any
    ) -> AuthResult:
        if not isinstance(data, LoginPassword):
            return AuthResult(success=False, handled=False)
        username, password = data.login.decode(), data.password.decode()
        self.logins.append((username, password))
        ok = (username, password) == (GOOD_USERNAME, GOOD_PASSWORD)
        if ok:
            return AuthResult(success=True)
        return AuthResult(success=False, handled=False)

    @property
    def port(self) -> int:
        return int(self._controller.port)

    def start(self) -> None:
        self._controller.start()

    def stop(self) -> None:
        self._controller.stop()


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


@pytest.fixture
def smtp_server() -> Iterator[FakeSmtpServer]:
    server = FakeSmtpServer()
    server.start()
    yield server
    server.stop()
