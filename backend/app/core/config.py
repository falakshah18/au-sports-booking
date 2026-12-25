"""Typed application configuration loaded from environment variables."""

import ipaddress
import re
import unicodedata
from email import policy as email_policy
from email.headerregistry import AddressHeader
from email.utils import parseaddr
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import SplitResult, parse_qsl, unquote, urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from app.core.time import MAX_TEST_CLOCK_OFFSET_SECONDS

_AU_EMAIL_DOMAIN = "@ahduni.edu.in"
_AU_DOMAIN = _AU_EMAIL_DOMAIN.removeprefix("@")
# SUPER_ADMIN_EMAILS may also list personal accounts on these domains (Super admin only, ADR-017;
# open item 37: more are added in the deploy settings, not in code).
_DEFAULT_PERSONAL_DOMAINS = ("gmail.com",)
# A plain lowercase DNS name with at least two labels and a letter-only top-level label: no "@",
# no wildcard, no leading or trailing dot, no IP address, no internationalised (non-ASCII) name.
_DOMAIN_RE = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")
_MAX_DOMAIN_CHARS = 253
_GOOGLE_CLIENT_ID_SUFFIX = ".apps.googleusercontent.com"
_PLACEHOLDER_MARKERS = ("change_me", "change-me", "changeme", "replace_me")
_MIN_JWT_SECRET_CHARS = 32
# Session lifetime bounds: at least 5 minutes, at most 30 days (no sliding refresh in V1).
_MIN_JWT_EXPIRE_MINUTES = 5
_MAX_JWT_EXPIRE_MINUTES = 43200


def _parse_csv_list(value: object) -> list[str]:
    """Split a comma-separated string (or pass through a list) into trimmed items."""
    if value is None:
        return []
    if isinstance(value, str):
        return [item.strip() for item in value.split(",") if item.strip()]
    if isinstance(value, list):
        return [str(item).strip() for item in value if str(item).strip()]
    raise ValueError("Expected a comma-separated string or list of strings.")


def _validate_url_port(parsed: SplitResult, error_message: str) -> None:
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError(error_message) from exc
    if port == 0:
        raise ValueError(error_message)


def _is_valid_production_app_base_url(value: str) -> bool:
    """Require absolute HTTPS links to a host that is not a loopback address."""
    if not value or value != value.strip() or any(ch.isspace() for ch in value):
        return False
    try:
        parsed = urlsplit(value)
        if (
            parsed.scheme != "https"
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
        ):
            return False
        _validate_url_port(parsed, "APP_BASE_URL must have a valid port number.")
        hostname = parsed.hostname.rstrip(".").lower()
        if hostname == "localhost" or hostname.endswith(".localhost"):
            return False
        try:
            return not ipaddress.ip_address(hostname).is_loopback
        except ValueError:
            return True
    except ValueError:
        return False


def _validate_postgres_asyncpg_url(secret: SecretStr, var_name: str) -> SecretStr:
    raw = secret.get_secret_value().strip()
    if not raw.startswith("postgresql+asyncpg://"):
        raise ValueError(f"{var_name} must use the postgresql+asyncpg:// scheme.")
    parsed = urlsplit(raw)
    if not parsed.hostname or not parsed.path or parsed.path == "/":
        raise ValueError(f"{var_name} must include a host and database name.")
    _validate_url_port(parsed, f"{var_name} must include a valid port number.")
    return SecretStr(raw)


def _extract_pg_role(raw_url: str) -> str | None:
    """Return the effective PostgreSQL role (`?user=` overrides netloc userinfo in asyncpg)."""
    parsed = urlsplit(raw_url)
    query_params = dict(parse_qsl(parsed.query, keep_blank_values=True))
    if "user" in query_params:
        query_user = query_params["user"].strip()
        return query_user or None
    return unquote(parsed.username) if parsed.username else None


def _has_shared_or_missing_db_role(db_raw: str, mig_raw: str) -> bool:
    """Return True if either DSN lacks an explicit role or both resolve to the same role."""
    if db_raw == mig_raw:
        return True
    db_role = _extract_pg_role(db_raw)
    mig_role = _extract_pg_role(mig_raw)
    if db_role is None or mig_role is None:
        return True
    return db_role == mig_role


_DEFAULT_PORTS = {"http": 80, "https": 443}


