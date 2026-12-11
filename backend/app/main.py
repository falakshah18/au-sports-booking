"""FastAPI application factory and module-level ASGI entrypoint."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.v1.router import api_router
from app.core.config import AppConfig, get_config
from app.db.session import create_engine, create_session_factory

logger = logging.getLogger(__name__)


def create_app(config: AppConfig | None = None) -> FastAPI:
    """Build and configure the FastAPI application instance."""
    resolved_config = config if config is not None else get_config()
    is_production = resolved_config.APP_ENV == "production"

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        application.state.config = resolved_config
        logger.info(
            "Starting AU Sports Booking API with config: %s",
            resolved_config.safe_summary(),
        )

        db_url = resolved_config.DATABASE_URL.get_secret_value()
        engine = create_engine(db_url)
        application.state.engine = engine
        application.state.session_factory = create_session_factory(engine)

        try:
            yield
        finally:
            await engine.dispose()

    application = FastAPI(
        title="AU Sports Booking API",
        openapi_url=None if is_production else "/api/v1/openapi.json",
        docs_url=None if is_production else "/api/v1/docs",
        redoc_url=None,
        lifespan=lifespan,
    )
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_config.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE"],
        allow_headers=["Content-Type", "X-CSRF-Token", "X-Request-ID"],
        expose_headers=["X-Request-ID"],
    )
    application.state.config = resolved_config
    application.include_router(api_router, prefix="/api/v1")
    return application


def __getattr__(name: str) -> FastAPI:
    """Lazily create the ASGI app for `uvicorn app.main:app` without breaking test imports."""
    if name == "app":
        return create_app()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
