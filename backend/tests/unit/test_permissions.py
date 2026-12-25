"""Role -> permission map, the RBAC dependencies and the deny-by-default startup check (#28).

No database: the dependencies are called directly with in-memory ``User`` objects, and the
startup check runs on apps built here. Since migration 0025 the permissions are fixed per role:
no setting adds or removes any. The same behaviour on real requests is in
tests/authz/.
"""

from typing import Annotated, Any

import pytest
from fastapi import APIRouter, Depends, FastAPI, WebSocket
from starlette.routing import Host, Mount, Route, Router, WebSocketRoute

import app.main
from app.auth import permissions
from app.auth.dependencies import CurrentUser
from app.auth.permissions import (
    ROLE_PERMISSIONS,
    Permission,
    assert_admin_routes_protected,
    permissions_for,
    require_permission,
    require_roles,
    unprotected_admin_routes,
)
from app.core.config import AppConfig
from app.core.errors import ApiError, ErrorCode
from app.main import create_app
from app.models import enums
from app.models.enums import Role
from app.models.user import User

# Written from the sports office decisions of 14 Dec 2026 / permissions.md §4, not from code.
EXPECTED_MATRIX: dict[str, set[str]] = {
    "student": set(),
    "super_admin": {
        "view_dashboard",
        "view_bookings",
        "manage_bookings",
        "review_ids",
        "delete_id_photos",
        "block_courts",
        "manage_setup",
        "manage_staff",
        "view_history",
        "view_audit_log",
    },
    "admin": {
        "view_dashboard",
        "view_bookings",
        "manage_bookings",
        "review_ids",
        "delete_id_photos",
        "block_courts",
        "manage_staff",
        "view_history",
        "view_audit_log",
    },
}
FORBIDDEN = (ErrorCode.FORBIDDEN, "You don't have access to this.")
FORBIDDEN_ROLE = (ErrorCode.FORBIDDEN_ROLE, "You don't have permission to do this.")


def _denial(exc: pytest.ExceptionInfo[ApiError]) -> tuple[ErrorCode, str]:
    assert exc.value.status_code == 403
    return (exc.value.error_code, exc.value.message)


async def _endpoint() -> dict[str, bool]:
    return {"ok": True}


# --- Permission constants and the role map -------------------------------------------------


def test_permission_wire_values() -> None:
    assert [permission.value for permission in Permission] == [
        "view_dashboard",
        "view_bookings",
        "manage_bookings",
        "review_ids",
        "delete_id_photos",
        "block_courts",
        "manage_setup",
        "manage_staff",
        "view_history",
        "view_audit_log",
    ]


def test_role_is_the_shared_enum() -> None:
    assert permissions.Role is enums.Role
    assert permissions.STAFF_ROLES is enums.STAFF_ROLES


def test_every_role_has_an_entry() -> None:
    assert set(ROLE_PERMISSIONS) == set(Role)
    assert ROLE_PERMISSIONS[Role.STUDENT] == frozenset()
    assert ROLE_PERMISSIONS[Role.SUPER_ADMIN] == frozenset(Permission)
    assert ROLE_PERMISSIONS[Role.ADMIN] == frozenset(Permission) - {Permission.MANAGE_SETUP}


def test_role_permissions_is_read_only() -> None:
    with pytest.raises(TypeError):
        ROLE_PERMISSIONS[Role.ADMIN] = frozenset(Permission)  # type: ignore[index]


@pytest.mark.parametrize("role", list(Role))
def test_the_matrix(role: Role) -> None:
    assert permissions_for(User(role=role)) == EXPECTED_MATRIX[role.value]


def test_an_unknown_role_has_no_permissions() -> None:
    # A row that somehow holds a retired role (the CHECK forbids it since 0025) gets nothing.
    for retired in ("view_only", "reception_admin"):
        assert permissions_for(User(role=retired)) == frozenset()


def test_there_is_no_id_approver_setting_any_more() -> None:
    assert not hasattr(permissions, "effective_id_approver_roles")
    assert Permission.REVIEW_IDS in permissions_for(User(role=Role.ADMIN))


# --- require_permission ----------------------------------------------------------------------


