"""``AUTH_TEST_MODE`` sign-in: ``id_token = "test:<email>:<Full Name>"`` skips only Google's check.

Only ``main.create_app`` installs it, and only when ``AppConfig`` accepted ``AUTH_TEST_MODE=true``
(which requires ``APP_ENV`` development or test). Everything after the identity is read, the
domain check, find-or-create, ``SUPER_ADMIN_EMAILS`` and the cookies, runs the normal sign-in
path. A token that does not start with ``test:`` goes to the real verifier.
"""

from typing import Final

from app.auth.google import GoogleIdentity, GoogleTokenVerifier, InvalidGoogleTokenError

TEST_TOKEN_PREFIX: Final = "test:"  # noqa: S105 (a token format, not a secret)


class TestModeVerifier:
    """Reads ``test:<email>:<name>`` tokens, hands anything else to ``fallback``."""

    __test__ = False  # not a pytest class

    def __init__(self, fallback: GoogleTokenVerifier) -> None:
        self._fallback = fallback

    async def verify(self, token: str) -> GoogleIdentity:
        """See ``GoogleTokenVerifier.verify``."""
        if not token.startswith(TEST_TOKEN_PREFIX):
            return await self._fallback.verify(token)
        email, _, name = token.removeprefix(TEST_TOKEN_PREFIX).partition(":")
        email = email.strip()
        name = name.strip()
        if "@" not in email:
            raise InvalidGoogleTokenError("The test token has no email.")
        domain = email.rsplit("@", 1)[1].lower()
        # hd mirrors the address, so a non-AU email is still refused by the normal domain check.
        return GoogleIdentity(
            email=email,
            email_verified=True,
            hosted_domain=domain,
            name=name or None,
        )
