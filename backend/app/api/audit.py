"""Audit metadata for admin routes, and the check that none ships without it (#32).

Every ``POST``, ``PUT``, ``PATCH`` and ``DELETE`` route under ``/api/v1/admin`` declares the
audit actions it writes with ``openapi_extra=audit_actions(AuditAction.X, ...)``::

    @router.post("/users/{user_id}/approve", openapi_extra=audit_actions(AuditAction.ID_APPROVED))

``operations_missing_audit_actions()`` reads the app's OpenAPI document and lists the operations
that do not; a test fails if it is not empty. Routes hidden from the schema
(``include_in_schema=False``) are not seen, so admin mutations must stay in the schema.
"""

from collections.abc import Mapping

from app.models.enums import AuditAction

AUDIT_ACTIONS_KEY = "x-audit-actions"
ADMIN_PATH_PREFIX = "/api/v1/admin"
MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def audit_actions(first: AuditAction, *more: AuditAction) -> dict[str, object]:
    """Return the ``openapi_extra`` value declaring the audit actions a route writes."""
    return {AUDIT_ACTIONS_KEY: [action.value for action in (first, *more)]}


def _is_admin_path(path: str) -> bool:
    return path == ADMIN_PATH_PREFIX or path.startswith(ADMIN_PATH_PREFIX + "/")


def _has_valid_actions(operation: object) -> bool:
    if not isinstance(operation, Mapping):
        return False
    declared = operation.get(AUDIT_ACTIONS_KEY)
    known = {action.value for action in AuditAction}
    return (
        isinstance(declared, list)
        and len(declared) > 0
        and all(isinstance(item, str) and item in known for item in declared)
    )


def operations_missing_audit_actions(openapi: Mapping[str, object]) -> list[str]:
    """Return ``"METHOD /path"`` for each admin mutation without a valid action list.

    ``openapi`` is ``app.openapi()``.
    """
    paths = openapi.get("paths")
    if not isinstance(paths, Mapping):
        return []
    missing: list[str] = []
    for path, item in paths.items():
        if not isinstance(path, str) or not _is_admin_path(path) or not isinstance(item, Mapping):
            continue
        for method, operation in item.items():
            if str(method).upper() in MUTATING_METHODS and not _has_valid_actions(operation):
                missing.append(f"{str(method).upper()} {path}")
    return sorted(missing)