def test_require_permission_marks_the_dependency() -> None:
    dependency = require_permission(Permission.BLOCK_COURTS, Permission.VIEW_DASHBOARD)

    assert dependency.__required_permissions__ == {
        Permission.BLOCK_COURTS,
        Permission.VIEW_DASHBOARD,
    }
    assert repr(dependency) == "require_permission(block_courts, view_dashboard)"


def test_require_permission_accepts_wire_values() -> None:
    dependency = require_permission("manage_setup")  # type: ignore[arg-type]

    assert dependency.__required_permissions__ == {Permission.MANAGE_SETUP}


def test_require_permission_needs_a_permission() -> None:
    with pytest.raises(ValueError, match="needs at least one Permission"):
        require_permission()


def test_require_permission_refuses_unknown_values() -> None:
    unknown: Any = "not_a_permission"

    with pytest.raises(ValueError, match="not a valid Permission"):
        require_permission(unknown)


@pytest.mark.parametrize("needed", [Permission.MANAGE_BOOKINGS, Permission.BLOCK_COURTS])
async def test_staff_with_the_permission_get_the_user_back(needed: Permission) -> None:
    user = User(role=Role.ADMIN)

    assert await require_permission(needed)(user) is user


async def test_a_student_gets_forbidden_on_a_permission_route() -> None:
    with pytest.raises(ApiError) as exc:
        await require_permission(Permission.VIEW_DASHBOARD)(User(role=Role.STUDENT))

    assert _denial(exc) == FORBIDDEN


@pytest.mark.parametrize(
    ("role", "needed"),
    [
        (Role.ADMIN, Permission.MANAGE_SETUP),
    ],
)
async def test_staff_without_the_permission_get_forbidden_role(
    role: Role, needed: Permission
) -> None:
    with pytest.raises(ApiError) as exc:
        await require_permission(needed)(User(role=role))

    assert _denial(exc) == FORBIDDEN_ROLE


async def test_every_listed_permission_is_needed() -> None:
    dependency = require_permission(Permission.VIEW_DASHBOARD, Permission.MANAGE_SETUP)

    with pytest.raises(ApiError) as exc:
        await dependency(User(role=Role.ADMIN))

    assert _denial(exc) == FORBIDDEN_ROLE


@pytest.mark.parametrize("needed", [p for p in Permission if p is not Permission.MANAGE_SETUP])
async def test_an_admin_passes_every_permission_but_booking_rules(needed: Permission) -> None:
    admin = User(role=Role.ADMIN)

    assert await require_permission(needed)(admin) is admin


# --- require_roles ---------------------------------------------------------------------------


def test_require_roles_marks_the_dependency() -> None:
    dependency = require_roles(Role.STUDENT)

    assert dependency.__required_roles__ == {Role.STUDENT}
    assert repr(dependency) == "require_roles(student)"


def test_require_roles_needs_a_role() -> None:
    with pytest.raises(ValueError, match="Role"):
        require_roles()


async def test_require_roles_returns_an_allowed_user() -> None:
    user = User(role=Role.STUDENT)

    assert await require_roles(Role.STUDENT)(user) is user


@pytest.mark.parametrize("role", sorted(enums.STAFF_ROLES))
async def test_staff_on_a_students_only_route_get_forbidden_role(role: Role) -> None:
    with pytest.raises(ApiError) as exc:
        await require_roles(Role.STUDENT)(User(role=role))

    assert _denial(exc) == FORBIDDEN_ROLE


async def test_a_student_refused_by_require_roles_gets_forbidden() -> None:
    with pytest.raises(ApiError) as exc:
        await require_roles(Role.SUPER_ADMIN)(User(role=Role.STUDENT))

    assert _denial(exc) == FORBIDDEN


# --- Deny by default: the /api/v1/admin startup check ----------------------------------------


def test_the_real_app_has_no_unprotected_admin_route(test_config: AppConfig) -> None:
    assert unprotected_admin_routes(create_app(test_config).routes) == []


