"""The real google-auth verification path with a local RSA key and stubbed certificates (#24).

No network: the verifier's ``requests`` session gets an adapter that answers the certificates
GET (``https://www.googleapis.com/oauth2/v1/certs``) from memory. Tokens are RS256 JWTs signed
with a key generated here, and the certificates response holds a self-signed X.509 certificate
for it, in the same ``{"<kid>": "<PEM>"}`` shape Google serves.
"""

import io
import json
import time
from collections.abc import Callable
from email.utils import formatdate
from typing import Any

import jwt
import pytest
import requests
import urllib3
from cachecontrol import CacheControl, CacheControlAdapter
from fastapi import FastAPI
from google.auth import exceptions as google_exceptions

import app.auth.google as google_module
from app.auth.google import (
    GOOGLE_CERTS_TIMEOUT_SECONDS,
    GoogleIdentity,
    GoogleIdTokenVerifier,
    GoogleUnavailableError,
    InvalidGoogleTokenError,
    get_google_verifier,
    identity_from_claims,
)
from app.main import create_app
from tests.conftest import make_test_config
from tests.fake_google import (
    CERTS_URL,
    CLIENT_ID,
    KID,
    CertsAdapter,
    certificate_pem,
    certs_body,
    jwks_body,
    other_private_key,
    signed_google_token,
    stubbed_verifier,
)

# --- A genuine token ---------------------------------------------------------------------------


async def test_valid_token_returns_the_identity_and_fetches_certs_with_a_timeout() -> None:
    adapter = CertsAdapter()

    identity = await stubbed_verifier(adapter).verify(signed_google_token())

    assert identity == GoogleIdentity(
        email="aarav.p@ahduni.edu.in",
        email_verified=True,
        hosted_domain="ahduni.edu.in",
        name="Aarav Patel",
        given_name="Aarav",
        family_name="Patel",
    )
    assert adapter.calls == [(CERTS_URL, GOOGLE_CERTS_TIMEOUT_SECONDS)]
    assert GOOGLE_CERTS_TIMEOUT_SECONDS == 5.0


@pytest.mark.parametrize("issuer", ["accounts.google.com", "https://accounts.google.com"])
async def test_both_google_issuers_are_accepted(issuer: str) -> None:
    identity = await stubbed_verifier(CertsAdapter()).verify(signed_google_token(iss=issuer))

    assert identity.email == "aarav.p@ahduni.edu.in"


@pytest.mark.parametrize(
    ("claim", "offset"),
    [("exp", -5), ("iat", 5)],
    ids=["expired-within-skew", "issued-ahead-within-skew"],
)
async def test_ten_seconds_of_clock_skew_is_allowed(claim: str, offset: int) -> None:
    overrides: dict[str, Any] = {claim: int(time.time()) + offset}
    token = signed_google_token(**overrides)

    identity = await stubbed_verifier(CertsAdapter()).verify(token)

    assert identity.email_verified is True


async def test_claims_are_read_as_sent_and_missing_ones_are_none() -> None:
    token = signed_google_token(
        email="Aarav.P@AhDuni.edu.in",
        email_verified="true",  # a string is not the boolean true
        hd=None,
        name=None,
        given_name=None,
        family_name=None,
    )

    identity = await stubbed_verifier(CertsAdapter()).verify(token)

    assert identity == GoogleIdentity(
        email="Aarav.P@AhDuni.edu.in", email_verified=False, hosted_domain=None
    )


# --- Tokens that are not valid: InvalidGoogleTokenError ----------------------------------------


def _unsigned_token() -> str:
    header = jwt.utils.base64url_encode(b'{"alg":"none","typ":"JWT"}').decode()
    payload = jwt.utils.base64url_encode(b'{"email":"aarav.p@ahduni.edu.in"}').decode()
    return f"{header}.{payload}."


# Factories, so the times in each token are taken when the test runs, not at collection.
@pytest.mark.parametrize(
    "make_token",
    [
        pytest.param(
            lambda: signed_google_token(aud="someone-else.apps.googleusercontent.com"),
            id="wrong-aud",
        ),
        pytest.param(lambda: signed_google_token(aud=None), id="no-aud"),
        pytest.param(lambda: signed_google_token(iss="https://evil.example"), id="wrong-iss"),
        pytest.param(lambda: signed_google_token(iss=None), id="no-iss"),
        pytest.param(lambda: signed_google_token(exp=int(time.time()) - 60), id="expired"),
        pytest.param(lambda: signed_google_token(iat=int(time.time()) + 60), id="not-yet-valid"),
        pytest.param(lambda: signed_google_token(exp=None), id="no-exp"),
        pytest.param(
            lambda: signed_google_token(key=other_private_key()), id="signed-by-another-key"
        ),
        pytest.param(lambda: signed_google_token(kid="unknown-kid"), id="unknown-kid"),
        pytest.param(lambda: signed_google_token(email=None), id="no-email"),
        pytest.param(_unsigned_token, id="alg-none"),
        pytest.param(lambda: "", id="empty"),
        pytest.param(lambda: "not-a-jwt", id="garbage"),
        pytest.param(lambda: "a.b.c", id="three-garbage-segments"),
        pytest.param(lambda: signed_google_token()[:-10], id="truncated-signature"),
    ],
)
async def test_invalid_tokens_are_refused(make_token: Callable[[], str]) -> None:
    token = make_token()

    with pytest.raises(InvalidGoogleTokenError) as caught:
        await stubbed_verifier(CertsAdapter()).verify(token)

    # Google's messages can quote the token: nothing of it is kept on the error.
    if token:
        assert token not in str(caught.value)
    assert caught.value.__cause__ is None
    assert caught.value.__context__ is None or caught.value.__suppress_context__


