"""``SUPER_ADMIN_PERSONAL_DOMAINS``: personal domains a listed Super admin may use (open item 37).

Product owner, 19 Dec 2026: "Maybe later; we can add it on Firebase", i.e. another personal domain
is added in the deploy settings (deploy/gcp/production.env -> Cloud Run env), not in code. The
default stays ``gmail.com``. The setting is validated at startup (plain lowercase domains, no
``@``, no wildcard, never ``ahduni.edu.in``, the normal sign-in) and used everywhere ADR-017 used
to hard-code ``gmail.com``: the ``SUPER_ADMIN_EMAILS`` startup check, sign-in and the per-request
session check. Every attack is kept as a test; expected values are written by hand.
"""

import pytest
from pydantic import ValidationError

from app.auth.accounts import (
    DEFAULT_PERSONAL_DOMAINS,
    is_listed_personal_account,
    session_account_allowed,
)
from app.models.enums import Role
from tests.conftest import make_test_config

# --- The setting -------------------------------------------------------------------------------


def test_the_default_is_gmail_only() -> None:
    assert make_test_config().SUPER_ADMIN_PERSONAL_DOMAINS == ["gmail.com"]
    assert DEFAULT_PERSONAL_DOMAINS == ("gmail.com",)


def test_entries_are_trimmed_lowercased_and_deduplicated() -> None:
    cfg = make_test_config(SUPER_ADMIN_PERSONAL_DOMAINS="  Gmail.COM , outlook.com,gmail.com ,")
    assert cfg.SUPER_ADMIN_PERSONAL_DOMAINS == ["gmail.com", "outlook.com"]