def test_admin_routes_need_a_permission_dependency() -> None:
    application = FastAPI()
    view = require_permission(Permission.VIEW_DASHBOARD)

    async def as_parameter(user: Annotated[User, Depends(view)]) -> dict[str, bool]:
        return {"ok": True}

    async def nested(user: Annotated[User, Depends(as_parameter)]) -> dict[str, bool]:
        return {"ok": True}

    async def signed_in_only(user: CurrentUser) -> dict[str, bool]:
        return {"ok": True}

    application.add_api_route("/api/v1/admin/param", as_parameter)
    application.add_api_route("/api/v1/admin/nested", nested)
    application.add_api_route(
        "/api/v1/admin/route-deps", _endpoint, dependencies=[Depends(view)], methods=["POST"]
    )
    application.add_api_route("/api/v1/admin/none", _endpoint, methods=["DELETE"])
    application.add_api_route("/api/v1/admin/signed-in", signed_in_only)
    application.add_api_route(
        "/api/v1/admin/roles-only", _endpoint, dependencies=[Depends(require_roles(Role.STUDENT))]
    )
    application.add_api_route("/api/v1/admin", _endpoint)
    # Outside /api/v1/admin: not checked.
    application.add_api_route("/api/v1/administrator", _endpoint)
    application.add_api_route("/api/v1/bookings", _endpoint, methods=["POST"])

    assert unprotected_admin_routes(application.routes) == [
        "DELETE /api/v1/admin/none",
        "GET /api/v1/admin/signed-in",
        "GET /api/v1/admin/roles-only",
        "GET /api/v1/admin",
    ]


def test_router_level_dependencies_count() -> None:
    view = require_permission(Permission.VIEW_DASHBOARD)
    protected = APIRouter(prefix="/admin", dependencies=[Depends(view)])
    protected.add_api_route("/home", _endpoint)
    protected_on_include = APIRouter(prefix="/admin")
    protected_on_include.add_api_route("/analytics", _endpoint)
    bare = APIRouter(prefix="/admin")
    bare.add_api_route("/oops", _endpoint)
    api = APIRouter()
    api.include_router(protected)
    api.include_router(protected_on_include, dependencies=[Depends(view)])
    api.include_router(bare)
    application = FastAPI()
    application.include_router(api, prefix="/api/v1")

    assert unprotected_admin_routes(application.routes) == ["GET /api/v1/admin/oops"]


async def _plain_asgi_app(scope: Any, receive: Any, send: Any) -> None:
    """An ASGI app whose routes cannot be listed (like static files)."""


async def _starlette_endpoint(request: Any) -> None:
    return None


def _bare_fastapi() -> FastAPI:
    return FastAPI(openapi_url=None, docs_url=None, redoc_url=None)


def test_routes_inside_mounts_that_reach_admin_are_checked() -> None:
    view = require_permission(Permission.VIEW_DASHBOARD)
    application = FastAPI()
    # Mounted at /api/v1: a plain route under /admin is reachable at /api/v1/admin/y.
    application.router.routes.append(
        Mount(
            "/api/v1",
            routes=[Route("/admin/y", _starlette_endpoint), Route("/health", _starlette_endpoint)],
        )
    )
    # A sub-app mounted at /api, with its own included router.
    sub = _bare_fastapi()
    sub.add_api_route("/v1/admin/z", _endpoint)
    sub.add_api_route("/v1/admin/ok", _endpoint, dependencies=[Depends(view)])
    nested = APIRouter(prefix="/admin")
    nested.add_api_route("/included", _endpoint)
    sub.include_router(nested, prefix="/v1")
    application.mount("/api", sub)
    # A root mount reaches every path.
    root = _bare_fastapi()
    root.add_api_route("/api/v1/admin/root", _endpoint, methods=["DELETE"])
    application.mount("/", root)
    # Mounts elsewhere are left alone.
    elsewhere = _bare_fastapi()
    elsewhere.add_api_route("/admin/x", _endpoint)
    application.mount("/static", elsewhere)

    assert unprotected_admin_routes(application.routes) == [
        "GET,HEAD /api/v1/admin/y",
        "GET /api/v1/admin/z",
        "GET /api/v1/admin/included",
        "DELETE /api/v1/admin/root",
    ]