def _validate_origin(origin: str, *, require_https: bool) -> None:
    if origin == "*" or "*" in origin:
        raise ValueError("CORS_ORIGINS must not contain wildcards ('*').")
    parsed = urlsplit(origin)
    allowed_schemes = ("https",) if require_https else ("http", "https")
    if parsed.scheme not in allowed_schemes:
        if require_https:
            raise ValueError("CORS_ORIGINS entries must use https:// in production.")
        raise ValueError("CORS_ORIGINS entries must use http:// or https://.")
    if (
        not parsed.hostname
        or parsed.path
        or parsed.query
        or parsed.fragment
        or parsed.username is not None
        or parsed.password is not None
    ):
        raise ValueError("CORS_ORIGINS entries must be exact scheme://host[:port] values.")
    # Accessing parsed.port validates the port is numeric and in 0..65535; 0 is not usable.
    _validate_url_port(parsed, "CORS_ORIGINS entries must have a valid port number.")
    if origin != f"{parsed.scheme}://{parsed.netloc}":
        raise ValueError("CORS_ORIGINS entries must be exact scheme://host[:port] values.")
    # Browsers always send a lowercase Origin, so a mixed-case entry would silently never match.
    if origin != origin.lower():
        raise ValueError("CORS_ORIGINS entries must be lowercase.")
    # Browsers also leave the scheme's default port out of Origin, so ":443" / ":80" never matches.
    if parsed.port == _DEFAULT_PORTS[parsed.scheme]:
        raise ValueError("CORS_ORIGINS entries must leave out the default port (:443 or :80).")


def _is_valid_email_address(address: str) -> bool:
    if not address or any(ch.isspace() for ch in address):
        return False
    parts = address.split("@")
    if len(parts) != 2:
        return False
    local, domain = parts
    if not local or not domain or "." not in domain:
        return False
    return not (domain.startswith(".") or domain.endswith(".") or ".." in domain)


# SMTP_FROM / SMTP_REPLY_TO (#154, #231): characters refused anywhere in the value. Control
# characters (tab, NUL, DEL and the line breaks the email package splits a header on, such as
# NEL), U+2028 / U+2029, lone surrogates, and direction controls (embeddings, overrides,
# isolates), which can make a sender name display as something else. Joiners stay allowed:
# Gujarati and Hindi names need them.
_HEADER_FORBIDDEN_CATEGORIES = frozenset({"Cc", "Cs", "Zl", "Zp"})
_HEADER_DIRECTION_CONTROLS = frozenset("\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")
# Reserved names (RFC 2606, RFC 6761) that cannot be a real sending mailbox. The SMTP_FROM default
# is one of them on purpose (#154): production refuses to start until it is set.
_MAX_ADDRESS_CHARS = 254
_MAX_LOCAL_PART_CHARS = 64
_QUOTED_STRING = re.compile(r'"(?:[^"\\]|\\.)*"')
_PLACEHOLDER_MAIL_DOMAINS = ("example.com", "example.net", "example.org")
_PLACEHOLDER_MAIL_TLDS = ("example", "test", "invalid", "localhost")


