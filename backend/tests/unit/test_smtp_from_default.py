"""The ``SMTP_FROM`` default and the sender headers as a whole (#154).

The default's display name is "Ahmedabad University Sports Booking" (the owner decided on 22 Dec
2026 that the University is always "Ahmedabad University", never "AU"; this settles #107), but the
address cannot be mistaken for a real University mailbox. It is a reserved-domain placeholder,
so production refuses to start until a real sender is set. These tests pin what the other,
finer-grained tests in ``test_config.py`` and ``test_smtp_sender_attacks.py`` do not: the default
as one parsed mailbox, the value staying unmasked, a value from the environment overriding the
default, and attack strings given to the settings from the environment (the way a deployment
really sets them) and then sent.
"""

import re
from email import policy
from email.headerregistry import Address
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import parseaddr
from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import AppConfig
from app.services.email.render import RenderedEmail
from app.services.email.smtp import SmtpSettings, build_message
from tests.conftest import make_prod_config, make_test_config

DEFAULT_FROM = AppConfig.model_fields["SMTP_FROM"].default
MESSAGE = RenderedEmail(subject="Your ID was approved", text="Plain body")


def _environment_config(monkeypatch: pytest.MonkeyPatch, **env: str) -> AppConfig:
    """An ``AppConfig`` read only from the process environment, as in a deployment."""
    for name in AppConfig.model_fields:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://app:pw@db:5432/au_sports")
    monkeypatch.setenv("JWT_SECRET", "test-jwt-secret-that-is-longer-than-32-bytes-0123456789")
    for name, value in env.items():
        monkeypatch.setenv(name, value)
    return AppConfig(_env_file=None)


def _sent(smtp_from: str, *, reply_to: str | None = None) -> EmailMessage:
    """The message the worker would send with this sender, as it reads back from the wire."""
    config = make_test_config(SMTP_FROM=smtp_from, SMTP_REPLY_TO=reply_to)
    message = build_message(SmtpSettings.from_config(config), "student@example.test", MESSAGE)
    parsed = BytesParser(policy=policy.SMTP).parsebytes(message.as_bytes())
    assert isinstance(parsed, EmailMessage)
    return parsed


# --- the default ------------------------------------------------------------------------------


def test_the_default_sender_names_the_university_but_no_real_mailbox() -> None:
    name, address = parseaddr(DEFAULT_FROM)
    assert name.startswith("Ahmedabad University ")
    assert re.search(r"\bAU\b", DEFAULT_FROM) is None
    assert "ahduni" not in address.lower()
    assert make_test_config().SMTP_FROM == DEFAULT_FROM


def test_the_default_is_one_valid_mailbox_on_a_reserved_domain() -> None:
    name, address = parseaddr(DEFAULT_FROM)
    assert name == "Ahmedabad University Sports Booking"
    assert re.fullmatch(r"[a-z0-9._-]+@example\.com", address)
    parsed = policy.default.header_factory("From", DEFAULT_FROM)
    assert not parsed.defects
    (mailbox,) = parsed.addresses
    assert isinstance(mailbox, Address)
    assert (mailbox.display_name, mailbox.addr_spec) == (name, address)


def test_the_default_goes_out_as_exactly_that_one_mailbox() -> None:
    sent = _sent(DEFAULT_FROM)
    (mailbox,) = sent["From"].addresses
    assert (mailbox.display_name, mailbox.addr_spec) == (
        "Ahmedabad University Sports Booking",
        "noreply@example.com",
    )
    assert sent["Reply-To"] is None  # F6: no Reply-To until the sports office has an inbox


def test_the_sender_is_plain_text_not_a_secret_and_stays_unmasked() -> None:
    # "Keep it unmasked": ops read the sender in the start-up line to check the mail setup.
    cfg = make_test_config()
    assert type(cfg.SMTP_FROM) is str
    assert not isinstance(cfg.SMTP_FROM, SecretStr)
    assert cfg.safe_summary()["SMTP_FROM"] == DEFAULT_FROM
    assert DEFAULT_FROM in repr(cfg)
    assert DEFAULT_FROM in cfg.model_dump_json()
    assert "**********" not in repr(cfg.safe_summary()["SMTP_FROM"])


