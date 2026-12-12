"""Shared pytest fixtures for backend unit and integration tests.

Database tests: mark them ``@pytest.mark.db`` (or ``pytestmark = pytest.mark.db``) and use
``db_session``. They run against ``TEST_DATABASE_URL`` (default below), migrated with the real
Alembic migrations once per session. Locally they are skipped when PostgreSQL is unreachable; in
CI (``CI=true``) they fail instead.

Acting as a user (``db`` tests)::

    async def test_something(make_user: MakeUser, client_as: ClientAs) -> None:
        user = await make_user(role=Role.SUPER_ADMIN)
        resp = await client_as(user).get("/api/v1/me")
"""

import asyncio
import functools
import itertools
import os
from argparse import Namespace
from collections.abc import AsyncIterator, Callable, Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from typing import Any, Protocol
from uuid import uuid4

import httpx
import pytest
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from pydantic import SecretStr
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.auth.session import CSRF_COOKIE, SESSION_COOKIE, create_session_token, new_csrf_token
from app.core.config import AppConfig, get_config
from app.core.time import today_ist
from app.db.session import get_session
from app.main import create_app
from app.models.enums import STAFF_ROLES, Role, VerificationStatus
from app.models.user import User

# Fake URLs for AppConfig unit tests; nothing connects to them.
TEST_DATABASE_URL = "postgresql+asyncpg://au_sports_app:test-pass@localhost:5432/au_sports_test"
TEST_MIGRATION_URL = "postgresql+asyncpg://au_sports_owner:test-pass@localhost:5432/au_sports_test"
TEST_JWT_SECRET = "test-jwt-secret-that-is-longer-than-32-bytes-0123456789"  # noqa: S105

# Real database for `db` tests, overridable with the TEST_DATABASE_URL environment variable.
DEFAULT_DB_TEST_URL = "postgresql+asyncpg://postgres:postgres@localhost:5432/au_sports_test"
BACKEND_DIR = Path(__file__).resolve().parent.parent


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


# --- Database test support -----------------------------------------------------------------


def db_test_url() -> str:
    """Return the URL of the PostgreSQL database that `db` tests may wipe."""
    return os.environ.get("TEST_DATABASE_URL", "").strip() or DEFAULT_DB_TEST_URL


def make_alembic_config(url: str) -> Config:
    """Alembic config for programmatic runs against ``url`` (same as ``alembic -x url=...``).

    Run commands with ``await asyncio.to_thread(command.upgrade, cfg, "head")``: env.py calls
    ``asyncio.run()``, which cannot run inside the test event loop.
    """
    cfg = Config(str(BACKEND_DIR / "alembic.ini"), cmd_opts=Namespace(x=[f"url={url}"]))
    cfg.set_main_option("script_location", str(BACKEND_DIR / "alembic"))
    cfg.attributes["configure_logger"] = False
    return cfg


def _require_test_database_name(url: str) -> None:
    """Refuse to touch any database whose name does not end in ``_test``."""
    database = make_url(url).database or ""
    if not database.endswith("_test"):
        pytest.fail(
            f"Refusing to run db tests against database {database!r}: TEST_DATABASE_URL must "
            "name a database ending in '_test' (the tests drop and recreate its public schema).",
            pytrace=False,
        )


@functools.cache
def _database_unavailable_reason(url: str) -> str | None:
    """Try one connection; return why it failed, or ``None`` when PostgreSQL answers."""

    async def probe() -> None:
        engine = create_async_engine(url, poolclass=NullPool, connect_args={"timeout": 5})
        try:
            async with engine.connect() as conn:
                await conn.execute(text("SELECT 1"))
        finally:
            await engine.dispose()

    try:
        # A separate thread keeps asyncio.run() away from pytest-asyncio's event loop.
        with ThreadPoolExecutor(max_workers=1) as executor:
            executor.submit(lambda: asyncio.run(probe())).result()
    except Exception as exc:
        first_line = (str(exc).splitlines() or [""])[0]
        return f"{type(exc).__name__}: {first_line}"
    return None


def require_test_database() -> str:
    """Return the test DB URL; skip (locally) or fail (CI=true) when it is unusable."""
    url = db_test_url()
    _require_test_database_name(url)
    reason = _database_unavailable_reason(url)
    if reason is not None:
        message = (
            f"PostgreSQL test database is unreachable ({reason}). Start PostgreSQL 16 and set "
            "TEST_DATABASE_URL to run the `db` tests."
        )
        if os.environ.get("CI", "").strip().lower() == "true":
            pytest.fail(message, pytrace=False)
        pytest.skip(message)
    return url


@pytest.hookimpl(tryfirst=True)
def pytest_runtest_setup(item: pytest.Item) -> None:
    """Apply the skip-locally / fail-in-CI rule to every test marked ``db``."""
    if item.get_closest_marker("db") is not None:
        require_test_database()


@pytest.fixture(scope="session")
async def migrated_engine() -> AsyncIterator[AsyncEngine]:
    """Engine on a freshly migrated test database (empty public schema + ``alembic upgrade head``).

    Tests run against the real migrations, never ``metadata.create_all()``.
    """
    url = require_test_database()
    engine = create_async_engine(url, poolclass=NullPool)
    try:
        # Recreating schema public also drops every grant and default privilege on it (for
        # example the ones #11's init script gives the app role on au_sports_test), so the
        # test database URL must connect as the database owner or a superuser.
        async with engine.begin() as conn:
            await conn.execute(text("DROP SCHEMA IF EXISTS public CASCADE"))
            await conn.execute(text("CREATE SCHEMA public"))
        await asyncio.to_thread(command.upgrade, make_alembic_config(url), "head")
        yield engine
    finally:
        await engine.dispose()