def _validate_mailbox_header(value: str, name: str) -> str:
    """Check one sender header value (``SMTP_FROM``, ``SMTP_REPLY_TO``) the way it is sent.

    Accepted: exactly one address, optionally with a display name; a display name with a comma,
    colon, semicolon or parenthesis must be in double quotes, and non-ASCII letters in it are fine
    (they go out RFC 2047 encoded). Refused: anything the email package cannot put in a header or
    would read as several addresses or a group, and a non-ASCII address (``smtplib`` cannot send
    it without SMTPUTF8), so a value that would fail on every email stops the app at start-up
    instead. Messages name the variable, never the value.
    """
    if any(
        unicodedata.category(ch) in _HEADER_FORBIDDEN_CATEGORIES or ch in _HEADER_DIRECTION_CONTROLS
        for ch in value
    ):
        raise ValueError(
            f"{name} must not contain line breaks, control characters or direction controls."
        )
    stripped = value.strip()
    # The parser EmailMessage uses for From / Reply-To, so this check matches what is sent.
    header = email_policy.default.header_factory("From", stripped)
    defects = header.defects
    if not isinstance(header, AddressHeader):  # pragma: no cover - From always is one
        raise TypeError("From is not parsed as an address header.")
    mailboxes = [
        (group.display_name, mailbox.addr_spec)
        for group in header.groups
        for mailbox in group.addresses
    ]
    if len(mailboxes) == 1 and not mailboxes[0][1].isascii():
        raise ValueError(f"{name} must use an address with ASCII characters only.")
    # Outside a quoted display name, a comma or semicolon starts another address or ends a group
    # (a trailing "," parses without a defect but is not one mailbox).
    # An unquoted (comment) is dropped when the header is written, so what is sent would differ
    # from what was set, and it can hold text that reads like another sender.
    unquoted = _QUOTED_STRING.sub("", stripped)
    if len(mailboxes) > 1 or defects or any(ch in unquoted for ch in ",;()"):
        raise ValueError(
            f"{name} must be one email address, optionally with a display name; put a display "
            "name that has a comma, colon, semicolon or parenthesis in double quotes."
        )
    _, addr = parseaddr(stripped)
    if not _is_valid_email_address(addr) or mailboxes != [(None, addr)]:
        raise ValueError(f"{name} must contain a valid email address.")
    # RFC 5321 limits: servers refuse a longer sender on every email.
    if len(addr) > _MAX_ADDRESS_CHARS or len(addr.partition("@")[0]) > _MAX_LOCAL_PART_CHARS:
        raise ValueError(
            f"{name} must have an address of at most 254 characters (64 before the @)."
        )
    return stripped


# PRIVACY_CONTACT_EMAIL (#103) becomes a public mailto: link and a '|'-separated Cloud Run setting
# (deploy/gcp/deploy.sh), so only a plain ASCII local@domain is accepted: dot-separated atoms of
# letters, digits, '_', '+' and '-' before the @, and hostname labels with a letters-only TLD after
# it. Nothing a mail client reads as more headers or recipients ('?', '&', '%', '#', ','), no
# quotes, brackets, display name, whitespace, control or direction characters, no '|'.
_PLAIN_MAIL_ADDRESS = re.compile(
    r"[A-Za-z0-9_+-]+(?:\.[A-Za-z0-9_+-]+)*"
    r"@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}",
    flags=re.ASCII,
)


def _is_plain_mail_address(address: str) -> bool:
    return (
        _PLAIN_MAIL_ADDRESS.fullmatch(address) is not None
        and len(address) <= _MAX_ADDRESS_CHARS
        and len(address.partition("@")[0]) <= _MAX_LOCAL_PART_CHARS
    )


def _is_placeholder_mail_domain(header_value: str) -> bool:
    """Whether the address in ``header_value`` is at a reserved, never-real domain."""
    domain = parseaddr(header_value)[1].rpartition("@")[2].lower()
    return any(domain == d or domain.endswith(f".{d}") for d in _PLACEHOLDER_MAIL_DOMAINS) or (
        domain.rpartition(".")[2] in _PLACEHOLDER_MAIL_TLDS
    )


_SMTP_IMPLICIT_TLS_PORT = 465
_SMTP_PLAIN_GREETING_PORTS = frozenset({25, 587})


