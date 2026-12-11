"""Shared pytest fixtures for backend unit and integration tests."""

from collections.abc import Iterator

import pytest
from pydantic import SecretStr

from app.core.config import AppConfig, get_config

TEST_DATABASE_URL = "postgresql+asyncpg://au_sports_app:test-pass@localhost:5432/au_sports_test"
TEST_MIGRATION_URL = "postgresql+asyncpg://au_sports_owner:test-pass@localhost:5432/au_sports_test"
TEST_JWT_SECRET = "test-jwt-secret-that-is-longer-than-32-bytes-0123456789"  # noqa: S105


def make_test_config(**overrides: object) -> AppConfig:
    """Build a valid AppConfig for unit tests without reading local .env files."""
    defaults: dict[str, object] = {
        "APP_ENV": "test",
        "LOG_LEVEL": "INFO",
        "DATABASE_URL": SecretStr(TEST_DATABASE_URL),
        "JWT_SECRET": SecretStr(TEST_JWT_SECRET),
    }
    defaults.update(overrides)
    return AppConfig(_env_file=None, **defaults)  # type: ignore[arg-type]


def make_prod_config(**overrides: object) -> AppConfig:
    """Build a valid production AppConfig for testing production guardrails."""
    defaults: dict[str, object] = {
        "APP_ENV": "production",
        "LOG_LEVEL": "INFO",
        "DATABASE_URL": SecretStr(TEST_DATABASE_URL),
        "MIGRATION_DATABASE_URL": SecretStr(TEST_MIGRATION_URL),
        "GOOGLE_CLIENT_ID": "1234567890-abcdef.apps.googleusercontent.com",
        "JWT_SECRET": SecretStr("9f2c8d1e4a7b6c0f3e5d2a8b1c4e7f90a2b3c4d5e6f7a8b9"),
        "COOKIE_SECURE": True,
        "CORS_ORIGINS": ["https://sports.ahduni.edu.in"],
        "SMTP_SECURITY": "starttls",
    }
    defaults.update(overrides)
    return AppConfig(_env_file=None, **defaults)  # type: ignore[arg-type]


@pytest.fixture(autouse=True)
def _clear_config_cache() -> Iterator[None]:
    """Ensure lru_cached AppConfig never leaks across tests."""
    get_config.cache_clear()
    yield
    get_config.cache_clear()


@pytest.fixture
def test_config() -> AppConfig:
    """Return a valid AppConfig configured for unit tests."""
    return make_test_config()
