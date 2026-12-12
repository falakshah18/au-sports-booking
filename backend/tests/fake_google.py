"""Google sign-in test helpers (#24), all offline.

- ``FakeGoogleVerifier``: install with ``app.dependency_overrides[get_google_verifier]``. It
  never looks at the token: it returns (or raises) whatever the test configured.
- ``signed_google_token`` + ``stubbed_verifier``: the real ``GoogleIdTokenVerifier`` and
  google-auth path, with RS256 tokens signed by a key generated here and a ``requests`` adapter
  that answers the certificates GET from memory (a self-signed X.509 certificate for that key,
  in the ``{"<kid>": "<PEM>"}`` shape Google serves).
"""

import functools
import json
import time
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import jwt
import requests
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

from app.auth.google import GoogleIdentity, GoogleIdTokenVerifier

GOOGLE_PATH = "/api/v1/auth/google"


def au_identity(**overrides: Any) -> GoogleIdentity:
    """A verified AU student's identity; any field can be overridden."""
    identity = GoogleIdentity(
        email="aarav.p@ahduni.edu.in",
        email_verified=True,
        hosted_domain="ahduni.edu.in",
        name="Aarav Patel",
        given_name="Aarav",
        family_name="Patel",
    )
    return replace(identity, **overrides)


class FakeGoogleVerifier:
    """Returns ``result`` for every token, or raises it when it is an exception."""

    def __init__(self, result: GoogleIdentity | Exception | None = None) -> None:
        self.result: GoogleIdentity | Exception = result if result is not None else au_identity()
        self.tokens: list[str] = []

    async def verify(self, token: str) -> GoogleIdentity:
        self.tokens.append(token)
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


# --- The real verifier, offline ------------------------------------------------------------

CLIENT_ID = "1234567890-test.apps.googleusercontent.com"
CERTS_URL = "https://www.googleapis.com/oauth2/v1/certs"
KID = "test-key-1"


@functools.cache
def _key_and_cert() -> tuple[bytes, str]:
    """A 2048-bit RSA private key (PEM) and a self-signed certificate for it (PEM)."""
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "securetoken.test")])
    now = datetime.now(UTC)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=1))
        .sign(key, hashes.SHA256())
    )
    private_pem = key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    return private_pem, cert.public_bytes(serialization.Encoding.PEM).decode("ascii")


@functools.cache
def other_private_key() -> bytes:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    return key.private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )


def certificate_pem() -> str:
    """The self-signed certificate (PEM) for the key that signs the test tokens."""
    return _key_and_cert()[1]


def certs_body() -> bytes:
    """Google's v1 shape: ``{"<kid>": "<PEM certificate>"}``."""
    return json.dumps({KID: certificate_pem()}).encode()


def jwks_body() -> bytes:
    """The same key as a JWK set (``{"keys": [...]}``), the other format google-auth accepts."""
    private_key = serialization.load_pem_private_key(_key_and_cert()[0], password=None)
    assert isinstance(private_key, rsa.RSAPrivateKey)
    jwk = jwt.algorithms.RSAAlgorithm.to_jwk(private_key.public_key(), as_dict=True)
    jwk.update({"kid": KID, "alg": "RS256", "use": "sig"})
    return json.dumps({"keys": [jwk]}).encode()


def google_claims(**overrides: Any) -> dict[str, Any]:
    now = int(time.time())
    claims: dict[str, Any] = {
        "iss": "https://accounts.google.com",
        "aud": CLIENT_ID,
        "azp": CLIENT_ID,
        "sub": "110169484474386276334",
        "email": "aarav.p@ahduni.edu.in",
        "email_verified": True,
        "hd": "ahduni.edu.in",
        "name": "Aarav Patel",
        "given_name": "Aarav",
        "family_name": "Patel",
        "iat": now,
        "exp": now + 3600,
    }
    claims.update(overrides)
    return {key: value for key, value in claims.items() if value is not None}


def signed_google_token(*, key: bytes | None = None, kid: str = KID, **overrides: Any) -> str:
    private_pem = key if key is not None else _key_and_cert()[0]
    return jwt.encode(
        google_claims(**overrides), private_pem, algorithm="RS256", headers={"kid": kid}
    )


class CertsAdapter(requests.adapters.BaseAdapter):
    """Answers every request from memory and records ``(url, timeout)``."""

    def __init__(
        self, *, status: int = 200, body: bytes | None = None, error: Exception | None = None
    ) -> None:
        super().__init__()
        self.status = status
        self.body = certs_body() if body is None else body
        self.error = error
        self.calls: list[tuple[str | None, object]] = []

    def send(  # type: ignore[override]
        self, request: requests.PreparedRequest, timeout: object = None, **kwargs: Any
    ) -> requests.Response:
        self.calls.append((request.url, timeout))
        if self.error is not None:
            raise self.error
        response = requests.Response()
        response.status_code = self.status
        response._content = self.body
        response.url = request.url or ""
        response.request = request
        return response

    def close(self) -> None:
        pass


def stubbed_verifier(adapter: CertsAdapter, client_id: str = CLIENT_ID) -> GoogleIdTokenVerifier:
    session = requests.Session()
    session.mount("https://", adapter)
    session.mount("http://", adapter)
    return GoogleIdTokenVerifier(client_id, http_session=session)
