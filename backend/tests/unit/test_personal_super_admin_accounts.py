"""Which accounts may sign in, keep a session and book (``app.auth.accounts``, ADR-017).

Owner decision of 19 Dec 2026: everyone signs in with @ahduni.edu.in, except an address listed in
``SUPER_ADMIN_EMAILS``, which may be a personal Gmail account and is then only a Super admin.
Expected values are written by hand, never computed with the code under test.
"""

import pytest

from app.auth.accounts import (
    is_au_account,
    is_au_email,
    is_listed_personal_account,
    may_book_as_staff,
    session_account_allowed,
)
from app.models.enums import Role

LISTED = "owner.personal@gmail.com"
LIST = [LISTED, "boss@ahduni.edu.in"]


def test_a_listed_gmail_account_without_hd_is_accepted() -> None:
    assert is_listed_personal_account(LISTED, None, LIST)


def test_case_is_ignored_exactly_as_the_list_is_parsed() -> None:
    assert is_listed_personal_account("Owner.Personal@GMAIL.com", None, LIST)


@pytest.mark.parametrize(
    ("email", "hosted_domain"),
    [
        pytest.param("someone.else@gmail.com", None, id="not-listed"),
        pytest.param(LISTED, "gmail.com", id="hd-claim-present"),
        pytest.param(LISTED, "ahduni.edu.in", id="au-hd-on-a-gmail-address"),
        pytest.param(f" {LISTED}", None, id="leading-space"),
        pytest.param(f"{LISTED} ", None, id="trailing-space"),
        pytest.param(f"{LISTED}\x00", None, id="nul"),
        pytest.param("owner.personal\u200b@gmail.com", None, id="zero-width-space"),
        pytest.param("owner.personal@gmail.com\u202e", None, id="direction-override"),
        pytest.param("owner.personal\uff20gmail.com", None, id="fullwidth-at"),
        pytest.param("\u212aevin@gmail.com", None, id="kelvin-sign"),
        pytest.param("owner.personal@gmail.com@evil.example", None, id="two-ats"),
        pytest.param("owner.personal@gmail.com.evil.example", None, id="gmail-prefix-domain"),
        pytest.param("owner.personal@sub.gmail.com", None, id="subdomain"),
        pytest.param("boss@ahduni.edu.in", None, id="listed-au-address-without-hd"),
    ],
)
def test_lookalikes_are_not_a_listed_personal_account(
    email: str, hosted_domain: str | None
) -> None:
    lookalike_list = [*LIST, "kevin@gmail.com", "owner.personal@sub.gmail.com"]
    assert not is_listed_personal_account(email, hosted_domain, lookalike_list)


def test_a_personal_domain_other_than_gmail_is_never_accepted_even_if_listed() -> None:
    """Config refuses it at startup; the sign-in check refuses it on its own as well."""
    assert not is_listed_personal_account("owner@yahoo.com", None, ["owner@yahoo.com"])


def test_the_au_rule_is_unchanged() -> None:
    assert is_au_account("aarav.p@ahduni.edu.in", "ahduni.edu.in")
    assert not is_au_account("aarav.p@ahduni.edu.in", None)
    assert not is_au_account(LISTED, None)


@pytest.mark.parametrize(
    ("email", "role", "allowed"),
    [
        ("aarav.p@ahduni.edu.in", Role.STUDENT, True),
        ("ravi@ahduni.edu.in", Role.ADMIN, True),
        ("boss@ahduni.edu.in", Role.SUPER_ADMIN, True),
        (LISTED, Role.SUPER_ADMIN, True),
        # Removed on Staff & roles (a pending student row is kept), or made an Admin somehow.
        (LISTED, Role.STUDENT, False),
        (LISTED, Role.ADMIN, False),
        # Taken out of SUPER_ADMIN_EMAILS: its sessions end.
        ("former.personal@gmail.com", Role.SUPER_ADMIN, False),
        ("x@ahduni.edu.in.evil.example", Role.SUPER_ADMIN, False),
        ("x@sub.ahduni.edu.in", Role.STUDENT, False),
    ],
)
def test_who_may_keep_a_session(email: str, role: Role, allowed: bool) -> None:
    assert session_account_allowed(email, role, LIST) is allowed


@pytest.mark.parametrize(
    ("email", "expected"),
    [
        ("ravi@ahduni.edu.in", True),
        (LISTED, False),
        ("ravi@ahduni.edu.in.evil.example", False),
        ("@ahduni.edu.in", False),
        ("ravi@sub.ahduni.edu.in", False),
    ],
)
def test_only_au_accounts_book_as_staff(email: str, expected: bool) -> None:
    assert is_au_email(email) is expected
    assert may_book_as_staff(email) is expected
