"""The role-matrix table: who may call each staff and students-only endpoint.

Written by hand from docs/03-architecture/permissions.md §2-§4 and api-design.md "Access by Role"
(the endpoint tags), never imported from app code, so a drift between the docs and the code fails
tests/authz/test_role_matrix.py. Plain strings on purpose: no ``Role`` or ``Permission`` import.

The table already lists endpoints that are not built yet; a row runs as soon as its route is
registered and is skipped (and listed in the test summary) until then. Adding an ``/api/v1/admin``
route without a row here fails ``test_every_admin_route_is_in_the_table``.

Expected results (permissions are fixed per role since migration 0025: a Super admin holds all
ten, an Admin all but ``manage_setup``, the Booking rules page):

- a role that holds the permission gets anything except ``401``/``403``. An empty JSON body may
  give ``400``/``404``/``422``: FastAPI runs the permission dependency before it validates the
  body and parameters (it is declared first, see permissions.md §4);
- a staff role without it gets exactly ``403 FORBIDDEN_ROLE``;
- a student on any ``/admin/*`` endpoint gets exactly ``403 FORBIDDEN``;
- staff on a students-only endpoint (``require_roles(Role.STUDENT)``) get exactly
  ``403 FORBIDDEN_ROLE``;
- every role passes the role check of a "players" endpoint (booking for yourself and accepting
  the rules: students, and since 19 Dec 2026 staff booking for themselves, ADR-017). What each
  may then book is checked in the service (tests/integration/test_staff_self_booking.py).
"""

import re
from dataclasses import dataclass
from typing import Final

API_PREFIX: Final = "/api/v1"
ADMIN_PREFIX: Final = f"{API_PREFIX}/admin"

STUDENT: Final = "student"
SUPER_ADMIN: Final = "super_admin"
ADMIN: Final = "admin"
ROLES: Final = (STUDENT, SUPER_ADMIN, ADMIN)
ALL_STAFF: Final = frozenset({SUPER_ADMIN, ADMIN})

# The roles that hold each permission (permissions.md §4 table; api-design.md tags: [All staff],
# [SA]). An Admin is a Super admin without the Booking rules page.
STUDENTS_ONLY: Final = "students_only"
# Booking for yourself and accepting the rules: every role (ADR-017, 19 Dec 2026).
PLAYERS: Final = "players"
WHO_HAS: Final[dict[str, frozenset[str]]] = {
    "view_dashboard": ALL_STAFF,
    "view_bookings": ALL_STAFF,
    "manage_bookings": ALL_STAFF,
    "review_ids": ALL_STAFF,
    "delete_id_photos": ALL_STAFF,
    "block_courts": ALL_STAFF,
    "manage_setup": frozenset({SUPER_ADMIN}),
    "manage_staff": ALL_STAFF,
    "view_history": ALL_STAFF,
    "view_audit_log": ALL_STAFF,
    STUDENTS_ONLY: frozenset({STUDENT}),
    PLAYERS: frozenset(ROLES),
}

FORBIDDEN: Final = {"error_code": "FORBIDDEN", "message": "You don't have access to this."}
FORBIDDEN_ROLE: Final = {
    "error_code": "FORBIDDEN_ROLE",
    "message": "You don't have permission to do this.",
}

# A syntactically valid path parameter; no row with this id exists. Users, bookings and blocks
# have UUID ids (database.md).
_UUID: Final = "00000000-0000-4000-8000-000000000001"


def route_key(path: str) -> str:
    """A route template without parameter names: ``/users/{user_id}/x`` -> ``/users/{}/x``."""
    return re.sub(r"\{[^}]*\}", "{}", path)


@dataclass(frozen=True, slots=True)
class Endpoint:
    """One row: ``method`` + ``path`` (a template under ``/api/v1``) needs ``needs``."""

    method: str
    path: str
    needs: str
    params: tuple[tuple[str, str], ...] = ()

    @property
    def template(self) -> str:
        """The full route template, e.g. ``/api/v1/admin/blocks/{id}``."""
        return f"{API_PREFIX}{self.path}"

    @property
    def url(self) -> str:
        """A concrete URL with valid ids filled in."""
        return f"{API_PREFIX}{self.path.format(**dict(self.params))}"

    @property
    def key(self) -> tuple[str, str]:
        """Matches a registered route whatever its path parameters are called."""
        return (self.method, route_key(self.template))

    @property
    def allowed(self) -> frozenset[str]:
        return WHO_HAS[self.needs]

    def expected_denial(self, role: str) -> dict[str, str] | None:
        """The exact 403 body ``role`` must get, or ``None`` when ``role`` is allowed."""
        if role in self.allowed:
            return None
        return FORBIDDEN if role == STUDENT else FORBIDDEN_ROLE

    def __str__(self) -> str:
        return f"{self.method} {self.path}"