@pytest.fixture
async def db_session(migrated_engine: AsyncEngine) -> AsyncIterator[AsyncSession]:
    """Session whose work is rolled back after the test.

    One connection holds an outer transaction; the session runs inside SAVEPOINTs, so code under
    test may call ``commit()`` and ``rollback()`` freely and nothing outlives the test. After an
    expected IntegrityError, call ``await db_session.rollback()`` before using the session again.
    """
    async with migrated_engine.connect() as conn:
        outer = await conn.begin()
        session = AsyncSession(
            bind=conn,
            join_transaction_mode="create_savepoint",
            expire_on_commit=False,
        )
        try:
            yield session
        finally:
            await session.close()
            await outer.rollback()


# --- Acting as a user ------------------------------------------------------------------------

TEST_BASE_URL = "http://testserver"
# http.cookiejar keys host-only cookies for a dotless host as "<host>.local". Using the same key
# lets the app's Set-Cookie headers replace or clear the helper's cookies, as in a browser.
TEST_COOKIE_DOMAIN = "testserver.local"


def parse_set_cookies(headers: Iterable[str]) -> dict[str, tuple[str, set[str]]]:
    """Map cookie name -> (value, attributes) for raw ``Set-Cookie`` header values.

    Attributes are lowercased (names and the ``SameSite`` value are case-insensitive), e.g.
    ``{"httponly", "max-age=0", "path=/", "samesite=lax"}``. A repeated cookie name fails.
    """
    cookies: dict[str, tuple[str, set[str]]] = {}
    for raw in headers:
        first, *attributes = [part.strip() for part in raw.split(";")]
        name, _, value = first.partition("=")
        assert name not in cookies, f"duplicate Set-Cookie for {name}"
        cookies[name] = (value, {attribute.lower() for attribute in attributes})
    return cookies


class MakeUser(Protocol):
    """Signature of the ``make_user`` fixture."""

    async def __call__(
        self,
        *,
        role: Role = ...,
        verification_status: VerificationStatus | None = ...,
        **fields: Any,
    ) -> User: ...


ClientAs = Callable[[User], httpx.AsyncClient]
"""Signature of the ``client_as`` fixture."""


@pytest.fixture
def make_user(db_session: AsyncSession) -> MakeUser:
    """Insert a ``users`` row (flushed, rolled back after the test) and return it.

    Defaults: a unique ``@ahduni.edu.in`` email and a name; staff are ``APPROVED``, students
    ``PENDING``; an ``APPROVED`` student gets ``verified_until`` 180 days ahead. Any other column
    can be passed as a keyword (``program_id=...``, ``verified_until=None``, ...).
    """
    counter = itertools.count(1)

    async def _make_user(
        *,
        role: Role = Role.STUDENT,
        verification_status: VerificationStatus | None = None,
        **fields: Any,
    ) -> User:
        n = next(counter)
        if verification_status is None:
            verification_status = (
                VerificationStatus.APPROVED if role in STAFF_ROLES else VerificationStatus.PENDING
            )
        values: dict[str, Any] = {
            "email": f"test.user{n}.{uuid4().hex[:8]}@ahduni.edu.in",
            "full_name": f"Test User {n}",
        }
        if role == Role.STUDENT and verification_status == VerificationStatus.APPROVED:
            values["verified_until"] = today_ist() + timedelta(days=180)
        values.update(fields)
        user = User(role=role, verification_status=verification_status, **values)
        db_session.add(user)
        await db_session.flush()
        return user

    return _make_user


@pytest.fixture
def test_app(test_config: AppConfig, db_session: AsyncSession) -> FastAPI:
    """App under test whose ``get_session`` dependency yields the test ``db_session``.

    Tests may add their own routes to it before making requests.
    """
    app = create_app(test_config)

    async def _test_session() -> AsyncIterator[AsyncSession]:
        yield db_session

    app.dependency_overrides[get_session] = _test_session
    return app


@pytest.fixture
async def client_as(test_app: FastAPI, test_config: AppConfig) -> AsyncIterator[ClientAs]:
    """Return a factory: ``client_as(user)`` is an ``httpx.AsyncClient`` signed in as ``user``.

    The client sends a valid ``au_session`` cookie, the matching ``csrf_token`` cookie, the same
    token in ``X-CSRF-Token`` and an ``Origin`` from ``CORS_ORIGINS``. Clients close after the
    test.
    """
    clients: list[httpx.AsyncClient] = []

    def _client_as(user: User) -> httpx.AsyncClient:
        token, jti = create_session_token(user.id, test_config)
        csrf_token = new_csrf_token(jti, test_config)
        client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=test_app),
            base_url=TEST_BASE_URL,
            headers={"X-CSRF-Token": csrf_token, "Origin": test_config.CORS_ORIGINS[0]},
        )
        client.cookies.set(SESSION_COOKIE, token, domain=TEST_COOKIE_DOMAIN)
        client.cookies.set(CSRF_COOKIE, csrf_token, domain=TEST_COOKIE_DOMAIN)
        clients.append(client)
        return client

    try:
        yield _client_as
    finally:
        for client in clients:
            await client.aclose()
