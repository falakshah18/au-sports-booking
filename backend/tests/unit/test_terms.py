"""The versioned terms of use and when a student must accept them, without a database (#150).

Decision G27 (13 Dec 2026): a short versioned terms page with its own checkbox, separate from the
photo-storage consent, stored as ``users.terms_accepted_at`` + ``users.terms_version`` and accepted
again at each renewal. R3 (14 Dec 2026, built later): the rules will come from what Super admins
publish; a student who already accepted the current version is not asked again until a renewal or
a new version.
"""

import re
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from app.models import User
from app.models.enums import Role, VerificationStatus
from app.services import terms
from app.services.terms import (
    TERMS_VERSION,
    current_terms,
    terms_acceptance_due,
    terms_current,
)

S = VerificationStatus
TODAY = date(2026, 12, 14)
APPROVED_AT = datetime.fromisoformat("2026-06-10T10:00:00+05:30")
BEFORE = APPROVED_AT - timedelta(days=2)
AFTER = APPROVED_AT + timedelta(days=200)
ALUMNI_RULE = (
    "Alumni, past students and past faculty are not allowed to play; outside members and family "
    "are not allowed to play."
)


def _student(**fields: Any) -> User:
    values: dict[str, Any] = {
        "role": Role.STUDENT,
        "verification_status": S.PENDING,
        "verified_until": None,
        "approved_at": None,
        "terms_accepted_at": BEFORE,
        "terms_version": TERMS_VERSION,
    }
    values.update(fields)
    return User(**values)


def test_the_current_terms_have_a_version_that_fits_the_column_and_plain_rules() -> None:
    current = current_terms()

    assert current.version == TERMS_VERSION
    assert 0 < len(current.version) <= terms.TERMS_VERSION_MAX_LENGTH == 20
    assert current.version.isascii()
    assert len(current.rules) >= 3
    for rule in current.rules:
        assert rule == rule.strip()
        assert rule
        assert "<" not in rule
        assert ">" not in rule


def test_the_terms_say_who_may_not_play_word_for_word() -> None:
    """R3: the rules include the alumni and outsiders sentence exactly as decided."""
    assert ALUMNI_RULE in current_terms().rules


def test_the_eligibility_rule_is_the_one_locked_rule() -> None:
    """Decided 16 Dec 2026 (#89): Super admins can't remove or edit it; publishing keeps it."""
    assert terms.ELIGIBILITY_RULE == ALUMNI_RULE
    assert terms.LOCKED_RULES == (ALUMNI_RULE,)


def test_the_terms_are_separate_from_the_photo_consent() -> None:
    """G27: the consent sentence (#103, word for word on the photos step) is not in the terms."""
    joined = " ".join(current_terms().rules)
    assert "keep these photos" not in joined


@pytest.mark.parametrize(
    ("fields", "due"),
    [
        # Never accepted, or an older version: always asked.
        pytest.param({"terms_accepted_at": None, "terms_version": None}, True, id="never"),
        pytest.param({"terms_version": "2026-01-01"}, True, id="old-version"),
        # First registration rejected and sent again: accepted this version already, not asked.
        pytest.param({"verification_status": S.PENDING}, False, id="pending-first"),
        pytest.param({"verification_status": S.REVOKED}, False, id="rejected-first"),
        # A renewal always asks again (G27, #150), even when the version did not change.
        pytest.param(
            {
                "verification_status": S.EXPIRED,
                "approved_at": APPROVED_AT,
                "verified_until": date(2026, 12, 10),
            },
            True,
            id="expired",
        ),
        # Stored APPROVED but past verified_until: effectively EXPIRED, so a renewal.
        pytest.param(
            {
                "verification_status": S.APPROVED,
                "approved_at": APPROVED_AT,
                "verified_until": date(2026, 12, 13),
            },
            True,
            id="lapsed-approval",
        ),
        # A renewal that was sent (accepted after the last approval), then rejected: not again.
        pytest.param(
            {
                "verification_status": S.REVOKED,
                "approved_at": APPROVED_AT,
                "terms_accepted_at": AFTER,
            },
            False,
            id="rejected-renewal",
        ),
        pytest.param(
            {
                "verification_status": S.PENDING,
                "approved_at": APPROVED_AT,
                "terms_accepted_at": AFTER,
            },
            False,
            id="pending-renewal",
        ),
        # Access stopped after an approval: the acceptance was used by that approval.
        pytest.param(
            {"verification_status": S.REVOKED, "approved_at": APPROVED_AT},
            True,
            id="stopped-after-approval",
        ),
        # Photos deleted after an approval (back to PENDING): a new approval period, asked again.
        pytest.param(
            {"verification_status": S.PENDING, "approved_at": APPROVED_AT},
            True,
            id="pending-after-approval",
        ),
        # Approved and in date: only a new version asks (R3); the current one is not asked again.
        pytest.param(
            {
                "verification_status": S.APPROVED,
                "approved_at": APPROVED_AT,
                "verified_until": date(2027, 6, 10),
            },
            False,
            id="approved",
        ),
        pytest.param(
            {
                "verification_status": S.APPROVED,
                "approved_at": APPROVED_AT,
                "verified_until": date(2027, 6, 10),
                "terms_version": "2026-01-01",
            },
            True,
            id="approved-old-version",
        ),
    ],
)
def test_when_a_student_must_accept_the_terms(fields: dict[str, Any], due: bool) -> None:
    assert terms_acceptance_due(_student(**fields), TERMS_VERSION, TODAY) is due


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.RECEPTION_ADMIN, Role.VIEW_ONLY])
def test_staff_never_accept_the_terms(role: Role) -> None:
    staff = User(
        role=role,
        verification_status=S.APPROVED,
        verified_until=None,
        terms_accepted_at=None,
        terms_version=None,
    )
    assert terms_acceptance_due(staff, TERMS_VERSION, TODAY) is False


def test_a_version_change_asks_everyone_again() -> None:
    """R3: when the rules change (a new version), an earlier acceptance stops counting."""
    student = _student(verification_status=S.PENDING)
    assert terms_acceptance_due(student, TERMS_VERSION, TODAY) is False
    assert terms_acceptance_due(student, "2027-01-01", TODAY) is True


def test_approval_needs_an_acceptance_of_the_current_version() -> None:
    never = _student(terms_accepted_at=None, terms_version=None)
    old = _student(terms_version="1999-01-01")
    current = _student()

    assert not terms_current(never, TERMS_VERSION)
    assert not terms_current(old, TERMS_VERSION)
    assert terms_current(current, TERMS_VERSION)
    assert not terms_current(current, "2027-01-01")


MOCK_TERMS_FILE = Path(__file__).resolve().parents[3] / "frontend" / "src" / "mocks" / "terms.ts"
# One string literal per line, single- or double-quoted (prettier picks the quote).
_TS_STRING = re.compile(r"""^\s*(?:version:\s*)?(?P<q>['"])(?P<text>.*)(?P=q),?$""")


def test_the_frontend_mock_serves_the_same_terms() -> None:
    """The MSW mock copies the version and rules: it must not drift from the API."""
    literals = []
    for line in MOCK_TERMS_FILE.read_text(encoding="utf-8").splitlines():
        match = _TS_STRING.match(line)
        if match:
            literals.append(match["text"])
    current = current_terms()

    assert literals == [current.version, *current.rules]
