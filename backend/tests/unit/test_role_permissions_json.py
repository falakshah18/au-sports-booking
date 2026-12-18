"""docs/03-architecture/role-permissions.json equals the backend role map.

The JSON is the shared contract for frontend parity (#28): the frontend tests ``can()`` against it
in #84. Here it is compared with ``ROLE_PERMISSIONS``, ``permissions_for``, the Admin staff scope
in app/services/staff.py and the ``Permission`` constant in frontend/src/auth/permissions.ts
(parsed at test time, like the audit-action test). Since migration 0025 the permissions are fixed
per role: no setting adds any.
"""

import json
import re
from functools import cache
from pathlib import Path
from typing import Any

import pytest

from app.auth.permissions import ROLE_PERMISSIONS, Permission, permissions_for
from app.models.enums import STAFF_ROLES, Role
from app.models.user import User
from app.services.staff import STAFF_MANAGER_ROLES

REPO_ROOT = Path(__file__).resolve().parents[3]
ROLE_PERMISSIONS_JSON = REPO_ROOT / "docs" / "03-architecture" / "role-permissions.json"


@cache
def _doc() -> dict[str, Any]:
    data: dict[str, Any] = json.loads(ROLE_PERMISSIONS_JSON.read_text(encoding="utf-8"))
    return data


def _as_sets(mapping: dict[str, list[str]]) -> dict[str, set[str]]:
    for values in mapping.values():
        assert len(values) == len(set(values)), "a permission is listed twice"
    return {key: set(values) for key, values in mapping.items()}


def _frontend_permission_constant() -> dict[str, str]:
    """``NAME -> 'wire_value'`` from ``export const Permission = { ... } as const``."""
    path = REPO_ROOT / _doc()["frontend"]["file"]
    constant = _doc()["frontend"]["constant"]
    content = path.read_text(encoding="utf-8")
    match = re.search(rf"export const {constant} = \{{(?P<body>.*?)\}} as const;", content, re.S)
    assert match is not None, f"{constant} not found in {path}"
    pairs = dict(re.findall(r"^\s*([A-Z][A-Z0-9_]*)\s*:\s*'([a-z_]+)'", match["body"], re.M))
    assert pairs, f"no entries parsed from {constant}"
    return pairs


def test_permissions_are_the_wire_values_in_order() -> None:
    assert _doc()["permissions"] == [permission.value for permission in Permission]


def test_the_roles_are_exactly_the_backend_roles() -> None:
    assert list(_doc()["role_permissions"]) == ["student", "super_admin", "admin"]
    assert set(_doc()["role_permissions"]) == {role.value for role in Role}


def test_role_permissions_equal_the_backend_map() -> None:
    assert _as_sets(_doc()["role_permissions"]) == {
        role.value: {permission.value for permission in granted}
        for role, granted in ROLE_PERMISSIONS.items()
    }


@pytest.mark.parametrize("role", list(Role))
def test_permissions_for_is_the_role_map(role: Role) -> None:
    expected = _as_sets(_doc()["role_permissions"])[role.value]

    assert {permission.value for permission in permissions_for(User(role=role))} == expected


def test_super_admin_has_everything_and_admin_everything_but_booking_rules() -> None:
    roles = _as_sets(_doc()["role_permissions"])
    everything = set(_doc()["permissions"])

    assert roles["super_admin"] == everything
    assert roles["admin"] == everything - {"manage_setup"}
    assert roles["student"] == set()


def test_staff_scope_matches_the_staff_service() -> None:
    scope = _doc()["staff_scope"]
    holders = {
        role
        for role, granted in _as_sets(_doc()["role_permissions"]).items()
        if scope["permission"] in granted
    }

    assert scope["permission"] == Permission.MANAGE_STAFF
    assert holders == {role.value for role in STAFF_MANAGER_ROLES}
    assert set(scope["unrestricted"]) | set(scope["admin_may_manage"]) == {
        role.value for role in STAFF_ROLES
    }
    assert scope["admin_may_grant"] == scope["admin_may_manage"] == [Role.ADMIN.value]
    assert scope["unrestricted"] == [Role.SUPER_ADMIN.value]


def test_frontend_names_cover_every_permission() -> None:
    assert list(_doc()["frontend"]["names"]) == _doc()["permissions"]


def test_frontend_permission_constant_matches_the_mapping() -> None:
    expected = {name: value for value, name in _doc()["frontend"]["names"].items()}

    assert _frontend_permission_constant() == expected
