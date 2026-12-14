"""Unit tests for the personal-data retention job (#151): tombstones, file deletion, labels."""

import uuid
from pathlib import Path

import pytest

from app.models import AuditLog
from app.models.enums import Role
from app.models.user import TOMBSTONE_DOMAIN, User, is_tombstone_email, tombstone_email
from app.repositories.audit_logs import AuditLogRow
from app.services import activity_log
from app.services.activity_log import DELETED_USER
from app.services.personal_data_retention import _delete_files
from app.storage.id_cards import new_relative_path, write_new_file

USER_ID = uuid.UUID("0123abcd-4567-89ef-0123-456789abcdef")


def test_the_tombstone_is_unique_lowercase_and_undeliverable() -> None:
    email = tombstone_email(USER_ID)

    assert email == "deleted-0123abcd456789ef0123456789abcdef@deleted.invalid"
    assert email == email.lower() and len(email) <= 320
    # RFC 2606 reserves .invalid: never deliverable, never an @ahduni.edu.in sign-in.
    assert email.endswith(f"@{TOMBSTONE_DOMAIN}") and TOMBSTONE_DOMAIN.endswith(".invalid")
    assert tombstone_email(uuid.uuid4()) != email


@pytest.mark.parametrize(
    ("email", "tombstone"),
    [
        (tombstone_email(USER_ID), True),
        ("deleted-x@deleted.invalid", True),
        ("student@ahduni.edu.in", False),
        ("deleted.invalid@ahduni.edu.in", False),
        ("x@notdeleted.invalid", False),
        ("", False),
        (None, False),
    ],
)
def test_is_tombstone_email(email: str | None, tombstone: bool) -> None:
    assert is_tombstone_email(email) is tombstone


def test_a_user_with_a_tombstone_is_anonymised() -> None:
    assert User(email=tombstone_email(USER_ID)).is_anonymised
    assert not User(email="riya@ahduni.edu.in").is_anonymised


def test_files_are_reported_per_path(tmp_path: Path) -> None:
    present, missing, stuck = new_relative_path(), new_relative_path(), new_relative_path()
    write_new_file(present, tmp_path, b"x")
    (tmp_path / stuck).mkdir(parents=True)  # unlink() fails on a directory

    done = _delete_files([present, missing, stuck, "../../etc/passwd"], tmp_path)

    # A missing file is as good as deleted; a bad or stuck path is not, and keeps its row.
    assert done == {
        present: "deleted",
        missing: "missing",
        stuck: "failed",
        "../../etc/passwd": "failed",
    }
    assert not (tmp_path / present).exists()
    assert (tmp_path / stuck).is_dir()


def _row(actor_name: str | None, actor_email: str | None) -> AuditLogRow:
    log = AuditLog(actor_id=uuid.uuid4(), action_type="X", target_type="user", target_id="1")
    return AuditLogRow(
        log=log, actor_name=actor_name, actor_email=actor_email, actor_role=Role.STUDENT
    )


def test_an_anonymised_actor_reads_as_deleted_user_never_the_tombstone() -> None:
    assert activity_log._actor_words(_row(None, tombstone_email(USER_ID))) == DELETED_USER
    assert activity_log._actor_words(_row("Sonia", "sonia@ahduni.edu.in")) == "Sonia"


def test_a_daily_job_target_reads_as_daily_job() -> None:
    info = activity_log._target_info(("daily_job", "purge_expired_personal_data"), {}, {})

    assert info.label == activity_log.DAILY_JOB_LABEL == "Daily job"
