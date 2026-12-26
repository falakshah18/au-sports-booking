"""FastAPI application factory and module-level ASGI entrypoint."""

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import cache

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api import invite
from app.api.v1 import internal
from app.api.v1.router import api_router
from app.auth.google import GoogleIdTokenVerifier, GoogleTokenVerifier
from app.auth.permissions import assert_admin_routes_protected
from app.auth.scheduler_caller import SchedulerCallerVerifier
from app.core.config import AppConfig, get_config
from app.core.errors import UnhandledExceptionMiddleware, register_exception_handlers
from app.core.logging import AccessLogMiddleware, configure_logging
from app.core.request_id import RequestIdMiddleware
from app.db.errors import register_database_error_handlers
from app.db.session import create_engine, create_session_factory
from app.middleware.body_size import BodySizeLimitMiddleware
from app.middleware.csrf import CsrfMiddleware
from app.middleware.security_headers import SecurityHeadersMiddleware
from app.services.bootstrap import warn_if_no_super_admin
from app.services.email.smtp import build_smtp_sender
from app.services.id_card_images import check_image_support
from app.storage.id_cards import ensure_storage_dir
from app.worker.tick import build_tick_runner

logger = logging.getLogger(__name__)


async def _warn_if_no_super_admin(
    session_factory: async_sessionmaker[AsyncSession], config: AppConfig
) -> None:
    """Startup WARNING when there is no Super admin and ``SUPER_ADMIN_EMAILS`` is empty (#29).

    Best effort: the database may not be ready yet, and that must never stop the API starting.
    """
    if config.SUPER_ADMIN_EMAILS:
        return
    try:
        async with session_factory() as session:
            await warn_if_no_super_admin(session, config.SUPER_ADMIN_EMAILS)
    except Exception as exc:
        # The class name only: an error message could carry connection details.
        logger.warning("Could not check for a super_admin at startup (%s)", type(exc).__name__)


def _sign_in_verifier(config: AppConfig, google: GoogleIdTokenVerifier) -> GoogleTokenVerifier:
    """Google's verifier, wrapped by the ``AUTH_TEST_MODE`` one only when that flag is on (#83).

    ``AppConfig`` already refuses the flag outside development and test; this checks again (for
    a config built without validation) and imports the test verifier only when it is used, so a
    production process never loads it.
    """
    if not config.AUTH_TEST_MODE:
        return google
    if config.APP_ENV not in ("development", "test"):
        raise RuntimeError("AUTH_TEST_MODE can only be true when APP_ENV is development or test.")
    if config.K_SERVICE:
        raise RuntimeError("AUTH_TEST_MODE can never be true on Cloud Run (K_SERVICE is set).")
    from app.auth.test_mode import TestModeVerifier  # here, so production never imports it

    logger.warning(
        "AUTH_TEST_MODE is on: POST /auth/google accepts test:<email>:<name> tokens without "
        "Google's signature check (APP_ENV=%s).",
        config.APP_ENV,
    )
    return TestModeVerifier(google)