def test_a_mount_whose_routes_cannot_be_listed_is_unprotected() -> None:
    application = FastAPI()
    for path in ("/api/v1/admin/files", "/api/v1", "/api", "/other"):
        application.router.routes.append(Mount(path, app=_plain_asgi_app))
    # Mounted through an included router.
    router = APIRouter()
    router.mount("/admin/assets", _plain_asgi_app)
    application.include_router(router, prefix="/api/v1")

    assert unprotected_admin_routes(application.routes) == [
        "* /api/v1/admin/files",
        "* /api/v1",
        "* /api",
        "* /api/v1/admin/assets",
    ]


def test_parameter_and_catch_all_paths_that_can_match_admin_are_checked() -> None:
    view = require_permission(Permission.VIEW_DASHBOARD)
    application = FastAPI()
    application.add_api_route("/api/v1/admin{rest:path}", _endpoint)
    application.add_api_route("/api/v1/{section}/home", _endpoint)
    application.add_api_route("/api/{version}/admin/x", _endpoint)
    application.add_api_route("/{rest:path}", _endpoint, methods=["POST"])
    application.add_api_route("/api/v1/{section}/guarded", _endpoint, dependencies=[Depends(view)])
    # Cannot match a URL under /api/v1/admin.
    application.add_api_route("/api/v1/{number:int}/home", _endpoint)
    application.add_api_route("/api/v1/bookings/{id}/cancel", _endpoint)
    application.add_api_route("/api/v1/adminx", _endpoint)

    assert unprotected_admin_routes(application.routes) == [
        "GET /api/v1/admin{rest:path}",
        "GET /api/v1/{section}/home",
        "GET /api/{version}/admin/x",
        "POST /{rest:path}",
    ]


def test_hosts_and_websockets_under_admin_are_checked() -> None:
    view = require_permission(Permission.VIEW_DASHBOARD)
    application = FastAPI()
    application.router.routes.append(
        Host("admin.example", app=Router(routes=[Route("/api/v1/admin/h", _starlette_endpoint)]))
    )
    application.router.routes.append(Host("static.example", app=_plain_asgi_app))
    application.router.routes.append(WebSocketRoute("/api/v1/admin/ws", _starlette_endpoint))

    async def live(websocket: WebSocket) -> None:
        return None

    application.add_api_websocket_route("/api/v1/admin/live", live, dependencies=[Depends(view)])

    assert unprotected_admin_routes(application.routes) == [
        "GET,HEAD /api/v1/admin/h",
        "* host static.example /",
        "* /api/v1/admin/ws",
    ]


def test_assert_admin_routes_protected_names_every_route() -> None:
    application = FastAPI()
    application.add_api_route("/api/v1/admin/a", _endpoint)
    application.add_api_route("/api/v1/admin/b", _endpoint, methods=["PATCH"])

    with pytest.raises(RuntimeError) as exc:
        assert_admin_routes_protected(application.routes)

    assert "GET /api/v1/admin/a; PATCH /api/v1/admin/b" in str(exc.value)


def test_create_app_refuses_an_unprotected_admin_route(
    test_config: AppConfig, monkeypatch: pytest.MonkeyPatch
) -> None:
    router = APIRouter()
    router.add_api_route("/admin/oops", _endpoint)
    monkeypatch.setattr(app.main, "api_router", router)

    with pytest.raises(RuntimeError, match="GET /api/v1/admin/oops"):
        create_app(test_config)


async def test_startup_refuses_an_admin_route_added_after_create_app(
    test_config: AppConfig,
) -> None:
    application = create_app(test_config)
    application.add_api_route("/api/v1/admin/late", _endpoint)

    with pytest.raises(RuntimeError, match="GET /api/v1/admin/late"):
        async with application.router.lifespan_context(application):
            pass


def test_the_photo_delete_route_names_the_roles_that_may_call_it(test_config: AppConfig) -> None:
    """H-09 (25 Dec 2026): its summary said "(Super admin)", but Admins hold DELETE_ID_PHOTOS."""
    assert Permission.DELETE_ID_PHOTOS in ROLE_PERMISSIONS[Role.ADMIN]
    assert Permission.DELETE_ID_PHOTOS in ROLE_PERMISSIONS[Role.SUPER_ADMIN]
    operation = create_app(test_config).openapi()["paths"]["/api/v1/admin/users/{user_id}/id-card"]
    summary = operation["delete"]["summary"]
    assert "(Super admin)" not in summary
    assert summary.endswith("(Admins and Super admins)")