def test_read_from_the_environment_as_a_comma_list(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPER_ADMIN_PERSONAL_DOMAINS", "gmail.com,outlook.com")
    cfg = make_test_config()
    assert cfg.SUPER_ADMIN_PERSONAL_DOMAINS == ["gmail.com", "outlook.com"]


def test_an_empty_value_allows_no_personal_domain() -> None:
    cfg = make_test_config(SUPER_ADMIN_PERSONAL_DOMAINS="")
    assert cfg.SUPER_ADMIN_PERSONAL_DOMAINS == []
    # AU addresses never depend on it.
    au_only = make_test_config(
        SUPER_ADMIN_PERSONAL_DOMAINS="", SUPER_ADMIN_EMAILS="b@ahduni.edu.in"
    )
    assert au_only.SUPER_ADMIN_EMAILS == ["b@ahduni.edu.in"]


@pytest.mark.parametrize(
    "bad",
    [
        pytest.param("*.com", id="wildcard"),
        pytest.param("*", id="star"),
        pytest.param("@gmail.com", id="at-sign"),
        pytest.param("owner@gmail.com", id="an-address"),
        pytest.param("gmail", id="one-label"),
        pytest.param("gm ail.com", id="inner-space"),
        pytest.param("gmail.com outlook.com", id="space-separated"),
        pytest.param(".gmail.com", id="leading-dot"),
        pytest.param("gmail.com.", id="trailing-dot"),
        pytest.param("gmail..com", id="empty-label"),
        pytest.param("-gmail.com", id="leading-hyphen"),
        pytest.param("gmail-.com", id="trailing-hyphen"),
        pytest.param("1.2.3.4", id="ip-address"),
        pytest.param("gmail.c0m", id="digit-in-tld"),
        pytest.param("gmail.com/evil", id="slash"),
        pytest.param("gmail.com|SUPER_ADMIN_EMAILS=x@evil.com", id="cloud-run-separator"),
        pytest.param("gmail.com\x00", id="nul"),
        pytest.param("gmai\u212a.com", id="kelvin-sign"),
        pytest.param("g\u200bmail.com", id="zero-width-space"),
        pytest.param("gmail\uff0ecom", id="fullwidth-dot"),
        pytest.param("a" * 64 + ".com", id="label-too-long"),
        pytest.param(".".join(["a" * 60] * 5) + ".com", id="name-too-long"),
    ],
)
def test_anything_but_a_plain_domain_stops_startup_without_echo(bad: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SUPER_ADMIN_PERSONAL_DOMAINS=f"gmail.com,{bad}")
    err = str(exc_info.value)
    assert "SUPER_ADMIN_PERSONAL_DOMAINS" in err
    assert "evil" not in err


@pytest.mark.parametrize(
    "au", ["ahduni.edu.in", "AHDUNI.EDU.IN", " ahduni.edu.in ", "sub.ahduni.edu.in"]
)
def test_the_au_domain_is_never_a_personal_domain(au: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SUPER_ADMIN_PERSONAL_DOMAINS=au)
    assert "must not list ahduni.edu.in" in str(exc_info.value)


def test_a_lookalike_of_the_au_domain_is_just_another_domain() -> None:
    # Not AU's: no hd claim is ever trusted for it; it would still need each address listed.
    cfg = make_test_config(SUPER_ADMIN_PERSONAL_DOMAINS="ahduni.edu.in.example.com")
    assert cfg.SUPER_ADMIN_PERSONAL_DOMAINS == ["ahduni.edu.in.example.com"]


def test_a_listed_address_on_a_domain_not_in_the_setting_stops_startup() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(
            SUPER_ADMIN_EMAILS="boss@ahduni.edu.in,owner@outlook.com",
            SUPER_ADMIN_PERSONAL_DOMAINS="gmail.com",
        )
    err = str(exc_info.value)
    assert "SUPER_ADMIN_PERSONAL_DOMAINS" in err
    assert "owner@outlook.com" not in err


def test_removing_gmail_from_the_setting_stops_startup_while_a_gmail_is_listed() -> None:
    with pytest.raises(ValidationError):
        make_test_config(
            SUPER_ADMIN_EMAILS="owner@gmail.com", SUPER_ADMIN_PERSONAL_DOMAINS="outlook.com"
        )
    with pytest.raises(ValidationError):
        make_test_config(SUPER_ADMIN_EMAILS="owner@gmail.com", SUPER_ADMIN_PERSONAL_DOMAINS="")


def test_a_listed_address_on_an_added_domain_starts() -> None:
    cfg = make_test_config(
        SUPER_ADMIN_EMAILS="Owner@Outlook.com,boss@ahduni.edu.in",
        SUPER_ADMIN_PERSONAL_DOMAINS="gmail.com,outlook.com",
    )
    assert cfg.SUPER_ADMIN_EMAILS == ["owner@outlook.com", "boss@ahduni.edu.in"]


def test_a_subdomain_of_an_allowed_domain_is_not_allowed() -> None:
    with pytest.raises(ValidationError):
        make_test_config(SUPER_ADMIN_EMAILS="owner@mail.gmail.com")


def test_the_startup_summary_names_the_domains() -> None:
    summary = make_test_config(SUPER_ADMIN_PERSONAL_DOMAINS="gmail.com,outlook.com").safe_summary()
    assert summary["SUPER_ADMIN_PERSONAL_DOMAINS"] == ["gmail.com", "outlook.com"]


# --- Sign-in and session checks ---------------------------------------------------------------

LIST = ["owner@outlook.com", "owner.personal@gmail.com", "boss@ahduni.edu.in"]


def test_sign_in_accepts_a_listed_address_on_an_added_domain() -> None:
    assert is_listed_personal_account("Owner@Outlook.com", None, LIST, ("gmail.com", "outlook.com"))


def test_sign_in_refuses_a_listed_address_whose_domain_is_not_in_the_setting() -> None:
    assert not is_listed_personal_account("owner@outlook.com", None, LIST, ("gmail.com",))
    assert not is_listed_personal_account("owner.personal@gmail.com", None, LIST, ("outlook.com",))
    assert not is_listed_personal_account("owner.personal@gmail.com", None, LIST, ())


def test_the_default_is_gmail_only_for_sign_in() -> None:
    assert is_listed_personal_account("owner.personal@gmail.com", None, LIST)
    assert not is_listed_personal_account("owner@outlook.com", None, LIST)


def test_an_added_domain_keeps_the_hd_rule() -> None:
    # A Workspace account on that domain has an hd claim: never a personal account.
    assert not is_listed_personal_account(
        "owner@outlook.com", "outlook.com", LIST, ("outlook.com",)
    )


def test_the_au_domain_is_never_personal_even_if_passed_in() -> None:
    assert not is_listed_personal_account(
        "boss@ahduni.edu.in", None, LIST, ("ahduni.edu.in", "gmail.com")
    )


def test_a_session_ends_when_its_domain_leaves_the_setting() -> None:
    domains = ("gmail.com", "outlook.com")
    assert session_account_allowed("owner@outlook.com", Role.SUPER_ADMIN, LIST, domains)
    assert not session_account_allowed("owner@outlook.com", Role.SUPER_ADMIN, LIST, ("gmail.com",))
    assert not session_account_allowed("owner@outlook.com", Role.ADMIN, LIST, domains)
    # AU rows never depend on the setting.
    assert session_account_allowed("boss@ahduni.edu.in", Role.SUPER_ADMIN, LIST, ())
    assert session_account_allowed("kid@ahduni.edu.in", Role.STUDENT, [], ())