def _row(method: str, path: str, needs: str, **params: str) -> Endpoint:
    return Endpoint(method, path, needs, tuple(params.items()))


ENDPOINTS: Final[tuple[Endpoint, ...]] = (
    # Home & numbers [All staff]
    _row("GET", "/admin/home", "view_dashboard"),
    _row("GET", "/admin/analytics", "view_dashboard"),
    # Today & bookings
    _row("GET", "/admin/bookings/today", "view_bookings"),
    _row("GET", "/admin/bookings/roster", "view_bookings"),
    _row("POST", "/admin/bookings/{id}/override", "manage_bookings", id=_UUID),
    _row("POST", "/admin/bookings/manual", "manage_bookings"),
    # ID checks [All staff]
    _row("GET", "/admin/users", "review_ids"),
    _row("GET", "/admin/users/{id}", "review_ids", id=_UUID),
    _row("POST", "/admin/users/bulk-approve", "review_ids"),
    _row("PATCH", "/admin/users/{id}/status", "review_ids", id=_UUID),
    _row("PATCH", "/admin/users/{id}/verification", "review_ids", id=_UUID),
    _row("GET", "/admin/users/{id}/id-card/{side}", "review_ids", id=_UUID, side="front"),
    _row("DELETE", "/admin/users/{id}/id-card", "delete_id_photos", id=_UUID),
    # Block courts [All staff]
    _row("GET", "/admin/blocks", "block_courts"),
    _row("POST", "/admin/blocks/preview", "block_courts"),
    _row("POST", "/admin/blocks", "block_courts"),
    _row("PATCH", "/admin/blocks/{id}", "block_courts", id=_UUID),
    _row("DELETE", "/admin/blocks/{id}", "block_courts", id=_UUID),
    # Booking rules, the rules & regulations and Sports & courts [SA]
    _row("GET", "/admin/settings", "manage_setup"),
    _row("PATCH", "/admin/settings", "manage_setup"),
    _row("GET", "/admin/terms", "manage_setup"),
    _row("POST", "/admin/terms", "manage_setup"),
    # The privacy notice editor (21 Dec 2026): Super admins only, like the rules. GET /privacy
    # itself is public and not in this table.
    _row("GET", "/admin/privacy", "manage_setup"),
    _row("POST", "/admin/privacy", "manage_setup"),
    # Sports & courts [SA]: add a sport with its courts, set the number of courts, close or reopen
    _row("GET", "/admin/sports", "manage_setup"),
    _row("POST", "/admin/sports", "manage_setup"),
    _row("PATCH", "/admin/sports/{id}", "manage_setup", id="1"),
    # Staff & roles [All staff]: an Admin may only add, change or remove Admins (the staff scope,
    # tests/integration/test_admin_staff_scope.py), which needs a real target, not this table.
    _row("GET", "/admin/staff", "manage_staff"),
    _row("POST", "/admin/staff", "manage_staff"),
    _row("PATCH", "/admin/staff/{id}", "manage_staff", id=_UUID),
    _row("DELETE", "/admin/staff/{id}", "manage_staff", id=_UUID),
    # History & activity log
    _row("GET", "/admin/bookings/history", "view_history"),
    _row("GET", "/admin/audit-logs", "view_audit_log"),
    # Email problems (#81): reads like the Activity log, the retry like the setup pages.
    _row("GET", "/admin/email-outbox/summary", "view_audit_log"),
    _row("GET", "/admin/email-outbox", "view_audit_log"),
    _row("POST", "/admin/email-outbox/{id}/retry", "manage_setup", id=_UUID),
    # Students only: staff never upload ID cards.
    _row("POST", "/me/onboarding", STUDENTS_ONLY),
    # Everyone who plays: staff book courts for themselves too (ADR-017, 19 Dec 2026).
    _row("POST", "/bookings", PLAYERS),
    _row("POST", "/bookings/{id}/cancel", PLAYERS, id=_UUID),
    # The rules gate: accept the current terms (#150, R6), before photos or before booking.
    _row("POST", "/me/terms", PLAYERS),
)

ENDPOINT_KEYS: Final = frozenset(endpoint.key for endpoint in ENDPOINTS)

# Routes under /api/v1/admin that the matrix cannot call over HTTP: websocket routes and mounts
# whose routes cannot be listed, as "* <full path>". Each needs a reason here and its own access
# test. None exist; an unlisted one fails test_every_admin_route_is_in_the_table.
NON_HTTP_ADMIN_ROUTES: Final[frozenset[str]] = frozenset()