def test_production_refuses_the_default_and_names_only_the_variable() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(SMTP_FROM=DEFAULT_FROM)
    text = str(exc_info.value)
    assert "SMTP_FROM" in text
    assert "placeholder" in text
    assert DEFAULT_FROM not in text.replace("(example.com", "")  # the value is never echoed


# --- every consumer of the default agrees -----------------------------------------------------


def test_nothing_that_ships_names_an_au_mailbox_as_the_default_sender() -> None:
    repo = Path(__file__).resolve().parents[3]
    for relative in (
        ".env.example",
        "docker-compose.yml",
        "docker-compose.override.yml",
        "docker-compose.e2e.yml",
    ):
        for line in (repo / relative).read_text(encoding="utf-8").splitlines():
            if "SMTP_FROM" in line and not line.lstrip().startswith("#"):
                assert "ahduni" not in line.lower(), (relative, line)
    docs = (repo / "docs" / "04-engineering" / "security.md").read_text(encoding="utf-8")
    row = next(line for line in docs.splitlines() if line.startswith("| `SMTP_FROM`"))
    assert "ahduni.edu.in" not in row.split("|")[2]  # the default column


def test_the_workspace_value_is_documented_as_the_later_setting() -> None:
    repo = Path(__file__).resolve().parents[3]
    env_example = (repo / ".env.example").read_text(encoding="utf-8")
    security = (repo / "docs" / "04-engineering" / "security.md").read_text(encoding="utf-8")
    default = AppConfig.model_fields["EMAIL_DAILY_LIMIT"].default
    # The shipped default is the consumer-Gmail value; 1800 appears only as the later Workspace one.
    assert default == 400
    for text in (env_example, security):
        assert "400" in text
        for line in text.splitlines():
            if "1800" in line:
                assert "Workspace" in line
                assert "later" in line or "raise" in line.lower()


# --- an explicit value overrides the default ---------------------------------------------------


def test_an_explicit_sender_from_the_environment_overrides_the_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    cfg = _environment_config(monkeypatch, SMTP_FROM="Sports Booking <team.sports@gmail.com>")
    assert cfg.SMTP_FROM == "Sports Booking <team.sports@gmail.com>"
    assert cfg.safe_summary()["SMTP_FROM"] == cfg.SMTP_FROM


def test_without_the_variable_the_environment_gives_the_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert _environment_config(monkeypatch).SMTP_FROM == DEFAULT_FROM


