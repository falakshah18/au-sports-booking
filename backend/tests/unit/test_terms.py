"""The versioned terms and when a student must accept them, without a database (#150).

Decision G27 (13 Dec 2026): a short versioned terms page with its own checkbox, separate from the
photo-storage consent, stored as ``users.terms_accepted_at`` + ``users.terms_version``. R3: the
rules come from what Super admins publish. ADR-014 as amended on 18 Dec 2026: a student accepts
BEFORE sending ID photos, every time (the first time, after a rejection, at a renewal); approval
does not clear the acceptance and does not ask again.
"""

import hashlib
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from app.core.time import now_utc
from app.models import User
from app.models.enums import Role, VerificationStatus
from app.schemas.terms import (
    TERMS_RULE_MAX_LENGTH,
    TERMS_RULES_MAX_COUNT,
    PublishTermsRequest,
    clean_rule,
)
from app.services import terms
from app.services.terms import (
    TERMS_VERSION,
    current_terms,
    terms_acceptance_due,
    terms_accepted_for_approval,
    terms_current,
)

S = VerificationStatus
TODAY = date(2026, 12, 14)
APPROVED_AT = datetime.fromisoformat("2026-06-10T10:00:00+05:30")
BEFORE = APPROVED_AT - timedelta(days=2)
AFTER = APPROVED_AT + timedelta(days=200)


