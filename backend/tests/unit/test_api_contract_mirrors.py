"""The API contract's mirrors agree with the running app (no database needed).

Three drifts this catches, all found by hand in the 18 Dec 2026 audit:

* ``docs/03-architecture/api-design.md`` lists exactly the routes the app serves (a route added,
  renamed or removed without the doc fails here);
* every JSON example in api-design.md validates against its Pydantic response model;
* the frontend's ``endpoints.ts`` has one documented function per route and no function for a
  route that no longer exists (bulk reject, programmes, venues...), and the role-matrix table
  (``tests/authz/role_matrix.py``) names the permission each route really requires, so
  "Admin cannot publish rules, cannot touch Sports & courts" is pinned both ways.
"""

import json
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Any, Final

import pytest
from fastapi import FastAPI
from fastapi.routing import iter_route_contexts
from pydantic import BaseModel

from app.auth.permissions import RoleDependency, required_permissions
from app.core.config import AppConfig
from app.main import create_app
from app.schemas.admin_users import BulkApproveResult
from app.schemas.audit_logs import AuditLogItem
from app.schemas.booking import SlotOut
from app.schemas.booking_override import BookingOverrideResult
from app.schemas.me import MeResponse
from app.schemas.roster import RosterSlot
from app.schemas.staff_home import StaffHomeOut
from app.schemas.today_board import TodayBoard
from tests.authz.role_matrix import ENDPOINTS, PLAYERS, STUDENTS_ONLY, route_key

REPO_ROOT: Final = Path(__file__).resolve().parents[3]
API_DESIGN: Final = REPO_ROOT / "docs" / "03-architecture" / "api-design.md"
ENDPOINTS_TS: Final = REPO_ROOT / "frontend" / "src" / "lib" / "api" / "endpoints.ts"
MOCK_HANDLERS: Final = REPO_ROOT / "frontend" / "src" / "mocks" / "handlers"
API_PREFIX: Final = "/api/v1"
UUID_PLACEHOLDER: Final = "00000000-0000-4000-8000-000000000001"

# Documented on purpose but not served: probes hidden from the OpenAPI schema, and the routes the
# 14 Dec 2026 decisions removed (the doc says so; they answer 404).
DOC_ONLY: Final = frozenset(
    {
        ("GET", "/health"),
        ("GET", "/health/live"),
        # Cloud Scheduler's wake-up (ADR-016): mounted only with the TICK_* settings, so the
        # default app does not serve it; never called by the SPA.
        ("POST", "/internal/tick"),
        # Invite friends link previews (ADR-018): outside /api/v1 and hidden from the schema;
        # link crawlers fetch them, the SPA never calls them.
        ("GET", "/invite"),
        ("GET", "/invite/card.jpg"),
        ("GET", "/programs"),
        ("POST", "/admin/venues"),
        ("PATCH", "/admin/venues/{}"),
    }
)
# Served but not a documented endpoint of the product (the browsable docs).
SERVED_ONLY: Final = frozenset({("GET", "/docs"), ("GET", "/openapi.json")})

# Served but not mocked: the liveness probe (container healthcheck only) and the desk booking,
# which no SPA page calls yet (`createManualBooking` in endpoints.ts has no caller).
NOT_MOCKED: Final = frozenset({("GET", "/health/live"), ("POST", "/admin/bookings/manual")})

_ROUTE: Final = re.compile(r"`(GET|POST|PATCH|PUT|DELETE) (/[A-Za-z0-9_/{}.\-]*)")
_BRACES: Final = re.compile(r"\{[^}]*\}")


@pytest.fixture(scope="module")
def app() -> FastAPI:
    from tests.conftest import make_test_config

    return create_app(make_test_config())


def _norm(path: str) -> str:
    return _BRACES.sub("{}", path.removeprefix(API_PREFIX))


def _served(app: FastAPI) -> set[tuple[str, str]]:
    """(method, path) of every route in the OpenAPI schema (health probes are hidden from it)."""
    paths: dict[str, dict[str, Any]] = app.openapi()["paths"]
    return {(method.upper(), _norm(path)) for path, methods in paths.items() for method in methods}


def _documented() -> set[tuple[str, str]]:
    """Routes named in the first 160 characters of each bullet of api-design.md."""
    found: set[tuple[str, str]] = set()
    for line in API_DESIGN.read_text(encoding="utf-8").splitlines():
        if not line.startswith("- "):
            continue
        for method, path in _ROUTE.findall(line[:160]):
            found.add((method, _norm(path)))
    return found


def test_api_design_lists_exactly_the_served_routes(app: FastAPI) -> None:
    served = _served(app)
    documented = _documented()
    assert served - documented == set(), "served but not in api-design.md"
    assert documented - served - DOC_ONLY == set(), "in api-design.md but not served"
    assert DOC_ONLY & served == set(), "DOC_ONLY lists a route the app now serves"


def test_the_decided_routes_are_served_and_the_withdrawn_one_is_not(app: FastAPI) -> None:
    served = _served(app)
    assert {
        ("GET", "/admin/sports"),
        ("POST", "/admin/sports"),
        ("PATCH", "/admin/sports/{}"),
        ("POST", "/me/terms"),
        ("GET", "/admin/terms"),
        ("POST", "/admin/terms"),
        ("GET", "/privacy"),
        ("GET", "/admin/privacy"),
        ("POST", "/admin/privacy"),
        ("POST", "/admin/users/bulk-approve"),
    } <= served
    assert ("POST", "/admin/users/bulk-reject") not in served
    assert not any("venues" in path or "programs" in path for _, path in served)


# --- JSON examples ------------------------------------------------------------------------------

