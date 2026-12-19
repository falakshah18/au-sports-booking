"""AUTH_TEST_MODE (#83): ``test:<email>:<Full Name>`` tokens skip only Google's signature check."""

import logging
import subprocess
import sys

import pytest
from pydantic import ValidationError

import app.auth.google as google_module
from app.auth.google import GoogleIdTokenVerifier, InvalidGoogleTokenError
from app.auth.test_mode import TestModeVerifier
from app.main import create_app
from tests.conftest import BACKEND_DIR, make_prod_config, make_test_config
from tests.fake_google import FakeGoogleVerifier, au_identity


def _verifier() -> TestModeVerifier:
    return TestModeVerifier(FakeGoogleVerifier(InvalidGoogleTokenError("real verifier")))


async def test_a_test_token_gives_a_verified_au_identity() -> None:
    fallback = FakeGoogleVerifier()
    identity = await TestModeVerifier(fallback).verify("test:Asha.B@ahduni.edu.in:Asha Bose")

    assert identity.email == "Asha.B@ahduni.edu.in"  # sign-in lowercases it, as for Google's
    assert identity.name == "Asha Bose"
    assert identity.email_verified is True
    assert identity.hosted_domain == "ahduni.edu.in"
    assert fallback.tokens == []


async def test_an_upper_case_au_domain_still_gets_hd() -> None:
    identity = await _verifier().verify("test:A.B@AHDUNI.EDU.IN:A B")

    assert identity.hosted_domain == "ahduni.edu.in"


@pytest.mark.parametrize(
    "email",
    [
        "someone@gmail.com",
        "x@sub.ahduni.edu.in",
        "x@ahduni.edu.in.evil.com",
        "x@ahduni.edu.in@gmail.com",
        "@",
    ],
)
async def test_any_other_domain_gets_no_hd(email: str) -> None:
    identity = await _verifier().verify(f"test:{email}:Some One")

    assert identity.hosted_domain is None  # the normal domain check answers DOMAIN_RESTRICTED


@pytest.mark.parametrize(
    ("token", "name"),
    [
        ("test:a@ahduni.edu.in:Asha: the 2nd", "Asha: the 2nd"),  # the name keeps its colons
        ("test:a@ahduni.edu.in:  Ānanya Ñ 😀 ", "Ānanya Ñ 😀"),
        ("test:a@ahduni.edu.in:عائشة", "عائشة"),
        ("test:a@ahduni.edu.in:", None),  # sign-in falls back to the email's local part
        ("test:a@ahduni.edu.in:   ", None),
        ("test:a@ahduni.edu.in", None),
    ],
)
async def test_the_name_is_everything_after_the_email(token: str, name: str | None) -> None:
    identity = await _verifier().verify(token)

    assert identity.email == "a@ahduni.edu.in"
    assert identity.name == name


async def test_spaces_around_the_email_are_trimmed() -> None:
    identity = await _verifier().verify("test:  a@ahduni.edu.in  :A")

    assert identity.email == "a@ahduni.edu.in"


@pytest.mark.parametrize("token", ["test:", "test::Nobody", "test:nobody:Name", "test: :x"])
async def test_a_test_token_without_an_email_is_invalid(token: str) -> None:
    with pytest.raises(InvalidGoogleTokenError):
        await _verifier().verify(token)


@pytest.mark.parametrize(
    "token", ["header.payload.signature", "TEST:a@ahduni.edu.in:A", " test:a@ahduni.edu.in:A", "t"]
)
async def test_other_tokens_go_to_the_real_verifier(token: str) -> None:
    fallback = FakeGoogleVerifier(au_identity(email="real@ahduni.edu.in"))

    identity = await TestModeVerifier(fallback).verify(token)

    assert identity.email == "real@ahduni.edu.in"
    assert fallback.tokens == [token]


def test_the_app_uses_the_test_verifier_only_when_the_flag_is_on() -> None:
    on = create_app(make_test_config(AUTH_TEST_MODE=True))
    off = create_app(make_test_config())

    assert isinstance(on.state.google_verifier, TestModeVerifier)
    assert isinstance(off.state.google_verifier, GoogleIdTokenVerifier)


@pytest.mark.parametrize("app_env", ["development", "test"])
def test_turning_it_on_logs_a_warning(app_env: str, caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="app.main"):
        create_app(make_test_config(APP_ENV=app_env, AUTH_TEST_MODE=True))

    assert any("AUTH_TEST_MODE is on" in record.getMessage() for record in caplog.records)


def test_create_app_refuses_it_in_production_even_without_config_validation() -> None:
    # model_copy(update=...) skips the validator that normally refuses this combination.
    unchecked = make_prod_config().model_copy(update={"AUTH_TEST_MODE": True})

    with pytest.raises(RuntimeError, match="AUTH_TEST_MODE"):
        create_app(unchecked)


def test_the_test_verifier_is_not_in_the_google_module() -> None:
    assert not hasattr(google_module, "TestModeVerifier")
    assert "TestModeVerifier" not in google_module.__all__


def test_an_app_without_the_flag_never_imports_the_test_verifier() -> None:
    code = (
        "import sys\n"
        "from app.main import create_app\n"
        "from tests.conftest import make_test_config\n"
        "create_app(make_test_config())\n"
        "print('app.auth.test_mode' in sys.modules)\n"
    )
    result = subprocess.run(  # noqa: S603 (fixed interpreter and code)
        [sys.executable, "-c", code],
        cwd=BACKEND_DIR,
        capture_output=True,
        text=True,
        check=True,
    )

    assert result.stdout.strip() == "False"


# Security review (19 Dec 2026): Cloud Run is always on the public internet. A deployment that
# lost APP_ENV=production (the default is development) must still never accept test tokens.
@pytest.mark.parametrize("app_env", ["development", "test"])
def test_it_is_refused_on_cloud_run_whatever_app_env_says(app_env: str) -> None:
    with pytest.raises(ValidationError, match="AUTH_TEST_MODE can never be true on Cloud Run"):
        make_test_config(APP_ENV=app_env, AUTH_TEST_MODE=True, K_SERVICE="api")


def test_create_app_refuses_it_on_cloud_run_even_without_config_validation() -> None:
    unchecked = make_test_config(K_SERVICE="api").model_copy(update={"AUTH_TEST_MODE": True})

    with pytest.raises(RuntimeError, match="AUTH_TEST_MODE"):
        create_app(unchecked)