@pytest.mark.parametrize("value", ["", "   "])
def test_an_empty_sender_does_not_fall_back_to_the_default_silently(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    # An empty SMTP_FROM in the .env is a mistake to fix, not "use the placeholder".
    with pytest.raises(ValidationError) as exc_info:
        _environment_config(monkeypatch, SMTP_FROM=value)
    assert "SMTP_FROM" in str(exc_info.value)


# --- header injection through the environment, for both headers --------------------------------

_INJECTIONS = {
    "lf": "Team <team@example.test>\nBcc: evil@example.org",
    "crlf": "Team <team@example.test>\r\nBcc: evil@example.org",
    "cr": "Team <team@example.test>\rBcc: evil@example.org",
    "encoded-crlf-in-name": "Team\r\nBcc: evil@example.org <team@example.test>",
    "unicode-line-separator": "Team\u2028Bcc: evil@example.org <team@example.test>",
    "next-line": "Team\x85Bcc: evil@example.org <team@example.test>",
    "two-mailboxes-angle": "<team@example.test><evil@example.org>",
    "two-mailboxes-space": "Team <team@example.test> <evil@example.org>",
    "two-mailboxes-comma": "Team <team@example.test>, Evil <evil@example.org>",
    "stray-close-bracket": "team@example.test>",
    "nested-brackets": "Team <<team@example.test>>",
    "angle-in-display-name": "Evil <evil@example.org> <team@example.test>",
    "quoted-address-with-bcc": '"team@example.test>\r\nBcc: evil@example.org" <team@example.test>',
    "route-address": "Team <@relay.example.test:team@example.test>",
    "comment-hides-address": "Team (<evil@example.org>) <team@example.test>",
    "group": "Staff: team@example.test, evil@example.org;",
    "empty-brackets": "Team <>",
    "very-long-address": f"Team <{'a' * 300}@example.test>",
}


@pytest.mark.parametrize("name", ["SMTP_FROM", "SMTP_REPLY_TO"])
@pytest.mark.parametrize("value", list(_INJECTIONS.values()), ids=list(_INJECTIONS))
def test_header_injection_through_the_environment_stops_the_app_at_start_up(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        _environment_config(monkeypatch, **{name: value})
    text = str(exc_info.value)
    assert name in text
    assert "evil@example.org" not in text  # an error never echoes what was injected
    assert "Bcc" not in text


@pytest.mark.parametrize("name", ["SMTP_FROM", "SMTP_REPLY_TO"])
@pytest.mark.parametrize("value", ["Team\x00 <team@example.test>", "Team <team\x00@example.test>"])
def test_a_nul_byte_is_refused(name: str, value: str) -> None:
    # An operating system cannot put NUL in an environment variable, but a settings file or a
    # caller can: refused all the same.
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(**{name: value})
    assert name in str(exc_info.value)


@pytest.mark.parametrize("name", ["SMTP_FROM", "SMTP_REPLY_TO"])
def test_a_very_long_display_name_is_folded_and_still_one_mailbox(name: str) -> None:
    long_name = "Sports Booking " * 400  # 6000 characters
    value = f"{long_name.strip()} <team@example.test>"
    cfg = make_test_config(**{name: value})
    sent = _sent(
        cfg.SMTP_FROM if name == "SMTP_FROM" else DEFAULT_FROM,
        reply_to=cfg.SMTP_REPLY_TO if name == "SMTP_REPLY_TO" else None,
    )
    header = sent["From" if name == "SMTP_FROM" else "Reply-To"]
    (mailbox,) = header.addresses
    assert mailbox.addr_spec == "team@example.test"
    assert mailbox.display_name == long_name.strip()
    assert sent["Bcc"] is None


@pytest.mark.parametrize(
    "display_name",
    ["AU स्पोर्ट्स", "Sports Büro", "体育", "Sports 🏸 Booking", "સ્‍પોર્ટ્સ"],
)
@pytest.mark.parametrize("name", ["SMTP_FROM", "SMTP_REPLY_TO"])
def test_a_non_ascii_display_name_is_sent_rfc_2047_encoded_and_reads_back(
    name: str, display_name: str
) -> None:
    value = f"{display_name} <team@example.test>"
    sent = _sent(
        value if name == "SMTP_FROM" else DEFAULT_FROM,
        reply_to=value if name == "SMTP_REPLY_TO" else None,
    )
    header_name = "From" if name == "SMTP_FROM" else "Reply-To"
    wire = BytesParser(policy=policy.compat32).parsebytes(sent.as_bytes())[header_name]
    assert wire.isascii()  # the raw header is ASCII only: "=?utf-8?..?="
    assert "=?utf-8?" in wire.lower()
    (mailbox,) = sent[header_name].addresses
    assert (mailbox.display_name, mailbox.addr_spec) == (display_name, "team@example.test")


def test_an_explicit_sender_with_a_name_only_is_refused() -> None:
    # A name with no address would send nothing useful and fail on every email.
    with pytest.raises(ValidationError):
        make_test_config(SMTP_FROM="AU Sports Booking")
