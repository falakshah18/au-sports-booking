"""PRIVACY_CONTACT_EMAIL (#103) attacks: the value becomes a public ``mailto:`` link on /privacy.

Only a plain ASCII ``local@domain`` address is accepted. Anything a mail client would read as
extra headers or recipients (``?``, ``&``, ``%``, ``#``, ``,``), a display name or angle brackets,
quotes, direction controls, line breaks, the deploy script's ``|`` separator, a non-ASCII address
or one over the RFC 5321 lengths stops the app at start-up, and the error never echoes the value.
"""

import pytest
from pydantic import ValidationError

from tests.conftest import make_prod_config, make_test_config

ACCEPTED = (
    "privacy-office@ahduni.edu.in",
    "first.last+grievance@ahduni.edu.in",
    "Privacy_Office@AhdUni.Edu.In",
    "dpo@mail.ahduni.edu.in",
    "a@b.co",
    f"{'a' * 64}@ahduni.edu.in",
)

REFUSED = (
    # mailto: header and recipient injection
    "grievance?cc=attacker@evil.example.org",
    "grievance?bcc=x@ahduni.edu.in",
    "grievance&body=hi@ahduni.edu.in",
    "grievance%0Abcc%3Aevil@ahduni.edu.in",
    "grievance%3Fcc=evil@ahduni.edu.in",
    "grievance#frag@ahduni.edu.in",
    "a@ahduni.edu.in?subject=x",
    "a@ahduni.edu.in,b@ahduni.edu.in",
    "a@ahduni.edu.in b@ahduni.edu.in",
    "a@ahduni.edu.in;b@ahduni.edu.in",
    # display names, brackets, quotes, markup, schemes
    "Privacy Office <privacy@ahduni.edu.in>",
    "<privacy@ahduni.edu.in>",
    '"quoted"@ahduni.edu.in',
    "<script>alert(1)</script>@ahduni.edu.in",
    "javascript:alert(1)@ahduni.edu.in",
    "mailto:privacy@ahduni.edu.in",
    "privacy@ahduni.edu.in>",
    "o'brien@ahduni.edu.in",
    # deploy/gcp/deploy.sh joins Cloud Run settings with '|': a '|' would inject another setting
    "a|AUTH_TEST_MODE=true@ahduni.edu.in",
    # control characters, line breaks and direction controls
    "privacy@ahduni.edu.in\nBcc: evil@ahduni.edu.in",
    "priv\nacy@ahduni.edu.in",
    "priv\x00acy@ahduni.edu.in",
    "priv\u2028acy@ahduni.edu.in",
    "priv\u202eacy@ahduni.edu.in",
    "privacy@ahduni\u200b.edu.in",
    # non-ASCII (lookalike letters)
    "privacy@\u0430hduni.edu.in",  # Cyrillic a
    "prívacy@ahduni.edu.in",
    # malformed
    "not-an-email",
    "@ahduni.edu.in",
    "privacy@",
    "privacy@@ahduni.edu.in",
    "privacy@ahduni",
    "privacy@.ahduni.edu.in",
    "privacy@ahduni.edu.in.",
    "privacy@ahduni..edu.in",
    "privacy@-ahduni.edu.in",
    "privacy@ahduni-.edu.in",
    "privacy@ahduni.edu.1n",
    "privacy@ahduni.edu.i",
    ".privacy@ahduni.edu.in",
    "privacy.@ahduni.edu.in",
    "pri..vacy@ahduni.edu.in",
    "privacy@[10.0.0.1]",
    # RFC 5321 lengths
    f"{'a' * 65}@ahduni.edu.in",
    f"privacy@{'a' * 64}.edu.in",
    f"a@{'b' * 60}.{'c' * 60}.{'d' * 60}.{'e' * 60}.{'f' * 60}.in",
)


@pytest.mark.parametrize("value", ACCEPTED)
def test_a_plain_address_is_accepted(value: str) -> None:
    assert value == make_test_config(PRIVACY_CONTACT_EMAIL=value).PRIVACY_CONTACT_EMAIL
    assert value == make_prod_config(PRIVACY_CONTACT_EMAIL=value).PRIVACY_CONTACT_EMAIL


def test_surrounding_whitespace_is_trimmed_and_blank_means_unset() -> None:
    padded = make_test_config(PRIVACY_CONTACT_EMAIL=" \t privacy@ahduni.edu.in \n")
    assert padded.PRIVACY_CONTACT_EMAIL == "privacy@ahduni.edu.in"
    for blank in ("", " ", "\t\n"):
        assert make_test_config(PRIVACY_CONTACT_EMAIL=blank).PRIVACY_CONTACT_EMAIL is None


@pytest.mark.parametrize("value", REFUSED)
def test_anything_but_one_plain_address_stops_start_up_without_echoing_it(value: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(PRIVACY_CONTACT_EMAIL=value)
    message = str(exc_info.value)
    assert "PRIVACY_CONTACT_EMAIL" in message
    assert value.strip() not in message


@pytest.mark.parametrize("value", (42, ["privacy@ahduni.edu.in"], {"a": "b"}))
def test_a_non_string_value_is_refused(value: object) -> None:
    with pytest.raises(ValidationError):
        make_test_config(PRIVACY_CONTACT_EMAIL=value)


@pytest.mark.parametrize(
    "value",
    (
        "privacy@example.com",
        "privacy@EXAMPLE.ORG",
        "privacy@mail.example.net",
        "privacy@ahduni.test",
        "privacy@ahduni.invalid",
        "privacy@ahduni.localhost",
        "privacy@ahduni.example",
    ),
)
def test_production_refuses_a_placeholder_domain(value: str) -> None:
    assert value == make_test_config(PRIVACY_CONTACT_EMAIL=value).PRIVACY_CONTACT_EMAIL
    with pytest.raises(ValidationError, match="PRIVACY_CONTACT_EMAIL"):
        make_prod_config(PRIVACY_CONTACT_EMAIL=value)


def test_production_accepts_a_lookalike_of_a_placeholder_domain() -> None:
    cfg = make_prod_config(PRIVACY_CONTACT_EMAIL="privacy@example.com.au")
    assert cfg.PRIVACY_CONTACT_EMAIL == "privacy@example.com.au"


def test_it_is_read_from_the_environment_and_checked_there_too(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("PRIVACY_CONTACT_EMAIL", "  grievance@ahduni.edu.in  ")
    assert make_test_config().PRIVACY_CONTACT_EMAIL == "grievance@ahduni.edu.in"
    monkeypatch.setenv("PRIVACY_CONTACT_EMAIL", "grievance?cc=evil@ahduni.edu.in")
    with pytest.raises(ValidationError, match="PRIVACY_CONTACT_EMAIL"):
        make_test_config()


def test_the_start_up_summary_never_logs_the_address() -> None:
    cfg = make_prod_config(PRIVACY_CONTACT_EMAIL="grievance-person@ahduni.edu.in")
    summary = cfg.safe_summary()
    assert summary["PRIVACY_CONTACT_EMAIL_SET"] is True
    assert "grievance-person" not in repr(summary)
    assert make_test_config().safe_summary()["PRIVACY_CONTACT_EMAIL_SET"] is False
