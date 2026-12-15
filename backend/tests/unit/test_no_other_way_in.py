"""Security review AUTH-3 (#101, decision G34): no way in but Google, under production settings.

A test sign-in mode that skips Google's signature check may exist only in development and test,
and the app must refuse to start with it in production. ``AUTH_TEST_MODE`` (#83) is that mode: it
adds no route, the config refuses it in production, and a production app uses the real
``GoogleIdTokenVerifier`` and never imports ``app.auth.test_mode``
(``tests/unit/test_auth_test_mode.py``). Tests swap the verifier through ``dependency_overrides``.
These tests fail the day a login route or a fake verifier reaches a production app.
"""

import re
from collections.abc import Iterable, Iterator
from typing import Any

import pytest
from fastapi.routing import APIRoute
from pydantic import ValidationError

from app.auth.google import GoogleIdTokenVerifier
from app.main import create_app
from tests.conftest import make_prod_config

SUSPICIOUS = re.compile(
    r"login|signin|sign-in|impersonat|masquerade|dev|test|debug|fake|token", re.IGNORECASE
)


def _walk(routes: Iterable[Any]) -> Iterator[APIRoute]:
    for route in routes:
        if hasattr(route, "original_router"):  # an included router
            yield from _walk(route.original_router.routes)
        elif isinstance(route, APIRoute):
            yield route


def _routes() -> set[tuple[str, str]]:
    """Every (method, path) of a production app; paths below the ``/api/v1`` prefix."""
    app = create_app(make_prod_config())
    return {(method, route.path) for route in _walk(app.routes) for method in route.methods or ()}


def test_the_only_session_routes_in_production_are_google_sign_in_and_logout() -> None:
    routes = _routes()
    assert ("GET", "/me") in routes  # the walk really sees the API
    auth = {route for route in routes if route[1].startswith("/auth")}
    assert auth == {("POST", "/auth/google"), ("POST", "/auth/logout")}


def test_no_production_route_looks_like_a_back_door() -> None:
    assert [route for route in _routes() if SUSPICIOUS.search(route[1])] == []


def test_production_verifies_every_token_with_google() -> None:
    app = create_app(make_prod_config())
    assert type(app.state.google_verifier) is GoogleIdTokenVerifier
    assert app.dependency_overrides == {}


def test_production_refuses_the_test_sign_in_mode() -> None:
    with pytest.raises(ValidationError, match="AUTH_TEST_MODE"):
        make_prod_config(AUTH_TEST_MODE=True)