def create_app(config: AppConfig | None = None) -> FastAPI:
    """Build and configure the FastAPI application instance."""
    resolved_config = config if config is not None else get_config()
    configure_logging(resolved_config.LOG_LEVEL)
    is_production = resolved_config.APP_ENV == "production"

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        # Again at startup, for routes added after create_app() returned.
        assert_admin_routes_protected(application.routes)
        application.state.config = resolved_config
        # Refuse to start without writable private photo storage or a working image stack.
        ensure_storage_dir(resolved_config.ID_CARD_STORAGE_DIR)
        check_image_support()
        logger.info(
            "Starting Ahmedabad University Sports Booking API with config: %s",
            resolved_config.safe_summary(),
        )

        db_url = resolved_config.DATABASE_URL.get_secret_value()
        engine = create_engine(db_url)
        application.state.engine = engine
        application.state.session_factory = create_session_factory(engine)
        await _warn_if_no_super_admin(application.state.session_factory, resolved_config)
        if scheduler_verifier is not None:
            # One runner per process: it remembers an SMTP or quota pause between wake-ups.
            application.state.tick_runner = build_tick_runner(
                engine, build_smtp_sender(resolved_config), resolved_config
            )

        try:
            yield
        finally:
            await engine.dispose()
            google_verifier.close()
            if scheduler_verifier is not None:
                scheduler_verifier.close()

    docs_url = None if is_production else "/api/v1/docs"
    application = FastAPI(
        title="Ahmedabad University Sports Booking API",
        openapi_url=None if is_production else "/api/v1/openapi.json",
        docs_url=docs_url,
        redoc_url=None,
        lifespan=lifespan,
    )
    application.state.config = resolved_config
    # One verifier per app, so its cached HTTP session keeps Google's certificates between
    # sign-ins. Tests override the get_google_verifier dependency instead.
    google_verifier = GoogleIdTokenVerifier(resolved_config.GOOGLE_CLIENT_ID)
    application.state.google_verifier = _sign_in_verifier(resolved_config, google_verifier)
    # Cloud Scheduler's wake-up route (ADR-016), only where it is configured (Cloud Run).
    scheduler_verifier: SchedulerCallerVerifier | None = None
    if resolved_config.TICK_AUDIENCE is not None and resolved_config.TICK_CALLER_EMAIL is not None:
        scheduler_verifier = SchedulerCallerVerifier(
            resolved_config.TICK_AUDIENCE, resolved_config.TICK_CALLER_EMAIL
        )
        application.state.scheduler_caller_verifier = scheduler_verifier
    register_exception_handlers(application)
    register_database_error_handlers(application)

    # Starlette runs middleware LIFO (last added = outermost), so add them innermost first.
    # Request order, outermost first:
    #   RequestIdMiddleware -> AccessLogMiddleware -> SecurityHeadersMiddleware -> CORSMiddleware
    #   -> UnhandledExceptionMiddleware -> CsrfMiddleware -> routes
    # CORS stays outside CSRF: preflights never reach the CSRF check, and a CSRF 403 still gets
    # CORS headers for an allowed origin (so the SPA can read the error envelope).
    # UnhandledExceptionMiddleware sits inside CORS (so a 500 envelope gets CORS headers too) and
    # outside CSRF (so even a failure in the CSRF check becomes the generic 500 envelope).
    # Innermost: refuses an oversized body before any route reads it (#296, no nginx on Cloud Run).
    application.add_middleware(BodySizeLimitMiddleware)
    application.add_middleware(CsrfMiddleware, config=resolved_config)
    application.add_middleware(UnhandledExceptionMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_config.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE"],
        allow_headers=["Content-Type", "X-CSRF-Token", "X-Request-ID"],
        expose_headers=["X-Request-ID"],
        max_age=600,
    )
    application.add_middleware(
        SecurityHeadersMiddleware, docs_path=docs_url, hsts=resolved_config.COOKIE_SECURE
    )
    application.add_middleware(
        AccessLogMiddleware, trusted_proxy_hops=resolved_config.TRUSTED_PROXY_HOPS
    )
    application.add_middleware(RequestIdMiddleware)

    application.include_router(api_router, prefix="/api/v1")
    # Link previews of Invite friends links, outside /api/v1 (ADR-018): /invite, /invite/card.jpg.
    application.include_router(invite.router)
    if scheduler_verifier is not None:
        application.include_router(internal.router, prefix="/api/v1")
    # Deny by default: refuse to build an app with an /api/v1/admin route that declares no
    # require_permission(...) dependency (permissions.md §4).
    assert_admin_routes_protected(application.routes)
    return application


@cache
def _default_app() -> FastAPI:
    """Build the process-wide app once, from environment configuration."""
    return create_app()


def __getattr__(name: str) -> FastAPI:
    """Lazily create the ASGI app for `uvicorn app.main:app` without breaking test imports.

    Importing `create_app` must not require a valid environment, so `app` is built on first
    access (PEP 562) and cached, so every access returns the same instance.
    """
    if name == "app":
        return _default_app()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
