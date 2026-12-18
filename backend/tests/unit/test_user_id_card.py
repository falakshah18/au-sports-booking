"""User ID card helpers without a database: has_id_card, onboarding_complete, CHECK (#19)."""

from typing import Any

import pytest
from alembic.script import ScriptDirectory
from sqlalchemy import CheckConstraint

from app.core.time import now_utc
from app.db.base import Base
from app.models import User
from app.models.enums import STAFF_ROLES, Role
from app.storage.id_cards import ID_CARD_PATH_PATTERN, new_relative_path
from tests.conftest import make_alembic_config

# Consent and both photos; programme and year are no longer asked for (migration 0025).
ONBOARDING_FIELDS = [
    "id_card_consent_at",
    "id_card_front_path",
    "id_card_back_path",
]


def _onboarded(**overrides: Any) -> dict[str, Any]:
    fields: dict[str, Any] = {
        "id_card_consent_at": now_utc(),
        "id_card_front_path": new_relative_path(),
        "id_card_back_path": new_relative_path(),
        "id_card_uploaded_at": now_utc(),
    }
    fields.update(overrides)
    return fields


def test_student_with_consent_and_both_photos_has_completed_onboarding() -> None:
    user = User(email="aarav@ahduni.edu.in", role=Role.STUDENT, **_onboarded())

    assert user.has_id_card is True
    assert user.onboarding_complete is True


def test_a_student_without_programme_or_year_has_completed_onboarding() -> None:
    user = User(
        email="aarav@ahduni.edu.in",
        role=Role.STUDENT,
        program_id=None,
        admission_year=None,
        **_onboarded(),
    )

    assert user.onboarding_complete is True


def test_student_without_the_upload_time_has_still_completed_onboarding() -> None:
    user = User(email="aarav@ahduni.edu.in", **_onboarded(id_card_uploaded_at=None))

    assert user.onboarding_complete is True


@pytest.mark.parametrize("missing", ONBOARDING_FIELDS)
def test_student_missing_one_field_has_not_completed_onboarding(missing: str) -> None:
    user = User(email="aarav@ahduni.edu.in", role=Role.STUDENT, **_onboarded(**{missing: None}))

    assert user.onboarding_complete is False


def test_new_student_has_not_completed_onboarding() -> None:
    user = User(email="aarav@ahduni.edu.in")

    assert user.has_id_card is False
    assert user.onboarding_complete is False


@pytest.mark.parametrize("role", sorted(STAFF_ROLES))
def test_staff_have_always_completed_onboarding(role: Role) -> None:
    user = User(email="sonia.mehta@ahduni.edu.in", role=role)

    assert user.has_id_card is False
    assert user.onboarding_complete is True


@pytest.mark.parametrize(
    ("front", "back", "expected"),
    [(True, True, True), (True, False, False), (False, True, False), (False, False, False)],
)
def test_has_id_card_needs_both_paths(front: bool, back: bool, expected: bool) -> None:
    user = User(
        email="aarav@ahduni.edu.in",
        id_card_front_path=new_relative_path() if front else None,
        id_card_back_path=new_relative_path() if back else None,
    )

    assert user.has_id_card is expected


def test_path_format_check_uses_the_storage_pattern() -> None:
    """The model CHECK and app.storage.id_cards validate paths with the same regex."""
    checks = {
        str(constraint.name): str(constraint.sqltext)
        for constraint in Base.metadata.tables["users"].constraints
        if isinstance(constraint, CheckConstraint)
    }

    sqltext = checks["ck_users_id_card_path_format"]
    assert sqltext.count(f"~ '{ID_CARD_PATH_PATTERN}'") == 2
    assert "id_card_front_path" in sqltext
    assert "id_card_back_path" in sqltext
    assert "ck_users_id_card_paths_together" in checks
    assert "ck_users_id_card_requires_consent" in checks


# --- Graduation year (13 Dec 2026 decision, migration 0014) ------------------------------------


@pytest.mark.parametrize("graduation_year", [None, 2028])
def test_graduation_year_is_not_part_of_onboarding_complete(graduation_year: int | None) -> None:
    """Students who onboarded before 0014 have no graduation year and must stay approvable."""
    user = User(email="a@ahduni.edu.in", graduation_year=graduation_year, **_onboarded())

    assert user.onboarding_complete is True


def test_graduation_check_matches_migration_0014() -> None:
    """Autogenerate (``alembic check``) never compares CHECK text, so pin the model's CHECK to the
    one migration 0014 creates."""
    (check,) = [
        c
        for c in Base.metadata.tables["users"].constraints
        if isinstance(c, CheckConstraint) and str(c.name).endswith("graduation_after_admission")
    ]
    script = ScriptDirectory.from_config(make_alembic_config("postgresql+asyncpg://unused/x_test"))
    revision = script.get_revision("0014")
    assert revision is not None
    assert str(check.sqltext) == revision.module.CHECK
    assert revision.module.CONSTRAINT == "ck_users_graduation_after_admission"


def test_terms_check_matches_migration_0017() -> None:
    """Pin the model's terms CHECK to the one migration 0017 creates."""
    (check,) = [
        c
        for c in Base.metadata.tables["users"].constraints
        if isinstance(c, CheckConstraint) and str(c.name).endswith("terms_accepted_together")
    ]
    script = ScriptDirectory.from_config(make_alembic_config("postgresql+asyncpg://unused/x_test"))
    revision = script.get_revision("0017")
    assert revision is not None
    assert str(check.sqltext) == revision.module.CHECK
    assert revision.module.CONSTRAINT == "ck_users_terms_accepted_together"
