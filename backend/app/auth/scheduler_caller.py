"""Who may wake the worker's duties (ADR-016): only Cloud Scheduler's service account.

``POST /api/v1/internal/tick`` sits on the public Cloud Run URL (Firebase Hosting needs the service
public), so Cloud Run's IAM check cannot protect it. Cloud Scheduler sends a Google-signed OIDC ID
token for its service account instead, and this module checks it: Google's RS256 signature and
``exp``/``iat`` (``google-auth``), the audience (``TICK_AUDIENCE``, the URL Scheduler calls), the
issuer (Google), and that ``email`` is exactly ``TICK_CALLER_EMAIL`` with ``email_verified`` true.
Any Google account can get a Google-signed token, so the email check is what makes it ours.
"""

import threading
from collections.abc import Callable, Mapping
from typing import Any, Final

import requests
from cachecontrol import CacheControl
from google.auth import exceptions as google_exceptions
from google.oauth2 import id_token as google_id_token
from starlette.concurrency import run_in_threadpool

from app.auth.google import GOOGLE_CLOCK_SKEW_SECONDS, _CertsRequest

GOOGLE_ISSUERS: Final = frozenset({"accounts.google.com", "https://accounts.google.com"})
# A Google ID token is about 1 KB; anything far larger is not one and is not worth parsing.
MAX_TOKEN_CHARS: Final = 4096

type SignatureCheck = Callable[[str, str], Mapping[str, Any]]


class InvalidSchedulerTokenError(Exception):
    """Not a valid token of the scheduler's service account (never carries Google's text)."""


class SchedulerUnavailableError(Exception):
    """Google's certificates could not be fetched: a server-side problem; Scheduler retries."""


class SchedulerCallerVerifier:
    """Checks the bearer token of ``POST /internal/tick``; see the module docstring."""

    def __init__(
        self,
        audience: str,
        caller_email: str,
        *,
        check_signature: SignatureCheck | None = None,
    ) -> None:
        self._audience = audience
        self._caller = caller_email
        self._request: _CertsRequest | None = None
        self._request_lock = threading.Lock()
        self._check_signature = check_signature or self._google_check

    async def verify(self, token: str) -> None:
        """Return if ``token`` is the scheduler's; raise ``InvalidSchedulerTokenError`` if not."""
        if not token.strip() or len(token) > MAX_TOKEN_CHARS:
            raise InvalidSchedulerTokenError
        claims = await run_in_threadpool(self._signed_claims, token)
        if (
            claims.get("iss") not in GOOGLE_ISSUERS
            or claims.get("aud") != self._audience
            or claims.get("email") != self._caller
            or claims.get("email_verified") is not True
        ):
            raise InvalidSchedulerTokenError

    def _signed_claims(self, token: str) -> Mapping[str, Any]:
        try:
            return self._check_signature(token, self._audience)
        except google_exceptions.TransportError as exc:
            raise SchedulerUnavailableError from exc
        except (google_exceptions.GoogleAuthError, ValueError, KeyError, TypeError):
            # Bad signature, audience, times or format. Google's messages can quote the token.
            raise InvalidSchedulerTokenError from None

    def _google_check(self, token: str, audience: str) -> Mapping[str, Any]:
        with self._request_lock:
            if self._request is None:
                self._request = _CertsRequest(session=CacheControl(requests.Session()))
            request = self._request
        claims: Mapping[str, Any] = google_id_token.verify_token(
            token,
            request,
            audience=audience,
            clock_skew_in_seconds=GOOGLE_CLOCK_SKEW_SECONDS,
        )
        return claims

    def close(self) -> None:
        """Close the pooled HTTP connections (app shutdown)."""
        if self._request is not None:
            self._request.session.close()