# --- Google can't be reached: GoogleUnavailableError -------------------------------------------


@pytest.mark.parametrize(
    "adapter",
    [
        pytest.param(CertsAdapter(status=500), id="http-500"),
        pytest.param(CertsAdapter(status=404), id="http-404"),
        pytest.param(CertsAdapter(body=b"<html>busy</html>"), id="not-json"),
        pytest.param(CertsAdapter(body=b"\xff\xfe"), id="not-utf8"),
        pytest.param(CertsAdapter(error=requests.ConnectionError("down")), id="connection"),
        pytest.param(CertsAdapter(error=requests.Timeout("slow")), id="timeout"),
    ],
)
async def test_certs_that_cannot_be_fetched_are_unavailable_not_invalid(
    adapter: CertsAdapter,
) -> None:
    with pytest.raises(GoogleUnavailableError):
        await stubbed_verifier(adapter).verify(signed_google_token())

    assert len(adapter.calls) == 1


async def test_an_empty_client_id_is_unavailable_and_makes_no_request() -> None:
    adapter = CertsAdapter()

    with pytest.raises(GoogleUnavailableError):
        await stubbed_verifier(adapter, client_id="").verify(signed_google_token(aud=""))

    assert adapter.calls == []


# --- Certificates that are not a usable key set: unavailable, never a bad token -----------------

_BROKEN_PEM = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n"


@pytest.mark.parametrize(
    "body",
    [
        pytest.param(b"{}", id="empty-object"),
        pytest.param(b"[]", id="array"),
        pytest.param(b'"abc"', id="string"),
        pytest.param(b"null", id="null"),
        pytest.param(b"123", id="number"),
        pytest.param(b'{"kid": "not a pem"}', id="not-a-pem"),
        pytest.param(b'{"error": "blocked"}', id="proxy-error-object"),
        pytest.param(b'{"kid": 5}', id="non-string-certificate"),
        pytest.param(json.dumps({KID: _BROKEN_PEM}).encode(), id="unloadable-pem-for-the-kid"),
        pytest.param(
            json.dumps({KID: certificate_pem(), "other-kid": _BROKEN_PEM}).encode(),
            id="one-unloadable-pem",
        ),
        pytest.param(b'{"keys": []}', id="empty-jwks"),
        pytest.param(b'{"keys": "x"}', id="jwks-not-a-list"),
        pytest.param(b'{"keys": [{"kty": "oct"}]}', id="jwks-unusable-key"),
    ],
)
async def test_certs_that_are_not_a_usable_key_set_are_unavailable(body: bytes) -> None:
    adapter = CertsAdapter(body=body)

    with pytest.raises(GoogleUnavailableError) as caught:
        await stubbed_verifier(adapter).verify(signed_google_token())

    assert isinstance(caught.value.__cause__, google_exceptions.TransportError)


async def test_a_jwk_set_is_accepted() -> None:
    identity = await stubbed_verifier(CertsAdapter(body=jwks_body())).verify(signed_google_token())

    assert identity.email == "aarav.p@ahduni.edu.in"


