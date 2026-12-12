"""Every mutating admin route declares the audit actions it writes (#32)."""

from fastapi import APIRouter, FastAPI

from app.api.audit import AUDIT_ACTIONS_KEY, audit_actions, operations_missing_audit_actions
from app.main import create_app
from app.models.enums import AuditAction
from tests.conftest import make_test_config


def _app_with(router: APIRouter) -> FastAPI:
    app = FastAPI()
    app.include_router(router, prefix="/api/v1")
    return app


def test_audit_actions_builds_openapi_extra() -> None:
    assert audit_actions(AuditAction.ID_APPROVED, AuditAction.ID_REJECTED) == {
        AUDIT_ACTIONS_KEY: ["ID_APPROVED", "ID_REJECTED"]
    }


def test_every_mutating_admin_route_declares_its_audit_actions() -> None:
    app = create_app(make_test_config())

    assert operations_missing_audit_actions(app.openapi()) == []


def test_a_dummy_admin_mutation_without_metadata_is_reported() -> None:
    router = APIRouter(prefix="/admin")

    @router.post("/dummy")
    async def dummy_post() -> None:
        return None

    @router.patch("/dummy/{item_id}")
    async def dummy_patch(item_id: int) -> None:
        return None

    @router.delete("/dummy/{item_id}")
    async def dummy_delete(item_id: int) -> None:
        return None

    app = _app_with(router)

    assert operations_missing_audit_actions(app.openapi()) == [
        "DELETE /api/v1/admin/dummy/{item_id}",
        "PATCH /api/v1/admin/dummy/{item_id}",
        "POST /api/v1/admin/dummy",
    ]


def test_an_admin_mutation_with_metadata_passes() -> None:
    router = APIRouter(prefix="/admin")

    @router.post("/sports", openapi_extra=audit_actions(AuditAction.SPORT_CREATED))
    async def create_sport() -> None:
        return None

    assert operations_missing_audit_actions(_app_with(router).openapi()) == []


def test_metadata_with_an_unknown_action_is_reported() -> None:
    router = APIRouter(prefix="/admin")

    @router.post("/sports", openapi_extra={AUDIT_ACTIONS_KEY: ["NOT_AN_ACTION"]})
    async def create_sport() -> None:
        return None

    missing = operations_missing_audit_actions(_app_with(router).openapi())

    assert missing == ["POST /api/v1/admin/sports"]


def test_admin_reads_and_non_admin_mutations_need_no_metadata() -> None:
    router = APIRouter()

    @router.get("/admin/audit-logs")
    async def list_logs() -> None:
        return None

    @router.post("/bookings")
    async def create_booking() -> None:
        return None

    assert operations_missing_audit_actions(_app_with(router).openapi()) == []
