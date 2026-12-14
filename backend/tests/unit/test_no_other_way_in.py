"""Security review AUTH-3 (#101, decision G34): no way in but Google, under production settings.

A test sign-in mode that skips Google's signature check may exist only in development and test,
and the app must refuse to start with it in production. None exists today: every environment uses
the real ``GoogleIdTokenVerifier`` and tests swap it through ``dependency_overrides``. These tests
fail the day a login route or a fake verifier reaches a production app.
"""

import re

from fastapi.routing import APIRoute

from app.auth.google import GoogleIdTokenVerifier
from app.main import create_app
from tests.conftest import make_prod_config

SUSPICIOUS = re.compile(
    r"login|signin|sign-in|impersonat|masquerade|dev|test|debug|fake|token", re.IGNORECASE
)


def _routes() -> set[tuple[str, str]]:
    app = create_app(make_prod_config())
    return {
        (method, route.path)
        for route in app.routes
        if isinstance(route, APIRoute)
        for method in route.methods
    }


def test_the_only_session_routes_in_production_are_google_sign_in_and_logout() -> None:
    auth = {route for route in _routes() if route[1].startswith("/api/v1/auth")}
    assert auth == {("POST", "/api/v1/auth/google"), ("POST", "/api/v1/auth/logout")}


def test_no_production_route_looks_like_a_back_door() -> None:
    assert [route for route in _routes() if SUSPICIOUS.search(route[1])] == []


def test_production_verifies_every_token_with_google() -> None:
    app = create_app(make_prod_config())
    assert type(app.state.google_verifier) is GoogleIdTokenVerifier
    assert app.dependency_overrides == {}
