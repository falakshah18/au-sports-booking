"""FastAPI application factory and module-level ASGI entrypoint."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.v1.router import api_router
from app.core.config import AppConfig, get_config
from app.core.errors import register_exception_handlers
from app.core.logging import AccessLogMiddleware, configure_logging
from app.core.request_id import RequestIdMiddleware
from app.db.session import create_engine, create_session_factory


def create_app(config: AppConfig | None = None) -> FastAPI:
    """Build and configure the FastAPI application instance."""
    resolved_config = config if config is not None else get_config()
    configure_logging(resolved_config.LOG_LEVEL)
    is_production = resolved_config.APP_ENV == "production"

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        application.state.config = resolved_config
        engine = None
        application.state.engine = None
        application.state.session_factory = None

        if resolved_config.DATABASE_URL is not None:
            db_url = resolved_config.DATABASE_URL.get_secret_value()
            if db_url:
                engine = create_engine(db_url)
                application.state.engine = engine
                application.state.session_factory = create_session_factory(engine)

        try:
            yield
        finally:
            if engine is not None:
                await engine.dispose()

    application = FastAPI(
        title="AU Sports Booking API",
        openapi_url=None if is_production else "/api/v1/openapi.json",
        docs_url=None if is_production else "/api/v1/docs",
        redoc_url=None,
        lifespan=lifespan,
    )
    application.state.config = resolved_config
    register_exception_handlers(application)

    # Starlette runs middleware LIFO (last added = outermost):
    # RequestIdMiddleware (outermost) -> AccessLogMiddleware -> [CORSMiddleware in #10] -> routes
    application.add_middleware(AccessLogMiddleware)
    application.add_middleware(RequestIdMiddleware)

    application.include_router(api_router, prefix="/api/v1")
    return application


app = create_app()
