"""Agreeing to the privacy notice again whenever it changes, without a database (22 Dec 2026).

Product owner, 22 Dec 2026 (amends ADR-019, which said "nobody re-accepts"): every time a Super
admin publishes a new privacy notice, or new terms, the student agrees again before they send ID
photos or book. The privacy acceptance is stored like the terms one (``users.privacy_accepted_at``
+ ``users.privacy_version``, migration 0028) and is recorded by the same ``POST /me/terms`` step,
so ``agreement_due`` is "the terms are due, or the privacy notice the student agreed to is not the
current one".
"""

from datetime import date, datetime, timedelta
from typing import Any

import pytest
from pydantic import ValidationError

from app.core.time import now_utc
from app.models import User
from app.models.enums import Role, VerificationStatus
from app.schemas.privacy import BUILT_IN_PRIVACY_VERSION
from app.schemas.terms import AcceptTermsRequest
from app.services.terms import (
    TERMS_VERSION,
    agreement_due,
    privacy_current,
    terms_accepted_for_approval,
)

S = VerificationStatus
TODAY = date(2026, 12, 22)
PRIVACY = "2026-12-22"
OLD_PRIVACY = "2026-12-21"


def _user(**fields: Any) -> User:
    accepted = now_utc() - timedelta(minutes=5)
    values: dict[str, Any] = {
        "role": Role.STUDENT,
        "verification_status": S.APPROVED,
        "verified_until": TODAY + timedelta(days=100),
        "approved_at": accepted - timedelta(days=1),
        "terms_accepted_at": accepted,
        "terms_version": TERMS_VERSION,
        "privacy_accepted_at": accepted,
        "privacy_version": PRIVACY,
        "id_card_front_path": "ab/" + "a" * 32 + ".webp",
        "id_card_back_path": "cd/" + "b" * 32 + ".webp",
        "id_card_uploaded_at": accepted - timedelta(days=2),
        "id_card_consent_at": accepted - timedelta(days=2),
        "email": "s@ahduni.edu.in",
    }
    values.update(fields)
    return User(**values)


# --- privacy_current ------------------------------------------------------------------------


def test_privacy_is_current_only_for_the_exact_current_version() -> None:
    assert privacy_current(_user(), PRIVACY)
    assert not privacy_current(_user(), OLD_PRIVACY)
    assert not privacy_current(_user(privacy_version=OLD_PRIVACY), PRIVACY)


def test_an_account_that_never_agreed_to_the_privacy_notice_is_not_current() -> None:
    """Everyone from before migration 0028 has NULLs: they agree once at their next visit."""
    user = _user(privacy_accepted_at=None, privacy_version=None)

    assert not privacy_current(user, PRIVACY)
    assert not privacy_current(user, BUILT_IN_PRIVACY_VERSION)


def test_a_version_without_a_time_does_not_count() -> None:
    """Only a row with both columns is an agreement (the database checks it too)."""
    assert not privacy_current(_user(privacy_accepted_at=None), PRIVACY)


def test_case_and_spaces_matter_in_a_version() -> None:
    assert not privacy_current(_user(), PRIVACY.upper() + " ")
    assert not privacy_current(_user(privacy_version="Built-in"), BUILT_IN_PRIVACY_VERSION)


# --- agreement_due --------------------------------------------------------------------------


def test_nothing_is_due_when_both_are_current() -> None:
    assert not agreement_due(_user(), TERMS_VERSION, PRIVACY, TODAY)


@pytest.mark.parametrize(
    "fields",
    [
        {},  # approved
        {"verification_status": S.PENDING, "verified_until": None, "approved_at": None},
        {"verification_status": S.APPROVED, "verified_until": TODAY - timedelta(days=1)},
        {"verification_status": S.REVOKED, "verified_until": None},
    ],
    ids=["approved", "pending", "expired", "revoked"],
)
def test_a_new_privacy_notice_is_due_whatever_the_status(fields: dict[str, Any]) -> None:
    user = _user(privacy_version=OLD_PRIVACY, **fields)

    assert agreement_due(user, TERMS_VERSION, PRIVACY, TODAY)


