"""AUTH_TEST_MODE: ``test:<email>:<Full Name>`` tokens skip only Google's signature check."""

import pytest

from app.auth.google import GoogleIdentity, InvalidGoogleTokenError, TestModeVerifier
from app.main import create_app
from tests.conftest import make_test_config


class _Real:
    def __init__(self) -> None:
        self.seen: list[str] = []

    async def verify(self, token: str) -> GoogleIdentity:
        self.seen.append(token)
        raise InvalidGoogleTokenError("real verifier")


async def test_test_token_gives_an_au_identity() -> None:
    real = _Real()
    identity = await TestModeVerifier(real).verify("test:Asha.B@ahduni.edu.in:Asha Bose")
    assert identity.email == "Asha.B@ahduni.edu.in"
    assert identity.name == "Asha Bose"
    assert identity.email_verified is True
    assert identity.hosted_domain == "ahduni.edu.in"
    assert real.seen == []


async def test_non_au_test_email_has_no_hosted_domain() -> None:
    identity = await TestModeVerifier(_Real()).verify("test:someone@gmail.com:Some One")
    assert identity.hosted_domain is None


async def test_other_tokens_go_to_the_real_verifier() -> None:
    real = _Real()
    with pytest.raises(InvalidGoogleTokenError):
        await TestModeVerifier(real).verify("header.payload.signature")
    assert real.seen == ["header.payload.signature"]


async def test_test_token_without_email_is_invalid() -> None:
    with pytest.raises(InvalidGoogleTokenError):
        await TestModeVerifier(_Real()).verify("test::Nobody")


def test_app_uses_the_test_verifier_only_when_enabled() -> None:
    on = create_app(make_test_config(AUTH_TEST_MODE=True))
    off = create_app(make_test_config())
    assert isinstance(on.state.google_verifier, TestModeVerifier)
    assert not isinstance(off.state.google_verifier, TestModeVerifier)
