"""``AUTH_TEST_MODE`` sign-in (#83): ``id_token = "test:<email>:<Full Name>"`` skips Google's check.

Development and test only. ``AppConfig`` refuses ``AUTH_TEST_MODE=true`` unless ``APP_ENV`` is
``development`` or ``test``, and ``main.create_app`` imports this module only when the flag is on,
so a production process never loads it. Only Google's signature check is skipped: the domain
rule, the ASCII rule, find-or-create, ``SUPER_ADMIN_EMAILS``, the per-email rate limit and the
cookies are the normal sign-in path in ``app.services.auth``. A token that does not start with
``test:`` goes to the real verifier, so Google's button keeps working next to the developer form.
"""

from typing import Final

from app.auth.google import GoogleIdentity, GoogleTokenVerifier, InvalidGoogleTokenError
from app.services.auth import AU_EMAIL_DOMAIN

__all__ = ["TEST_TOKEN_PREFIX", "TestModeVerifier"]

TEST_TOKEN_PREFIX: Final = "test:"  # noqa: S105 (a token format, not a secret)


class TestModeVerifier:
    """Reads ``test:<email>:<Full Name>`` tokens; hands anything else to ``fallback``.

    The email ends at the first ``:`` after the prefix; the name is the rest (it may contain
    ``:``) and may be empty (sign-in then uses the email's local part). The identity is a
    verified email, with ``hd = ahduni.edu.in`` only when the address is on that domain, as
    Google sends it for AU Workspace accounts; any other address gets no ``hd`` (like a personal
    Gmail account) and the normal domain check refuses it with ``DOMAIN_RESTRICTED``.
    """

    __test__ = False  # not a pytest class

    def __init__(self, fallback: GoogleTokenVerifier) -> None:
        self._fallback = fallback

    async def verify(self, token: str) -> GoogleIdentity:
        """See ``GoogleTokenVerifier.verify``."""
        if not token.startswith(TEST_TOKEN_PREFIX):
            return await self._fallback.verify(token)
        email, _, name = token.removeprefix(TEST_TOKEN_PREFIX).partition(":")
        email = email.strip()
        if "@" not in email:
            raise InvalidGoogleTokenError("The test token has no email.")
        domain = email.rsplit("@", 1)[1].lower()
        return GoogleIdentity(
            email=email,
            email_verified=True,
            hosted_domain=AU_EMAIL_DOMAIN if domain == AU_EMAIL_DOMAIN else None,
            name=name.strip() or None,
        )