def test_new_terms_are_still_due_when_the_privacy_notice_is_current() -> None:
    user = _user(terms_version="2026-12-19")

    assert agreement_due(user, TERMS_VERSION, PRIVACY, TODAY)


def test_both_changed_is_due() -> None:
    user = _user(terms_version="2026-12-19", privacy_version=OLD_PRIVACY)

    assert agreement_due(user, TERMS_VERSION, PRIVACY, TODAY)


def test_a_new_student_owes_both() -> None:
    user = _user(
        verification_status=S.PENDING,
        verified_until=None,
        approved_at=None,
        terms_accepted_at=None,
        terms_version=None,
        privacy_accepted_at=None,
        privacy_version=None,
        id_card_front_path=None,
        id_card_back_path=None,
        id_card_uploaded_at=None,
        id_card_consent_at=None,
    )

    assert agreement_due(user, TERMS_VERSION, PRIVACY, TODAY)


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
def test_staff_who_book_owe_a_new_privacy_notice_too(role: Role) -> None:
    staff = _user(role=role, verified_until=None, privacy_version=OLD_PRIVACY)

    assert agreement_due(staff, TERMS_VERSION, PRIVACY, TODAY)
    assert not agreement_due(_user(role=role, verified_until=None), TERMS_VERSION, PRIVACY, TODAY)


def test_the_built_in_notice_is_a_version_like_any_other() -> None:
    """Before the first publication the current version is ``built-in``; agreeing to it counts
    until a Super admin publishes, then it no longer does."""
    user = _user(privacy_version=BUILT_IN_PRIVACY_VERSION)

    assert not agreement_due(user, TERMS_VERSION, BUILT_IN_PRIVACY_VERSION, TODAY)
    assert agreement_due(user, TERMS_VERSION, PRIVACY, TODAY)


def test_a_privacy_acceptance_older_than_a_rejection_still_makes_the_terms_due() -> None:
    """The every-upload rule of the terms is unchanged: a current privacy version does not clear
    it."""
    rejected = datetime.fromisoformat("2026-12-21T10:00:00+05:30")
    user = _user(
        verification_status=S.REVOKED,
        verified_until=None,
        rejected_at=rejected,
        terms_accepted_at=rejected - timedelta(hours=1),
        privacy_accepted_at=rejected + timedelta(hours=1),
    )

    assert agreement_due(user, TERMS_VERSION, PRIVACY, TODAY)


def test_the_desk_never_waits_for_a_new_privacy_notice() -> None:
    """Open item 23 (19 Dec 2026) extends to the privacy notice: approval and renewal at the desk
    need any agreement on file, never the current version of either text."""
    assert terms_accepted_for_approval(_user(privacy_version=None, privacy_accepted_at=None))
    assert terms_accepted_for_approval(_user(privacy_version=OLD_PRIVACY))


# --- POST /me/terms body ---------------------------------------------------------------------


def _body(**fields: Any) -> dict[str, Any]:
    return {"terms_accepted": True, "terms_version": TERMS_VERSION, "privacy_version": PRIVACY} | (
        fields
    )


def test_the_body_carries_the_privacy_version_the_student_was_shown() -> None:
    body = AcceptTermsRequest.model_validate(_body())

    assert body.privacy_version == PRIVACY
    assert body.terms_version == TERMS_VERSION


def test_the_privacy_version_is_required() -> None:
    body = _body()
    del body["privacy_version"]

    with pytest.raises(ValidationError):
        AcceptTermsRequest.model_validate(body)


@pytest.mark.parametrize(
    "value",
    ["", "x" * 21, None, 20261222, 2026.12, True, ["2026-12-22"], {"v": "2026-12-22"}],
    ids=["empty", "too-long", "null", "int", "float", "bool", "list", "object"],
)
def test_a_privacy_version_that_is_not_a_short_string_is_refused(value: object) -> None:
    with pytest.raises(ValidationError):
        AcceptTermsRequest.model_validate(_body(privacy_version=value))


def test_the_longest_privacy_version_fits_the_column() -> None:
    assert AcceptTermsRequest.model_validate(_body(privacy_version="x" * 20)).privacy_version


def test_unknown_fields_are_still_refused() -> None:
    with pytest.raises(ValidationError):
        AcceptTermsRequest.model_validate(_body(privacy_accepted=True))
