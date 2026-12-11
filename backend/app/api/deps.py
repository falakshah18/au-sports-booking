"""Shared FastAPI dependencies for API routes."""

from typing import cast

from fastapi import Request

from app.core.config import AppConfig
from app.db.session import get_session


def get_app_config(request: Request) -> AppConfig:
    """Return the AppConfig attached to the FastAPI application state."""
    return cast(AppConfig, request.app.state.config)


__all__ = ["get_app_config", "get_session"]
