"""AUTH_TEST_MODE (#91): allowed only with APP_ENV development or test, and only skips Google."""

from datetime import datetime

import pytest
from pydantic import ValidationError

from app.auth.google import InvalidGoogleTokenError
from app.auth.test_mode import TestModeVerifier
from app.core.time import IST
from app.e2e_fixtures import main, pick_slot
from app.main import create_app
from app.seed.slots import day_slots
from tests.conftest import make_prod_config, make_test_config
from tests.fake_google import FakeGoogleVerifier, au_identity


@pytest.mark.parametrize("env", ["development", "test"])
def test_test_mode_is_allowed_in_development_and_test(env: str) -> None:
    assert make_test_config(APP_ENV=env, AUTH_TEST_MODE=True).AUTH_TEST_MODE is True


def test_test_mode_defaults_to_off() -> None:
    assert make_test_config().AUTH_TEST_MODE is False


def test_production_refuses_test_mode_at_start_up() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(AUTH_TEST_MODE=True)

    assert "AUTH_TEST_MODE" in str(exc_info.value)


def test_the_app_uses_the_test_verifier_only_when_the_flag_is_on() -> None:
    on = create_app(make_test_config(AUTH_TEST_MODE=True))
    off = create_app(make_test_config())

    assert isinstance(on.state.google_verifier, TestModeVerifier)
    assert not isinstance(off.state.google_verifier, TestModeVerifier)


async def test_a_test_token_gives_the_email_and_name() -> None:
    identity = await TestModeVerifier(FakeGoogleVerifier()).verify("test:a.b@ahduni.edu.in:Ab Cd")

    assert (identity.email, identity.name) == ("a.b@ahduni.edu.in", "Ab Cd")
    assert identity.email_verified and identity.hosted_domain == "ahduni.edu.in"


async def test_a_test_token_for_another_domain_keeps_that_domain() -> None:
    identity = await TestModeVerifier(FakeGoogleVerifier()).verify("test:x@gmail.com:X")

    assert identity.hosted_domain == "gmail.com"  # the normal domain check refuses it


async def test_a_test_token_without_an_email_is_invalid() -> None:
    with pytest.raises(InvalidGoogleTokenError):
        await TestModeVerifier(FakeGoogleVerifier()).verify("test:nobody:Name")


async def test_other_tokens_go_to_the_real_verifier() -> None:
    fallback = FakeGoogleVerifier(au_identity(email="real@ahduni.edu.in"))

    identity = await TestModeVerifier(fallback).verify("eyJ.real.token")

    assert identity.email == "real@ahduni.edu.in" and fallback.tokens == ["eyJ.real.token"]


def test_fixtures_refuse_outside_app_env_test(monkeypatch: pytest.MonkeyPatch) -> None:
    for env in ("development", "production", ""):
        monkeypatch.setenv("APP_ENV", env)
        assert main(["reset"]) == 2
    monkeypatch.delenv("APP_ENV")
    assert (
        main(["seed-booking", "--student", "a@ahduni.edu.in", "--venue", "V", "--slot", "next"])
        == 2
    )


def test_pick_slot_finds_current_next_and_tomorrow() -> None:
    now = datetime(2026, 12, 14, 10, 30, tzinfo=IST)
    slots = [
        slot
        for day in (now.date(), now.date().replace(day=15))
        for slot in day_slots(
            day,
            opening=datetime.min.time(),
            closing=datetime.max.time().replace(microsecond=0),
            slot_mins=60,
            walk_in_cutoff_mins=0,
        )
    ]

    assert pick_slot(slots, "current", now).start.hour == 10
    assert pick_slot(slots, "next", now).start.hour == 11
    assert pick_slot(slots, "tomorrow-10:00", now).start == datetime(2026, 12, 15, 10, tzinfo=IST)