def _student(**fields: Any) -> User:
    values: dict[str, Any] = {
        "role": Role.STUDENT,
        "verification_status": S.PENDING,
        "verified_until": None,
        "approved_at": None,
        "terms_accepted_at": None,
        "terms_version": None,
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


def test_the_default_terms_carry_the_sports_rules_and_no_alumni_sentence() -> None:
    """#291 (#86, #89): sports rules in; alumni sentence out. 21 Dec 2026: the rules follow the
    Sports Handbook 2026-27 (attire and shoes, food, intoxicants, conduct, equipment)."""
    rules = current_terms().rules
    assert len(rules) == 13
    joined = " ".join(rules)
    assert "Wear proper sports attire and suitable sports shoes." in joined
    assert "Use non-marking shoes on indoor courts" in joined
    assert "Food is not allowed on the courts and grounds" in joined
    assert "Liquor, cigarettes, drugs and other intoxicants are prohibited" in joined
    assert "Use facilities and equipment with care." in joined
    lowered = joined.lower()
    for word in ("alumni", "past students", "past faculty", "outside members", "family"):
        assert word not in lowered
    # The first rule still says who may book: current University people whose ID check is approved.
    assert rules[0].startswith(
        "Sports facilities are for current Ahmedabad University students and employees only."
    )
    assert "once your ID check is approved" in rules[0]
    assert len(set(rules)) == len(rules)


def test_the_default_terms_never_call_the_university_au() -> None:
    """Owner, 22 Dec 2026: it is always "Ahmedabad University" or "the University", never "AU"."""
    for rule in current_terms().rules:
        assert re.search(r"\bAU\b", rule) is None, rule


def test_the_terms_tell_students_that_booking_records_may_be_used_after_damage() -> None:
    """The privacy notice's "Booking records" section rests on this rule: students agree to it."""
    joined = " ".join(current_terms().rules)
    assert "The app records who booked each court and when" in joined
    assert "may use these records if damage or an incident is reported" in joined


def test_the_built_in_rules_pass_the_editor_rules_unchanged() -> None:
    """A Super admin opens the editor on the built-in text, changes one rule and publishes: the
    other twelve go through ``POST /admin/terms`` validation as they are, so each must already be
    clean, short enough, and the list within the count limit."""
    rules = list(current_terms().rules)

    assert PublishTermsRequest(rules=rules, based_on_version=TERMS_VERSION).rules == rules
    assert len(rules) <= TERMS_RULES_MAX_COUNT
    assert all(clean_rule(rule) == rule for rule in rules)
    assert max(len(rule) for rule in rules) <= TERMS_RULE_MAX_LENGTH


def test_no_rule_is_locked() -> None:
    """Super admins can edit every rule since #291; publishing prepends nothing."""
    assert terms.LOCKED_RULES == ()
    assert not hasattr(terms, "ELIGIBILITY_RULE")


# Every built-in text there has been, by version: SHA-256 of the rules joined with newlines. A
# changed built-in text needs a new TERMS_VERSION (so every student accepts it), never a reused one.
BUILT_IN_VERSIONS = {
    "2026-12-18": "eebcd411d2e0dee10d9502ba3960963ddb0d88bf2630fbaaa7db7b6df83d64b0",
    "2026-12-19": "bdbed4fb7d3a59c2f264f2075226a63f2677382e250489296a7e2c902390d0d7",
    # 21 Dec 2026: rewritten to follow the Sports Handbook 2026-27 (13 rules).
    "2026-12-21": "7a103abf9f6d58bdc169eb5fee07821da9be06bc37c5310c37483073bb94369c",
}


def test_a_changed_built_in_text_has_a_new_version() -> None:
    """Changing ``TERMS_RULES`` without a new ``TERMS_VERSION`` would count old acceptances for
    text the students never saw. Change both, then add the new pair to ``BUILT_IN_VERSIONS``."""
    current = current_terms()
    digest = hashlib.sha256("\n".join(current.rules).encode()).hexdigest()

    assert BUILT_IN_VERSIONS.get(current.version) == digest, (
        "TERMS_RULES changed: give it a new TERMS_VERSION (and the frontend mock) and record it"
    )
    assert current.version == max(BUILT_IN_VERSIONS)


def test_the_terms_are_separate_from_the_photo_consent() -> None:
    """G27: the consent sentence (#103, word for word on the photos step) is not in the terms."""
    joined = " ".join(current_terms().rules)
    assert "keep these photos" not in joined


UPLOADED_AT = APPROVED_AT - timedelta(days=1)
_APPROVED = {
    "verification_status": S.APPROVED,
    "approved_at": APPROVED_AT,
    "verified_until": date(2027, 6, 10),
    "id_card_uploaded_at": UPLOADED_AT,
}
# Accepted before the photos were sent (the normal order), and the current version.
_ACCEPTED_BEFORE_UPLOAD = {
    "terms_accepted_at": UPLOADED_AT - timedelta(minutes=2),
    "terms_version": TERMS_VERSION,
}
_WAITING = {
    "verification_status": S.PENDING,
    "id_card_uploaded_at": UPLOADED_AT,
    "id_card_front_path": "a.webp",
    "id_card_back_path": "b.webp",
    "id_card_consent_at": UPLOADED_AT,
}
_REJECTED = {
    **_WAITING,
    "verification_status": S.REVOKED,
    "rejected_at": UPLOADED_AT + timedelta(hours=3),
}
_EXPIRED = {
    **_APPROVED,
    "verification_status": S.EXPIRED,
    "verified_until": date(2026, 12, 10),
}


@pytest.mark.parametrize(
    ("fields", "due"),
    [
        # A new student has accepted nothing: the rules come first.
        pytest.param({}, True, id="new-student-never-accepted"),
        pytest.param(
            {"terms_accepted_at": BEFORE, "terms_version": TERMS_VERSION},
            False,
            id="new-student-just-accepted",
        ),
        pytest.param(
            {"terms_accepted_at": BEFORE, "terms_version": "2026-01-01"},
            True,
            id="new-student-old-version",
        ),
        # Approval does not ask again: they accepted before the photos.
        pytest.param({**_APPROVED, **_ACCEPTED_BEFORE_UPLOAD}, False, id="approved"),
        pytest.param({**_APPROVED}, True, id="approved-never-accepted"),
        # An acceptance at the very instant of the rejection counts as after it (a frozen clock
        # cannot tell them apart; the real clock never ties), one a moment earlier does not.
        pytest.param(
            {
                **_REJECTED,
                "terms_accepted_at": UPLOADED_AT + timedelta(hours=3),
                "terms_version": TERMS_VERSION,
            },
            False,
            id="rejected-accepted-at-the-same-instant",
        ),
        pytest.param(
            {
                **_REJECTED,
                "terms_accepted_at": UPLOADED_AT + timedelta(hours=3) - timedelta(microseconds=1),
                "terms_version": TERMS_VERSION,
            },
            True,
            id="rejected-accepted-a-microsecond-before",
        ),
        # A new version makes the earlier acceptance stale, whatever the status.
        pytest.param(
            {**_APPROVED, **_ACCEPTED_BEFORE_UPLOAD, "terms_version": "2026-01-01"},
            True,
            id="approved-old-version",
        ),
        pytest.param(
            {**_WAITING, **_ACCEPTED_BEFORE_UPLOAD, "terms_version": "2026-01-01"},
            True,
            id="waiting-old-version",
        ),
        # A student waiting for the check, who accepted the current version, is left in the queue.
        pytest.param({**_WAITING, **_ACCEPTED_BEFORE_UPLOAD}, False, id="waiting"),
        # Rejected: sending new photos is another upload, so the rules come first again.
        pytest.param({**_REJECTED, **_ACCEPTED_BEFORE_UPLOAD}, True, id="rejected"),
        pytest.param(
            {
                **_REJECTED,
                "terms_accepted_at": UPLOADED_AT + timedelta(hours=4),
                "terms_version": TERMS_VERSION,
            },
            False,
            id="rejected-accepted-again",
        ),
        pytest.param(
            {**_APPROVED, "verification_status": S.REVOKED, **_ACCEPTED_BEFORE_UPLOAD},
            True,
            id="stopped",
        ),
        # Renewal: an expired student accepts again, even for the same version.
        pytest.param({**_EXPIRED, **_ACCEPTED_BEFORE_UPLOAD}, True, id="expired"),
        pytest.param(
            {
                **_EXPIRED,
                "terms_accepted_at": datetime.fromisoformat("2026-12-14T08:00:00+05:30"),
                "terms_version": TERMS_VERSION,
            },
            False,
            id="expired-accepted-for-the-renewal",
        ),
        # A lapsed approval is effectively EXPIRED: the acceptance made during the old period
        # (even after the desk renewal that kept approved_at) does not count.
        pytest.param(
            {
                **_APPROVED,
                "verified_until": date(2026, 12, 13),
                "terms_accepted_at": datetime.fromisoformat("2026-12-01T08:00:00+05:30"),
                "terms_version": TERMS_VERSION,
            },
            True,
            id="lapsed-approval-accepted-last-period",
        ),
        pytest.param(
            {
                **_APPROVED,
                "verified_until": date(2026, 12, 13),
                "terms_accepted_at": datetime.fromisoformat("2026-12-14T08:00:00+05:30"),
                "terms_version": TERMS_VERSION,
            },
            False,
            id="lapsed-approval-accepted-for-the-renewal",
        ),
        # The last day they can book is still an approved day.
        pytest.param(
            {**_APPROVED, **_ACCEPTED_BEFORE_UPLOAD, "verified_until": TODAY}, False, id="last-day"
        ),
        # Photos deleted (#44): approved student reset to PENDING without photos: an upload again.
        pytest.param(
            {
                "verification_status": S.PENDING,
                "approved_at": APPROVED_AT,
                **_ACCEPTED_BEFORE_UPLOAD,
            },
            True,
            id="photos-deleted-after-approval",
        ),
    ],
)
def test_when_a_student_must_accept_the_terms(fields: dict[str, Any], due: bool) -> None:
    assert terms_acceptance_due(_student(**fields), TERMS_VERSION, TODAY) is due


@pytest.mark.parametrize("role", [Role.SUPER_ADMIN, Role.ADMIN])
def test_staff_owe_only_the_current_version_to_book(role: Role) -> None:
    """ADR-017: staff who book accept the current rules once per version; no photos involved."""
    staff = User(
        role=role,
        verification_status=S.APPROVED,
        verified_until=None,
        terms_accepted_at=None,
        terms_version=None,
    )
    assert terms_acceptance_due(staff, TERMS_VERSION, TODAY) is True
    staff.terms_accepted_at = now_utc()
    staff.terms_version = "2026-01-01"
    assert terms_acceptance_due(staff, TERMS_VERSION, TODAY) is True
    staff.terms_version = TERMS_VERSION
    assert terms_acceptance_due(staff, TERMS_VERSION, TODAY) is False


def test_a_version_change_asks_everyone_again() -> None:
    """R3: when the rules change (a new version), an earlier acceptance stops counting."""
    student = _student(**_APPROVED, **_ACCEPTED_BEFORE_UPLOAD)
    assert terms_acceptance_due(student, TERMS_VERSION, TODAY) is False
    assert terms_acceptance_due(student, "2027-01-01", TODAY) is True


def test_booking_needs_an_acceptance_of_the_current_version() -> None:
    never = _student()
    old = _student(terms_accepted_at=BEFORE, terms_version="1999-01-01")
    current = _student(terms_accepted_at=BEFORE, terms_version=TERMS_VERSION)

    assert not terms_current(never, TERMS_VERSION)
    assert not terms_current(old, TERMS_VERSION)
    assert terms_current(current, TERMS_VERSION)
    assert not terms_current(current, "2027-01-01")


_RENEWAL_ACCEPTANCE = datetime.fromisoformat("2026-12-14T08:00:00+05:30")
_OLDER_VERSION = "2026-01-01"


@pytest.mark.parametrize(
    ("fields", "ok"),
    [
        # Waiting: they accepted before sending (the upload is refused otherwise).
        pytest.param({**_WAITING, **_ACCEPTED_BEFORE_UPLOAD}, True, id="waiting"),
        pytest.param({**_WAITING}, False, id="waiting-never-accepted"),
        # Open item 23 (19 Dec 2026): rules published after they accepted never block reception.
        # The booking gate asks them for the new version instead.
        pytest.param(
            {**_WAITING, **_ACCEPTED_BEFORE_UPLOAD, "terms_version": _OLDER_VERSION},
            True,
            id="waiting-rules-changed-since",
        ),
        # A rejection reversed by mistake: no new acceptance is needed.
        pytest.param({**_REJECTED, **_ACCEPTED_BEFORE_UPLOAD}, True, id="re-approve-rejected"),
        pytest.param(
            {**_REJECTED, **_ACCEPTED_BEFORE_UPLOAD, "terms_version": _OLDER_VERSION},
            True,
            id="re-approve-rejected-rules-changed-since",
        ),
        pytest.param({**_REJECTED}, False, id="re-approve-never-accepted"),
        # A renewal at the desk ("Extend access", no new photos): any agreement on file is enough
        # (product owner, 19 Dec 2026), even one made before the access ended ...
        pytest.param({**_EXPIRED, **_ACCEPTED_BEFORE_UPLOAD}, True, id="renewal-earlier-agreement"),
        pytest.param(
            {**_EXPIRED, "terms_accepted_at": _RENEWAL_ACCEPTANCE, "terms_version": TERMS_VERSION},
            True,
            id="renewal-accepted",
        ),
        # ... in whatever version was current when they accepted it.
        pytest.param(
            {**_EXPIRED, "terms_accepted_at": _RENEWAL_ACCEPTANCE, "terms_version": _OLDER_VERSION},
            True,
            id="renewal-accepted-rules-changed-since",
        ),
        pytest.param(
            {**_EXPIRED, **_ACCEPTED_BEFORE_UPLOAD, "terms_version": _OLDER_VERSION},
            True,
            id="renewal-old-acceptance-of-an-older-version",
        ),
        # Everyone must have an agreement on file: a student who never agreed is still held.
        pytest.param({**_EXPIRED, "terms_accepted_at": None}, False, id="renewal-never-accepted"),
    ],
)
def test_what_an_approval_needs(fields: dict[str, Any], ok: bool) -> None:
    assert terms_accepted_for_approval(_student(**fields)) is ok


@pytest.mark.parametrize(
    "status", [VerificationStatus.PENDING, VerificationStatus.REVOKED, VerificationStatus.EXPIRED]
)
def test_an_approval_only_asks_whether_an_agreement_is_on_file(status: VerificationStatus) -> None:
    # Any agreement, of any version and from any time, lets the desk approve or renew; none at
    # all never does. Booking is the gate for the current version.
    student = _student(verification_status=status, terms_accepted_at=None, terms_version=None)
    assert not terms_accepted_for_approval(student)
    student.terms_accepted_at = datetime.fromisoformat("2026-01-02T09:00:00+05:30")
    student.terms_version = "2026-01-01"
    assert terms_accepted_for_approval(student)
    assert not terms_current(student, TERMS_VERSION)


@pytest.mark.parametrize("version", [TERMS_VERSION, _OLDER_VERSION, "9999-12-31"])
def test_no_rules_version_can_block_an_approval(version: str) -> None:
    # Whatever the current version is, an approval only looks at whether the student accepted
    # for this application: the version is not even an input any more.
    student = _student(**_WAITING, **_ACCEPTED_BEFORE_UPLOAD)
    student.terms_version = version
    assert terms_accepted_for_approval(student)
    # Booking still needs the current version (the gate that stays).
    assert terms_current(student, TERMS_VERSION) is (version == TERMS_VERSION)


def test_the_built_in_terms_have_no_no_show_rule_and_say_when_to_accept() -> None:
    joined = " ".join(current_terms().rules).lower()
    assert "no-show" not in joined and "no show" not in joined
    assert "accept these terms each time you send your id card photos" in joined
    assert "approved" not in joined.split("accept these terms")[-1]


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