_EXAMPLE_MODELS: Final[dict[frozenset[str], type[BaseModel]]] = {
    frozenset(SlotOut.model_fields): SlotOut,
    frozenset(StaffHomeOut.model_fields): StaffHomeOut,
    frozenset(TodayBoard.model_fields): TodayBoard,
    frozenset(RosterSlot.model_fields): RosterSlot,
    frozenset(BookingOverrideResult.model_fields): BookingOverrideResult,
    frozenset(BulkApproveResult.model_fields): BulkApproveResult,
    frozenset(AuditLogItem.model_fields): AuditLogItem,
    frozenset(MeResponse.model_fields): MeResponse,
}
# Examples that cannot be validated whole: `PATCH /admin/settings` shows `"...": "every GET field"`.
_SKIPPED_EXAMPLES: Final = (frozenset({"settings", "warnings"}),)


def _examples() -> Iterator[tuple[int, dict[str, Any]]]:
    text = API_DESIGN.read_text(encoding="utf-8")
    for index, block in enumerate(re.findall(r"```json\n(.*?)```", text, re.S)):
        data = json.loads(block.replace('"…"', f'"{UUID_PLACEHOLDER}"'))
        assert isinstance(data, dict), f"example {index} is not an object"
        yield index, data


def test_every_json_example_validates_against_its_response_model() -> None:
    seen = 0
    for index, example in _examples():
        keys = frozenset(example)
        if keys in _SKIPPED_EXAMPLES:
            continue
        model = _EXAMPLE_MODELS.get(keys)
        assert model is not None, (
            f"api-design.md JSON example {index} ({sorted(keys)[:4]}...) matches no response "
            "model: add it to _EXAMPLE_MODELS or fix the example"
        )
        model.model_validate(example)
        seen += 1
    assert seen >= 8, "the doc lost JSON examples; the check above would silently pass"


# --- Frontend endpoints and the role matrix -----------------------------------------------------


def test_frontend_endpoint_helpers_match_the_served_routes(app: FastAPI) -> None:
    probes = {("GET", "/health"), ("GET", "/health/live")}  # hidden from the OpenAPI schema
    served = (_served(app) - SERVED_ONLY) | probes
    in_ts: set[tuple[str, str]] = set()
    for line in ENDPOINTS_TS.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith(("/**", "*")):
            in_ts.update((method, _norm(path)) for method, path in _ROUTE.findall(stripped))
    assert in_ts - served == set(), "endpoints.ts documents a route the app does not serve"
    # The SPA has no helper for the liveness probe (it is for the container healthcheck).
    assert served - in_ts - {("GET", "/health/live")} == set(), "a route has no endpoints.ts helper"


def test_frontend_mock_handlers_answer_exactly_the_served_routes(app: FastAPI) -> None:
    """``frontend/src/mocks/handlers`` mocks every route the SPA calls and no removed one."""
    pattern = re.compile(r"http\.(get|post|patch|put|delete)\(\s*api\('(/[^']*)'\)")
    mocked: set[tuple[str, str]] = set()
    for path in sorted(MOCK_HANDLERS.glob("*.ts")):
        if ".test." in path.name:
            continue
        for method, route in pattern.findall(path.read_text(encoding="utf-8")):
            mocked.add((method.upper(), _norm(re.sub(r":(\w+)", "{}", route))))
    served = (_served(app) - SERVED_ONLY) | {("GET", "/health")}
    assert mocked - served == set(), "a mock handler answers a route the app does not serve"
    assert served - mocked - NOT_MOCKED == set(), "a served route has no mock handler"
    assert NOT_MOCKED & mocked == set(), "NOT_MOCKED lists a route that is mocked now"


def test_the_role_matrix_names_the_permission_each_route_requires(
    test_config: AppConfig,
) -> None:
    app = create_app(test_config)
    real: dict[tuple[str, str], tuple[set[str], bool]] = {}
    for context in iter_route_contexts(app.routes):
        dependant = getattr(context, "dependant", None)
        if context.path is None or dependant is None:
            continue

        def students_only(dep: Any) -> bool:
            return any(
                isinstance(child.call, RoleDependency) or students_only(child)
                for child in dep.dependencies
            )

        needs = {str(p) for p in required_permissions(dependant)}
        for method in context.methods or ():
            real[(method, route_key(context.path))] = (needs, students_only(dependant))
    for endpoint in ENDPOINTS:
        assert endpoint.key in real, f"{endpoint}: no such route"
        needs, student_only = real[endpoint.key]
        if endpoint.needs in (STUDENTS_ONLY, PLAYERS):
            # Role checks only, never a staff permission (players: ADR-017).
            assert student_only and not needs, f"{endpoint}: not a role-checked route"
        else:
            assert needs == {endpoint.needs}, f"{endpoint}: the route requires {sorted(needs)}"


def test_only_a_super_admin_reaches_booking_rules_rules_and_sports() -> None:
    """Decisions of 14 and 18 Dec 2026: everything else under /admin is for all staff."""
    super_admin_only = {
        str(endpoint)
        for endpoint in ENDPOINTS
        if endpoint.needs not in (STUDENTS_ONLY, PLAYERS)
        and endpoint.allowed == frozenset({"super_admin"})
    }
    assert super_admin_only == {
        "GET /admin/settings",
        "PATCH /admin/settings",
        "GET /admin/terms",
        "POST /admin/terms",
        "GET /admin/privacy",
        "POST /admin/privacy",
        "GET /admin/sports",
        "POST /admin/sports",
        "PATCH /admin/sports/{id}",
        "POST /admin/email-outbox/{id}/retry",
    }
