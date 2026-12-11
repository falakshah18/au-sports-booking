"""Unit tests for the FastAPI application factory, lifespan, and OpenAPI visibility."""

import httpx
import pytest
from pydantic import SecretStr

from app.core.config import AppConfig
from app.main import create_app


async def test_create_app_accepts_injected_config(test_config: AppConfig) -> None:
    app = create_app(test_config)

    assert app.title == "AU Sports Booking API"
    assert app.state.config is test_config


async def test_openapi_and_docs_enabled_in_development() -> None:
    app = create_app(AppConfig(APP_ENV="development", DATABASE_URL=None))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        openapi_resp = await client.get("/api/v1/openapi.json")
        docs_resp = await client.get("/api/v1/docs")

    assert openapi_resp.status_code == 200
    assert openapi_resp.json()["info"]["title"] == "AU Sports Booking API"
    assert docs_resp.status_code == 200


@pytest.mark.parametrize("path", ["/api/v1/openapi.json", "/api/v1/docs", "/redoc"])
async def test_openapi_and_docs_disabled_in_production(path: str) -> None:
    app = create_app(AppConfig(APP_ENV="production", DATABASE_URL=None))

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://testserver",
    ) as client:
        resp = await client.get(path)

    assert resp.status_code == 404


async def test_lifespan_without_database_url_skips_engine() -> None:
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=SecretStr("")))

    async with app.router.lifespan_context(app):
        assert app.state.engine is None
        assert app.state.session_factory is None


async def test_lifespan_creates_and_disposes_engine(monkeypatch: pytest.MonkeyPatch) -> None:
    disposed = False

    class _FakeEngine:
        async def dispose(self) -> None:
            nonlocal disposed
            disposed = True

    fake_engine = _FakeEngine()
    fake_factory = object()
    captured_urls: list[str] = []

    def _fake_create_engine(url: str) -> _FakeEngine:
        captured_urls.append(url)
        return fake_engine

    def _fake_create_session_factory(engine: _FakeEngine) -> object:
        assert engine is fake_engine
        return fake_factory

    monkeypatch.setattr("app.main.create_engine", _fake_create_engine)
    monkeypatch.setattr("app.main.create_session_factory", _fake_create_session_factory)

    db_url = "postgresql+asyncpg://user:pass@localhost:5432/au_sports"
    app = create_app(AppConfig(APP_ENV="test", DATABASE_URL=SecretStr(db_url)))

    async with app.router.lifespan_context(app):
        assert captured_urls == [db_url]
        assert app.state.engine is fake_engine
        assert app.state.session_factory is fake_factory
        assert not disposed

    assert disposed
