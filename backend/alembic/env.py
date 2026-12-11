"""Async Alembic environment skeleton (#3; metadata & naming conventions wired in #12)."""

import asyncio
from logging.config import fileConfig

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import pool
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import async_engine_from_config

from alembic import context

config = context.config

if config.config_file_name is not None:
    fileConfig(config.config_file_name)

# Wired to Base.metadata in #12.
target_metadata = None


class _MigrationEnv(BaseSettings):
    model_config = SettingsConfigDict(
        # Same files as AppConfig: the repo-root .env (copied from .env.example), then backend/.env.
        env_file=("../.env", ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    MIGRATION_DATABASE_URL: SecretStr | None = None
    DATABASE_URL: SecretStr | None = None


def _normalize_async_url(url: str) -> str:
    if url.startswith("postgres://"):
        return f"postgresql+asyncpg://{url.removeprefix('postgres://')}"
    if url.startswith("postgresql://"):
        return f"postgresql+asyncpg://{url.removeprefix('postgresql://')}"
    return url


def _get_database_url() -> str:
    env = _MigrationEnv()
    migration_url = (
        env.MIGRATION_DATABASE_URL.get_secret_value().strip()
        if env.MIGRATION_DATABASE_URL is not None
        else ""
    )
    app_url = env.DATABASE_URL.get_secret_value().strip() if env.DATABASE_URL is not None else ""
    url = migration_url or app_url
    if not url:
        raise RuntimeError(
            "Set MIGRATION_DATABASE_URL or DATABASE_URL before running Alembic migrations."
        )
    return _normalize_async_url(url)


def run_migrations_offline() -> None:
    """Run migrations in offline mode."""
    context.configure(
        url=_get_database_url(),
        target_metadata=target_metadata,
        literal_binds=True,
        dialect_opts={"paramstyle": "named"},
    )

    with context.begin_transaction():
        context.run_migrations()


def do_run_migrations(connection: Connection) -> None:
    """Run migrations against an active synchronous connection wrapper."""
    context.configure(connection=connection, target_metadata=target_metadata)

    with context.begin_transaction():
        context.run_migrations()


async def run_async_migrations() -> None:
    """Create an async engine from the environment URL and run migrations."""
    section = config.get_section(config.config_ini_section, {})
    section["sqlalchemy.url"] = _get_database_url()

    connectable = async_engine_from_config(
        section,
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )

    async with connectable.connect() as connection:
        await connection.run_sync(do_run_migrations)

    await connectable.dispose()


def run_migrations_online() -> None:
    """Run migrations in online mode."""
    asyncio.run(run_async_migrations())


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
