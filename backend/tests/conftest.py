"""Shared pytest fixtures for backend unit and integration tests."""

from collections.abc import Iterator

import pytest

from app.core.config import AppConfig, get_config


@pytest.fixture(autouse=True)
def _clear_config_cache() -> Iterator[None]:
    """Ensure lru_cached AppConfig never leaks across tests."""
    get_config.cache_clear()
    yield
    get_config.cache_clear()


@pytest.fixture
def test_config() -> AppConfig:
    """Return an AppConfig configured for unit tests without a DB connection."""
    return AppConfig(APP_ENV="test", LOG_LEVEL="INFO", DATABASE_URL=None)
