"""Email and audit enums equal #18; audit actions are checked against the frontend's own files.

The frontend comparison reads frontend/src/features/audit/auditCopy.ts and the MSW mocks at test
time (like the error-code test that parses error-handling.md), so a change on either side fails
here until the known-drift sets below are updated.
"""

import re
from pathlib import Path

from app.models.enums import AuditAction, AuditTarget, EmailStatus, EmailTemplate

# The only four emails (business-rules.md Rule 7).
EMAIL_TEMPLATES = {
    "VERIFICATION_APPROVED",
    "VERIFICATION_REVOKED",
    "VERIFICATION_EXPIRING",
    "BOOKING_CANCELLED_BY_ADMIN",
}
EMAIL_STATUSES = {"PENDING", "SENT", "FAILED"}
AUDIT_ACTIONS = {
    "ID_APPROVED",
    "ID_REJECTED",
    "ID_BULK_APPROVED",
    "VERIFICATION_UPDATED",
    "ACCESS_REVOKED",
    "ID_PHOTOS_DELETED",
    "TERMS_ACCEPTED",
    "BOOKING_NO_SHOW",
    "BOOKING_NO_SHOW_UNDONE",
    "BOOKING_CANCELLED_BY_STAFF",
    "BOOKING_MANUAL_CREATED",
    "BOOKING_STAFF_SELF_CREATED",
    "BOOKING_STAFF_SELF_CANCELLED",
    "BLOCK_CREATED",
    "BLOCK_UPDATED",
    "BLOCK_DELETED",
    "SETTINGS_UPDATED",
    "TERMS_PUBLISHED",
    # Privacy notice editing (21 Dec 2026): a Super admin published a new version.
    "PRIVACY_PUBLISHED",
    "SPORT_CREATED",
    "SPORT_UPDATED",
    "VENUE_CREATED",
    "VENUE_UPDATED",
    "PROGRAM_CREATED",
    "PROGRAM_UPDATED",
    "STAFF_ADDED",
    "STAFF_ROLE_CHANGED",
    "STAFF_REMOVED",
    "STAFF_BOOTSTRAPPED",
    "SUPER_ADMIN_GRANTED_CLI",
    "PERSONAL_DATA_DELETED",
    "EMAIL_RETRIED",
}
AUDIT_TARGETS = {
    "user",
    "booking",
    "admin_block",
    "block_series",
    "system_settings",
    "terms",
    # The privacy notice a Super admin publishes; target_id is the version (21 Dec 2026).
    "privacy_notice",
    "sport",
    "venue",
    "program",
    "daily_job",
    "email_outbox",
}

# types.ts types AuditEntry.action_type and target_type as plain strings (TODO(contract)), so the
# frontend's only list of actions is ACTION_LABELS in auditCopy.ts (unknown actions fall back to
# the code in words there). The tests below parse that file and the MSW mocks directly.
FRONTEND_SRC = Path(__file__).resolve().parents[3] / "frontend" / "src"
AUDIT_COPY = FRONTEND_SRC / "features" / "audit" / "auditCopy.ts"
STAFF_OPS_MOCKS = FRONTEND_SRC / "mocks" / "handlers" / "staffOps.ts"

# Known drift between AuditAction and the frontend. The backend keeps the names from #18; the
# frontend is aligned when the Activity log is wired to the API (#71 / M7). Update these sets
# whenever either side changes: the tests fail until they describe the drift exactly.
#
# ACTION_LABELS keys that are not AuditAction values: none now (EMAIL_RETRIED, BLOCK_DELETED).
LABEL_ONLY_ACTIONS: set[str] = set()
# AuditAction values with no ACTION_LABELS entry yet: none now (PERSONAL_DATA_DELETED, #151, too).
UNLABELLED_ACTIONS: set[str] = set()
# Written by the mocks but neither labelled nor an AuditAction: none now (ACCESS_REVOKED became an
# AuditAction in #32). The actions in mocks/handlers/staffAdmin.ts are all labelled.
MOCK_ONLY_ACTIONS: set[str] = set()
# Targets have no typed frontend list to parse, so they are only noted here: the mocks write
# `block`, `staff` and `settings` where AuditTarget has `admin_block` / `block_series`, `user` and
# `system_settings`.


def _action_label_keys() -> set[str]:
    """The keys of ``ACTION_LABELS`` in frontend/src/features/audit/auditCopy.ts."""
    content = AUDIT_COPY.read_text(encoding="utf-8")
    match = re.search(r"export const ACTION_LABELS\b[^{]*\{(?P<body>.*?)\n\};", content, re.S)
    assert match is not None, f"ACTION_LABELS not found in {AUDIT_COPY}"
    keys = set(re.findall(r"^\s*([A-Z][A-Z0-9_]*)\s*:", match["body"], re.M))
    assert keys, "no keys parsed from ACTION_LABELS"
    return keys


def _mock_action_types() -> set[str]:
    """Every ``action_type`` literal staffOps.ts writes, including both arms of a ternary."""
    content = STAFF_OPS_MOCKS.read_text(encoding="utf-8")
    actions = {
        action
        for assignment in re.findall(r"action_type:([^,\n]*)", content)
        for action in re.findall(r"'([A-Z][A-Z0-9_]*)'", assignment)
    }
    assert actions, "no action_type literals parsed from staffOps.ts"
    return actions


def test_email_template_values() -> None:
    assert {template.value for template in EmailTemplate} == EMAIL_TEMPLATES


def test_email_status_values() -> None:
    assert {status.value for status in EmailStatus} == EMAIL_STATUSES


def test_audit_action_values() -> None:
    assert {action.value for action in AuditAction} == AUDIT_ACTIONS


def test_audit_target_values() -> None:
    assert {target.value for target in AuditTarget} == AUDIT_TARGETS


def test_audit_actions_match_the_frontend_labels_apart_from_known_drift() -> None:
    backend = {action.value for action in AuditAction}
    labels = _action_label_keys()

    assert backend - UNLABELLED_ACTIONS == labels - LABEL_ONLY_ACTIONS
    # The drift sets must still be real drift, so fixing one side also fails until they're updated.
    assert UNLABELLED_ACTIONS.issubset(backend)
    assert UNLABELLED_ACTIONS.isdisjoint(labels)
    assert LABEL_ONLY_ACTIONS.issubset(labels)
    assert LABEL_ONLY_ACTIONS.isdisjoint(backend)


def test_actions_written_by_the_mocks_are_known_drift() -> None:
    backend = {action.value for action in AuditAction}
    written = _mock_action_types()

    assert written - backend == MOCK_ONLY_ACTIONS
    assert MOCK_ONLY_ACTIONS.isdisjoint(_action_label_keys())
