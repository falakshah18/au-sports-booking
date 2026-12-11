"""Typed application configuration loaded from environment variables."""

from functools import lru_cache
from typing import Literal

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class AppConfig(BaseSettings):
    """Minimal application configuration for platform bootstrap (#3; full list in #10)."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    APP_ENV: Literal["development", "test", "production"] = "development"
    LOG_LEVEL: str = "INFO"
    DATABASE_URL: SecretStr | None = None


@lru_cache
def get_config() -> AppConfig:
    """Return a cached AppConfig instance."""
    return AppConfig()