class AppConfig(BaseSettings):
    """Typed, fail-fast application configuration loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=("../.env", ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True,
        hide_input_in_errors=True,
    )

    APP_ENV: Literal["development", "test", "production"] = "development"
    LOG_LEVEL: Literal["DEBUG", "INFO", "WARNING", "ERROR"] = "INFO"

    DATABASE_URL: SecretStr
    MIGRATION_DATABASE_URL: SecretStr | None = None

    GOOGLE_CLIENT_ID: str = ""
    # Developer / E2E sign-in: POST /auth/google also accepts "test:<email>:<Full Name>" and skips
    # only Google's signature check. Refused at start-up outside development and test.
    AUTH_TEST_MODE: bool = False
    JWT_SECRET: SecretStr
    JWT_EXPIRE_MINUTES: int = Field(
        default=10080, ge=_MIN_JWT_EXPIRE_MINUTES, le=_MAX_JWT_EXPIRE_MINUTES
    )
    COOKIE_SECURE: bool = False
    # False behind Firebase Hosting (#296), which forwards only the ``__session`` cookie: the
    # CSRF header token is then checked against the session's jti alone (it is an HMAC over it).
    CSRF_COOKIE_FORWARDED: bool = True
    # Proxies in front of the api that append to X-Forwarded-For (#296). 0: the socket peer is the
    # client (nginx overwrites the header). n: with exactly n entries (the shape the proxies
    # produce) the n-th from the right, which is the left-most, is the client; with any other
    # count it is the right-most entry, the one the nearest proxy wrote; with no usable entry, the
    # socket peer (LP-01, app/core/client_ip.py).
    TRUSTED_PROXY_HOPS: int = Field(default=0, ge=0, le=5)
    # Set by Cloud Run itself (the service name); None anywhere else. Production on Cloud Run
    # must run in the Firebase Hosting mode above (#296).
    K_SERVICE: str | None = None
    # Playwright stack only (#91): moves every "now" back this many seconds (app.core.time), so
    # no journey crosses midnight. Never forward (session iat), at most a day; refused at start-up
    # unless APP_ENV is test.
    TEST_CLOCK_OFFSET_SECONDS: int = Field(default=0, ge=-MAX_TEST_CLOCK_OFFSET_SECONDS, le=0)
    # Set false only for load tests (#102); the app-level limits in app/core/rate_limit.py.
    RATE_LIMIT_ENABLED: bool = True
    APP_BASE_URL: str = "http://localhost:5173"  # links in emails

    SUPER_ADMIN_EMAILS: Annotated[list[str], NoDecode] = Field(default_factory=list)
    # Domains a personal (non-AU) Super admin address in SUPER_ADMIN_EMAILS may use (ADR-017,
    # open item 37). Comma separated; trimmed and lowercased; empty means none (AU only).
    SUPER_ADMIN_PERSONAL_DOMAINS: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: list(_DEFAULT_PERSONAL_DOMAINS)
    )
    CORS_ORIGINS: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["http://localhost:5173", "http://localhost:8080"]
    )
    ID_CARD_STORAGE_DIR: Path = Path("/data/id-cards")

    SMTP_HOST: str = "mailpit"
    SMTP_PORT: int = Field(default=1025, ge=1, le=65535)
    SMTP_USERNAME: str | None = None
    SMTP_PASSWORD: SecretStr | None = None
    SMTP_FROM: str = "Ahmedabad University Sports Booking <noreply@example.com>"
    SMTP_REPLY_TO: str | None = None
    SMTP_SECURITY: Literal["starttls", "ssl", "none"] = "none"

    # Grievance contact shown in the public privacy notice (#103). Must be an official AU legal /
    # privacy address before launch (interim, decided 17 Dec 2026: the Super admin's address).
    # Never committed: set it in the production .env. The SPA gets it as VITE_PRIVACY_CONTACT_EMAIL
    # (docker-compose.yml passes this value as a build argument).
    PRIVACY_CONTACT_EMAIL: str | None = None

    # Campus geofence (#347): a student may book only from on campus. Off until it has been tried
    # on a real phone at every gate. The buffer allows for GPS error; a reading less accurate than
    # the maximum is refused and the student retries. Staff are never checked.
    GEOFENCE_ENABLED: bool = False
    GEOFENCE_BUFFER_M: float = Field(default=30, ge=0, le=1000)
    GEOFENCE_MAX_ACCURACY_M: float = Field(default=100, gt=0, le=5000)

    EMAIL_MAX_PER_MINUTE: int = Field(default=20, ge=1)
    # Default 400: the temporary team mailbox is a consumer Gmail account (~500/day, #145).
    EMAIL_DAILY_LIMIT: int = Field(default=400, ge=1)
    EMAIL_MAX_ATTEMPTS: int = Field(default=8, ge=1)
    EMAIL_POLL_INTERVAL_SECONDS: int = Field(default=5, ge=1)
    EMAIL_BATCH_SIZE: int = Field(default=10, ge=1)
    EMAIL_BACKOFF_BASE_SECONDS: int = Field(default=30, ge=1)
    EMAIL_BACKOFF_MAX_SECONDS: int = Field(default=3600, ge=1)
    EMAIL_QUOTA_PAUSE_SECONDS: int = Field(default=3600, ge=1)
    # Daily job (#78): SENT and FAILED outbox rows older than this are deleted (they hold names
    # and addresses). PENDING rows are never deleted.
    EMAIL_OUTBOX_RETENTION_DAYS: int = Field(default=90, ge=1)

    # Cloud Scheduler wakes the worker's duties through POST /api/v1/internal/tick (ADR-016).
    # Both set: the route exists and accepts only a Google-signed token for TICK_CALLER_EMAIL
    # with this audience (the URL Scheduler calls). Both unset (Compose, CI, development): no
    # route; `python -m app.worker` runs the loops instead.
    TICK_AUDIENCE: str | None = None
    TICK_CALLER_EMAIL: str | None = None

    @field_validator("LOG_LEVEL", mode="before")
    @classmethod
    def _normalize_log_level(cls, value: object) -> object:
        if isinstance(value, str):
            return value.strip().upper()
        return value

    @field_validator("MIGRATION_DATABASE_URL", "SMTP_PASSWORD", mode="before")
    @classmethod
    def _empty_secret_to_none(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        if isinstance(value, SecretStr) and not value.get_secret_value().strip():
            return None
        return value

    @field_validator("SMTP_USERNAME", "SMTP_REPLY_TO", mode="before")
    @classmethod
    def _empty_str_to_none(cls, value: object) -> object:
        if isinstance(value, str):
            stripped = value.strip()
            return stripped or None
        return value

    @field_validator("GOOGLE_CLIENT_ID")
    @classmethod
    def _strip_google_client_id(cls, value: str) -> str:
        return value.strip()

    @field_validator("DATABASE_URL")
    @classmethod
    def _validate_database_url(cls, value: SecretStr) -> SecretStr:
        return _validate_postgres_asyncpg_url(value, "DATABASE_URL")

    @field_validator("MIGRATION_DATABASE_URL")
    @classmethod
    def _validate_migration_database_url(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        return _validate_postgres_asyncpg_url(value, "MIGRATION_DATABASE_URL")

    @field_validator("JWT_SECRET")
    @classmethod
    def _validate_jwt_secret_non_empty(cls, value: SecretStr) -> SecretStr:
        if not value.get_secret_value().strip():
            raise ValueError("JWT_SECRET must not be empty.")
        return value

    @field_validator("SUPER_ADMIN_EMAILS", mode="before")
    @classmethod
    def _parse_super_admin_emails(cls, value: object) -> list[str]:
        items = _parse_csv_list(value)
        normalized: list[str] = []
        for item in items:
            email = item.lower()
            # The domain (@ahduni.edu.in, or one in SUPER_ADMIN_PERSONAL_DOMAINS for a personal
            # account that may only ever be a Super admin, ADR-017) is checked once both
            # settings are read (_validate_cross_field_rules).
            if (
                not _is_valid_email_address(email)
                # Checked before lowercasing too: a Kelvin sign lowercases to an ASCII "k".
                or not item.isascii()
                or not item.isprintable()
            ):
                raise ValueError("SUPER_ADMIN_EMAILS entries must be plain email addresses.")
            if email not in normalized:
                normalized.append(email)
        return normalized

    @field_validator("SUPER_ADMIN_PERSONAL_DOMAINS", mode="before")
    @classmethod
    def _parse_personal_domains(cls, value: object) -> list[str]:
        domains: list[str] = []
        for item in _parse_csv_list(value):
            # ASCII before lowercasing (a Kelvin sign lowercases to "k"); then a plain DNS name.
            domain = item.lower()
            if (
                not item.isascii()
                or len(domain) > _MAX_DOMAIN_CHARS
                or not _DOMAIN_RE.fullmatch(domain)
            ):
                raise ValueError(
                    "SUPER_ADMIN_PERSONAL_DOMAINS entries must be plain domain names such as "
                    "gmail.com (no @, no wildcard)."
                )
            if domain == _AU_DOMAIN or domain.endswith("." + _AU_DOMAIN):
                # AU accounts are the normal sign-in (with the hd claim), never "personal".
                raise ValueError("SUPER_ADMIN_PERSONAL_DOMAINS must not list ahduni.edu.in.")
            if domain not in domains:
                domains.append(domain)
        return domains

    @field_validator("CORS_ORIGINS", mode="before")
    @classmethod
    def _parse_cors_origins(cls, value: object) -> list[str]:
        items = _parse_csv_list(value)
        if not items:
            # The Origin check on mutations uses this list, so empty would refuse every write.
            raise ValueError("CORS_ORIGINS must list at least one origin.")
        for origin in items:
            _validate_origin(origin, require_https=False)
        return items

    @field_validator("ID_CARD_STORAGE_DIR")
    @classmethod
    def _validate_storage_dir_absolute(cls, value: Path) -> Path:
        # Support POSIX absolute paths (e.g. /data/id-cards) on both Linux and Windows dev hosts.
        if not (value.is_absolute() or value.as_posix().startswith("/")):
            raise ValueError("ID_CARD_STORAGE_DIR must be an absolute path.")
        return value

    @field_validator("PRIVACY_CONTACT_EMAIL", mode="before")
    @classmethod
    def _validate_privacy_contact(cls, value: object) -> str | None:
        if value is None:
            return None
        if not isinstance(value, str):
            raise ValueError("PRIVACY_CONTACT_EMAIL must be a string.")
        stripped = value.strip()
        if not stripped:
            return None
        if not _is_plain_mail_address(stripped):
            raise ValueError(
                "PRIVACY_CONTACT_EMAIL must be one plain email address (name@domain, ASCII "
                "letters, digits and . _ + - only; no display name; at most 254 characters, "
                "64 before the @)."
            )
        return stripped

    @field_validator("SMTP_FROM")
    @classmethod
    def _validate_smtp_from(cls, value: str) -> str:
        return _validate_mailbox_header(value, "SMTP_FROM")

    @field_validator("SMTP_REPLY_TO")
    @classmethod
    def _validate_smtp_reply_to(cls, value: str | None) -> str | None:
        return None if value is None else _validate_mailbox_header(value, "SMTP_REPLY_TO")

    @model_validator(mode="after")
    def _validate_cross_field_rules(self) -> "AppConfig":
        # Collect every violation so one failed start-up names all variables to fix.
        # Messages name variables only, never their values.
        problems: list[str] = []
        allowed_domains = {_AU_DOMAIN, *self.SUPER_ADMIN_PERSONAL_DOMAINS}
        if any(email.partition("@")[2] not in allowed_domains for email in self.SUPER_ADMIN_EMAILS):
            problems.append(
                "SUPER_ADMIN_EMAILS entries must be @ahduni.edu.in addresses or use a domain in "
                "SUPER_ADMIN_PERSONAL_DOMAINS."
            )
        has_smtp_user = self.SMTP_USERNAME is not None
        has_smtp_password = self.SMTP_PASSWORD is not None
        if has_smtp_user != has_smtp_password:
            problems.append("SMTP_USERNAME and SMTP_PASSWORD must both be set or both be omitted.")
        if has_smtp_user and self.SMTP_SECURITY == "none":
            problems.append("SMTP_SECURITY must be starttls or ssl when SMTP_USERNAME is set.")
        # Combinations that fail on every email: port 465 is implicit TLS (a plain or STARTTLS
        # client waits for a greeting that never comes); 587 and 25 greet in plain text.
        if self.SMTP_PORT == _SMTP_IMPLICIT_TLS_PORT and self.SMTP_SECURITY != "ssl":
            problems.append("SMTP_SECURITY must be ssl when SMTP_PORT is 465.")
        if self.SMTP_SECURITY == "ssl" and self.SMTP_PORT in _SMTP_PLAIN_GREETING_PORTS:
            problems.append("SMTP_SECURITY must be starttls, not ssl, when SMTP_PORT is 587 or 25.")
        if (self.TICK_AUDIENCE is None) != (self.TICK_CALLER_EMAIL is None):
            problems.append(
                "TICK_AUDIENCE and TICK_CALLER_EMAIL must both be set or both be omitted."
            )
        if self.TICK_AUDIENCE is not None and not self.TICK_AUDIENCE.startswith("https://"):
            problems.append("TICK_AUDIENCE must be the https:// URL that Cloud Scheduler calls.")
        if self.EMAIL_BACKOFF_MAX_SECONDS < self.EMAIL_BACKOFF_BASE_SECONDS:
            problems.append(
                "EMAIL_BACKOFF_MAX_SECONDS must be at least EMAIL_BACKOFF_BASE_SECONDS."
            )

        # Tests may use short throwaway secrets; every real environment needs a strong one.
        if (
            self.APP_ENV != "test"
            and len(self.JWT_SECRET.get_secret_value().strip()) < _MIN_JWT_SECRET_CHARS
        ):
            problems.append("JWT_SECRET must be at least 32 characters.")

        if self.AUTH_TEST_MODE and self.APP_ENV not in ("development", "test"):
            problems.append("AUTH_TEST_MODE can only be true when APP_ENV is development or test.")
        # Cloud Run is always on the public internet: refused there even if APP_ENV was lost
        # (it defaults to development). Security review, 19 Dec 2026.
        if self.AUTH_TEST_MODE and self.K_SERVICE:
            problems.append("AUTH_TEST_MODE can never be true on Cloud Run (K_SERVICE is set).")
        if self.TEST_CLOCK_OFFSET_SECONDS and self.APP_ENV != "test":
            problems.append("TEST_CLOCK_OFFSET_SECONDS is allowed only when APP_ENV is test.")

        if self.APP_ENV == "production":
            problems.extend(self._production_problems())

        if problems:
            raise ValueError(" ".join(problems))
        return self

    def _production_problems(self) -> list[str]:
        # MIGRATION_DATABASE_URL is not required here: the API and worker never receive the owner
        # role's URL (#11). Alembic refuses to run without it in production (alembic/env.py).
        # DATABASE_URL must still name its role (no PGUSER/.pgpass fallback), and when the owner
        # URL is set as well, the two must name different roles.
        problems: list[str] = []
        db_raw = self.DATABASE_URL.get_secret_value()
        if self.MIGRATION_DATABASE_URL is None:
            if _extract_pg_role(db_raw) is None:
                problems.append(
                    "DATABASE_URL must specify an explicit database role in production."
                )
        elif _has_shared_or_missing_db_role(db_raw, self.MIGRATION_DATABASE_URL.get_secret_value()):
            problems.append(
                "DATABASE_URL and MIGRATION_DATABASE_URL must specify different explicit "
                "database roles in production."
            )
        client_id = self.GOOGLE_CLIENT_ID
        if (
            not client_id
            or any(ch.isspace() for ch in client_id)
            or client_id.startswith(".")
            or not client_id.endswith(_GOOGLE_CLIENT_ID_SUFFIX)
            or len(client_id) <= len(_GOOGLE_CLIENT_ID_SUFFIX)
        ):
            problems.append(
                "GOOGLE_CLIENT_ID must be non-empty and end with "
                ".apps.googleusercontent.com in production."
            )
        # The .env.example placeholder is long enough for local development, never for production.
        raw_jwt = self.JWT_SECRET.get_secret_value()
        if any(marker in raw_jwt.lower() for marker in _PLACEHOLDER_MARKERS):
            problems.append("JWT_SECRET must not use a placeholder value in production.")
        if not self.COOKIE_SECURE:
            problems.append("COOKIE_SECURE must be true in production.")
        # The kill switch is for load tests on a test stack only (H-04, 25 Dec 2026): without the
        # limits, sign-in, uploads and bookings could be flooded.
        if not self.RATE_LIMIT_ENABLED:
            problems.append("RATE_LIMIT_ENABLED must be true in production.")
        if not _is_valid_production_app_base_url(self.APP_BASE_URL):
            problems.append(
                "APP_BASE_URL must be an absolute HTTPS URL with a non-localhost host "
                "in production."
            )
        for origin in self.CORS_ORIGINS:
            try:
                _validate_origin(origin, require_https=True)
            except ValueError as exc:
                problems.append(str(exc))
                break
        if self.SMTP_SECURITY == "none":
            problems.append("SMTP_SECURITY must not be 'none' in production.")
        # Cloud Run behind Firebase Hosting (#296): the proxy's address is not the client's, and
        # the csrf_token cookie never arrives.
        if self.K_SERVICE:
            if self.TRUSTED_PROXY_HOPS == 0:
                problems.append(
                    "TRUSTED_PROXY_HOPS must be at least 1 on Cloud Run, or every client shares "
                    "one rate limit."
                )
            if self.CSRF_COOKIE_FORWARDED:
                problems.append(
                    "CSRF_COOKIE_FORWARDED must be false on Cloud Run behind Firebase Hosting, "
                    "which forwards only the __session cookie."
                )
        # The default sender is a placeholder (#154): a deployment that forgot SMTP_FROM must not
        # start and send every email from it.
        if _is_placeholder_mail_domain(self.SMTP_FROM):
            problems.append(
                "SMTP_FROM must be the real sending mailbox in production, not a placeholder "
                "(example.com, .test, .invalid, .localhost)."
            )
        if self.SMTP_REPLY_TO is not None and _is_placeholder_mail_domain(self.SMTP_REPLY_TO):
            problems.append(
                "SMTP_REPLY_TO must be a real inbox in production, not a placeholder "
                "(example.com, .test, .invalid, .localhost)."
            )
        # Launch blocker (#103): the privacy notice needs a grievance contact.
        if self.PRIVACY_CONTACT_EMAIL is None or _is_placeholder_mail_domain(
            self.PRIVACY_CONTACT_EMAIL
        ):
            problems.append(
                "PRIVACY_CONTACT_EMAIL must be set to the grievance contact in production "
                "(an official Ahmedabad University legal / privacy address; interim: the Super "
                "admin), "
                "not empty or a placeholder."
            )
        return problems

    def safe_summary(self) -> dict[str, object]:
        """Return non-secret configuration fields suitable for a single startup log line.

        `SMTP_FROM` is intentionally kept unmasked because it is the public service sender
        address (not personal data or a credential), letting ops verify mail config on startup.
        """
        return {
            "APP_ENV": self.APP_ENV,
            "LOG_LEVEL": self.LOG_LEVEL,
            "DATABASE_URL_SET": True,
            "MIGRATION_DATABASE_URL_SET": self.MIGRATION_DATABASE_URL is not None,
            "GOOGLE_CLIENT_ID": self.GOOGLE_CLIENT_ID,
            "JWT_EXPIRE_MINUTES": self.JWT_EXPIRE_MINUTES,
            "COOKIE_SECURE": self.COOKIE_SECURE,
            "AUTH_TEST_MODE": self.AUTH_TEST_MODE,
            "TEST_CLOCK_OFFSET_SECONDS": self.TEST_CLOCK_OFFSET_SECONDS,
            "SUPER_ADMIN_EMAILS_COUNT": len(self.SUPER_ADMIN_EMAILS),
            "SUPER_ADMIN_PERSONAL_DOMAINS": list(self.SUPER_ADMIN_PERSONAL_DOMAINS),
            "CORS_ORIGINS": list(self.CORS_ORIGINS),
            "ID_CARD_STORAGE_DIR": self.ID_CARD_STORAGE_DIR.as_posix(),
            "SMTP_HOST": self.SMTP_HOST,
            "SMTP_PORT": self.SMTP_PORT,
            "SMTP_AUTH_CONFIGURED": self.SMTP_USERNAME is not None,
            "SMTP_REPLY_TO_SET": self.SMTP_REPLY_TO is not None,
            "SMTP_FROM": self.SMTP_FROM,
            "PRIVACY_CONTACT_EMAIL_SET": self.PRIVACY_CONTACT_EMAIL is not None,
            "SMTP_SECURITY": self.SMTP_SECURITY,
            "GEOFENCE_ENABLED": self.GEOFENCE_ENABLED,
            "GEOFENCE_BUFFER_M": self.GEOFENCE_BUFFER_M,
            "GEOFENCE_MAX_ACCURACY_M": self.GEOFENCE_MAX_ACCURACY_M,
            "EMAIL_MAX_PER_MINUTE": self.EMAIL_MAX_PER_MINUTE,
            "EMAIL_DAILY_LIMIT": self.EMAIL_DAILY_LIMIT,
            "EMAIL_MAX_ATTEMPTS": self.EMAIL_MAX_ATTEMPTS,
            "EMAIL_POLL_INTERVAL_SECONDS": self.EMAIL_POLL_INTERVAL_SECONDS,
            "EMAIL_BATCH_SIZE": self.EMAIL_BATCH_SIZE,
            "EMAIL_BACKOFF_BASE_SECONDS": self.EMAIL_BACKOFF_BASE_SECONDS,
            "EMAIL_BACKOFF_MAX_SECONDS": self.EMAIL_BACKOFF_MAX_SECONDS,
            "EMAIL_QUOTA_PAUSE_SECONDS": self.EMAIL_QUOTA_PAUSE_SECONDS,
            "EMAIL_OUTBOX_RETENTION_DAYS": self.EMAIL_OUTBOX_RETENTION_DAYS,
        }


@lru_cache
def get_config() -> AppConfig:
    """Return a cached AppConfig instance."""
    return AppConfig()
