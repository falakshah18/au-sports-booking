"""The E2E test clock (#91): TEST_CLOCK_OFFSET_SECONDS moves "now" back, in APP_ENV=test only.

The Playwright stack starts with the clock moved back to at most noon IST, so no journey crosses
midnight or depends on the time of day. Production and development never move the clock: the app
refuses to start with the variable set, and ``app.core.time`` ignores it outside ``test``.
"""

from datetime import UTC, datetime, timedelta

import pytest
from pydantic import ValidationError

from app.core import time as clock
from app.core.time import IST, now_ist, now_utc
from tests.conftest import make_prod_config, make_test_config


def _close(a: datetime, b: datetime) -> bool:
    return abs(a - b) < timedelta(seconds=5)


def test_no_offset_means_the_real_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("TEST_CLOCK_OFFSET_SECONDS", raising=False)

    assert _close(now_utc(), datetime.now(UTC))


def test_the_offset_moves_now_back_in_app_env_test(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("TEST_CLOCK_OFFSET_SECONDS", "-3600")

    assert _close(now_utc(), datetime.now(UTC) - timedelta(hours=1))
    assert _close(now_ist(), datetime.now(IST) - timedelta(hours=1))
    assert now_ist().tzinfo is IST
    assert clock.today_ist() == now_ist().date()


@pytest.mark.parametrize("env", ["production", "development", "", "TEST", " test"])
def test_the_offset_is_ignored_outside_app_env_test(
    monkeypatch: pytest.MonkeyPatch, env: str
) -> None:
    monkeypatch.setenv("APP_ENV", env)
    monkeypatch.setenv("TEST_CLOCK_OFFSET_SECONDS", "-3600")

    assert _close(now_utc(), datetime.now(UTC))


@pytest.mark.parametrize("raw", ["3600", "abc", "", "1e9", "-99999999999"])
def test_a_forward_or_unreadable_offset_is_ignored(
    monkeypatch: pytest.MonkeyPatch, raw: str
) -> None:
    # Forward would put session iat in the future (PyJWT refuses it); AppConfig rejects both.
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("TEST_CLOCK_OFFSET_SECONDS", raw)

    assert _close(now_utc(), datetime.now(UTC))


def test_config_accepts_a_backward_offset_in_test() -> None:
    assert make_test_config(TEST_CLOCK_OFFSET_SECONDS=-43_200).TEST_CLOCK_OFFSET_SECONDS == -43_200
    assert make_test_config().TEST_CLOCK_OFFSET_SECONDS == 0


@pytest.mark.parametrize("seconds", [1, 3600, -86_401])
def test_config_refuses_a_forward_or_too_large_offset(seconds: int) -> None:
    with pytest.raises(ValidationError):
        make_test_config(TEST_CLOCK_OFFSET_SECONDS=seconds)


def test_development_refuses_a_moved_clock() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(APP_ENV="development", TEST_CLOCK_OFFSET_SECONDS=-60)

    assert "TEST_CLOCK_OFFSET_SECONDS" in str(exc_info.value)


def test_production_refuses_a_moved_clock_at_start_up() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(TEST_CLOCK_OFFSET_SECONDS=-60)

    assert "TEST_CLOCK_OFFSET_SECONDS" in str(exc_info.value)


def test_production_still_starts_with_the_offset_at_zero() -> None:
    assert make_prod_config(TEST_CLOCK_OFFSET_SECONDS=0).APP_ENV == "production"