async def test_an_unchanged_certs_body_is_checked_once_and_a_changed_one_again(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    checked: list[bytes] = []
    real_check = google_module._check_certificates

    def _counting_check(body: bytes) -> None:
        checked.append(body)
        real_check(body)

    monkeypatch.setattr(google_module, "_check_certificates", _counting_check)
    adapter = CertsAdapter()
    verifier = stubbed_verifier(adapter)

    await verifier.verify(signed_google_token())
    await verifier.verify(signed_google_token())
    adapter.body = b'{"error": "blocked"}'
    with pytest.raises(GoogleUnavailableError):
        await verifier.verify(signed_google_token())

    assert len(adapter.calls) == 3
    assert checked == [certs_body(), b'{"error": "blocked"}']


# --- Caching -----------------------------------------------------------------------------------


class _SocketLikeBody(io.BytesIO):
    """A body whose ``fp`` becomes ``None`` once fully read, as ``http.client`` does.

    CacheControl stores a response only when it sees the stream end that way.
    """

    def __init__(self, data: bytes) -> None:
        super().__init__(data)
        self._size = len(data)

    @property
    def fp(self) -> "io.BytesIO | None":
        return None if self.tell() >= self._size else self


class _NetworklessHTTPAdapter(requests.adapters.HTTPAdapter):
    """``HTTPAdapter`` whose ``send`` answers from memory instead of opening a connection."""

    sends = 0

    def send(
        self, request: requests.PreparedRequest, *args: Any, **kwargs: Any
    ) -> requests.Response:
        type(self).sends += 1
        raw = urllib3.HTTPResponse(
            body=_SocketLikeBody(certs_body()),
            headers={
                "Content-Type": "application/json; charset=UTF-8",
                "Cache-Control": "public, max-age=19800, must-revalidate, no-transform",
                "Date": formatdate(usegmt=True),
            },
            status=200,
            preload_content=False,
            decode_content=False,
            request_method=request.method,
            request_url=request.url,
        )
        return self.build_response(request, raw)


class _CachingCertsAdapter(CacheControlAdapter, _NetworklessHTTPAdapter):
    """CacheControl's adapter (as the verifier uses by default) over the in-memory one."""


async def test_certs_are_downloaded_once_while_google_says_they_are_fresh() -> None:
    _CachingCertsAdapter.sends = 0
    session = CacheControl(requests.Session(), adapter_class=_CachingCertsAdapter)
    verifier = GoogleIdTokenVerifier(CLIENT_ID, http_session=session)

    first = await verifier.verify(signed_google_token())
    second = await verifier.verify(signed_google_token(email="riya.s@ahduni.edu.in"))

    assert (first.email, second.email) == ("aarav.p@ahduni.edu.in", "riya.s@ahduni.edu.in")
    assert _CachingCertsAdapter.sends == 1


def test_the_default_http_session_caches() -> None:
    verifier = GoogleIdTokenVerifier(CLIENT_ID)

    adapter = verifier._request.session.get_adapter(CERTS_URL)

    assert isinstance(adapter, CacheControlAdapter)
    verifier.close()


# --- identity_from_claims and the dependency ---------------------------------------------------


@pytest.mark.parametrize("email", [None, "", 42])
def test_identity_needs_an_email_string(email: object) -> None:
    with pytest.raises(InvalidGoogleTokenError):
        identity_from_claims({"email": email, "email_verified": True})


@pytest.mark.parametrize(
    ("value", "expected"),
    [(True, True), (False, False), ("true", False), (1, False), (None, False)],
)
def test_email_verified_must_be_the_boolean_true(value: object, expected: bool) -> None:
    identity = identity_from_claims({"email": "a@ahduni.edu.in", "email_verified": value})

    assert identity.email_verified is expected


def test_non_string_name_claims_are_ignored() -> None:
    identity = identity_from_claims(
        {"email": "a@ahduni.edu.in", "hd": 7, "name": ["x"], "given_name": 1, "family_name": {}}
    )

    assert (identity.hosted_domain, identity.name, identity.given_name, identity.family_name) == (
        None,
        None,
        None,
        None,
    )


def test_each_app_holds_one_real_verifier_for_its_client_id() -> None:
    app: FastAPI = create_app(make_test_config(GOOGLE_CLIENT_ID=CLIENT_ID))

    verifier = app.state.google_verifier

    assert isinstance(verifier, GoogleIdTokenVerifier)
    assert verifier._client_id == CLIENT_ID


def test_get_google_verifier_returns_the_app_verifier() -> None:
    app = create_app(make_test_config())

    class _Request:
        def __init__(self, application: FastAPI) -> None:
            self.app = application

    assert get_google_verifier(_Request(app)) is app.state.google_verifier  # type: ignore[arg-type]


async def test_app_shutdown_closes_the_verifier_http_session(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    closed: list[GoogleIdTokenVerifier] = []
    monkeypatch.setattr(GoogleIdTokenVerifier, "close", lambda self: closed.append(self))
    app = create_app(make_test_config())

    async with app.router.lifespan_context(app):
        assert closed == []

    assert closed == [app.state.google_verifier]


def test_certs_request_serializes_concurrent_threads() -> None:
    import threading

    active = 0
    max_active = 0
    count_lock = threading.Lock()
    entered = threading.Event()
    proceed = threading.Event()

    class _SlowAdapter(CertsAdapter):
        def send(  # type: ignore[override]
            self,
            request: requests.PreparedRequest,
            timeout: object = None,
            **kwargs: Any,
        ) -> requests.Response:
            nonlocal active, max_active
            with count_lock:
                active += 1
                max_active = max(max_active, active)
            entered.set()
            proceed.wait(timeout=2)
            with count_lock:
                active -= 1
            return super().send(request, timeout=timeout, **kwargs)

    session = requests.Session()
    session.mount("https://", _SlowAdapter())
    req = google_module._CertsRequest(session=session)
    errors: list[Exception] = []

    def _call() -> None:
        try:
            req(CERTS_URL)
        except Exception as exc:
            errors.append(exc)

    t1 = threading.Thread(target=_call)
    t2 = threading.Thread(target=_call)
    t1.start()
    assert entered.wait(timeout=2)
    t2.start()
    threading.Event().wait(0.05)
    proceed.set()
    t1.join(timeout=2)
    t2.join(timeout=2)
    assert errors == []
    assert max_active == 1
