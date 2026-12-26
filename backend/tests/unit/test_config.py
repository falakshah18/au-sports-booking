"""Unit tests for typed AppConfig validation, production guardrails, and secret redaction."""

from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from app.core.config import AppConfig, get_config
from tests.conftest import TEST_MIGRATION_URL, make_prod_config, make_test_config


def test_env_example_loads_cleanly_in_development(monkeypatch: pytest.MonkeyPatch) -> None:
    for field_name in AppConfig.model_fields:
        monkeypatch.delenv(field_name, raising=False)

    repo_root = Path(__file__).resolve().parents[3]
    env_example = repo_root / ".env.example"
    assert env_example.is_file()

    cfg = AppConfig(_env_file=env_example)
    assert cfg.APP_ENV == "development"
    assert cfg.COOKIE_SECURE is False
    assert cfg.CORS_ORIGINS == ["http://localhost:5173", "http://localhost:8080"]
    assert cfg.SMTP_HOST == "mailpit"
    assert cfg.SMTP_PORT == 1025
    assert cfg.SMTP_SECURITY == "none"
    assert cfg.SMTP_USERNAME is None
    assert cfg.SMTP_PASSWORD is None


@pytest.mark.parametrize(
    ("raw_level", "expected"),
    [
        ("debug", "DEBUG"),
        (" Info ", "INFO"),
        ("wArNiNg", "WARNING"),
        ("error", "ERROR"),
    ],
)
def test_log_level_is_case_insensitive(raw_level: str, expected: str) -> None:
    cfg = make_test_config(LOG_LEVEL=raw_level)
    assert expected == cfg.LOG_LEVEL


@pytest.mark.parametrize("bad_level", ["critical", "trace", "", "   "])
def test_log_level_rejects_unsupported_values(bad_level: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(LOG_LEVEL=bad_level)

    assert "LOG_LEVEL" in str(exc_info.value)


def test_production_requires_cookie_secure_true() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(COOKIE_SECURE=False)

    assert "COOKIE_SECURE" in str(exc_info.value)


def test_production_rejects_short_jwt_secret() -> None:
    short_secret = "16-byte-secret!!"  # noqa: S105
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(JWT_SECRET=SecretStr(short_secret))

    err = str(exc_info.value)
    assert "JWT_SECRET" in err
    assert short_secret not in err


def test_production_rejects_placeholder_jwt_secret() -> None:
    placeholder = "CHANGE_ME_super_long_placeholder_value_over_32_bytes"
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(JWT_SECRET=SecretStr(placeholder))

    err = str(exc_info.value)
    assert "JWT_SECRET" in err
    assert placeholder not in err


@pytest.mark.parametrize("app_env", ["development", "production"])
def test_short_jwt_secret_is_refused_outside_test(app_env: str) -> None:
    short_secret = "x" * 31
    build = make_prod_config if app_env == "production" else make_test_config
    with pytest.raises(ValidationError) as exc_info:
        build(APP_ENV=app_env, JWT_SECRET=SecretStr(short_secret))

    err = str(exc_info.value)
    assert "JWT_SECRET must be at least 32 characters." in err
    assert short_secret not in err


def test_whitespace_padding_does_not_count_towards_jwt_secret_length() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(APP_ENV="development", JWT_SECRET=SecretStr(f"  {'x' * 30}  "))

    assert "JWT_SECRET" in str(exc_info.value)


def test_jwt_secret_of_32_characters_is_accepted_in_development() -> None:
    cfg = make_test_config(APP_ENV="development", JWT_SECRET=SecretStr("x" * 32))

    assert cfg.JWT_SECRET.get_secret_value() == "x" * 32


def test_short_jwt_secret_is_allowed_in_test_env() -> None:
    cfg = make_test_config(APP_ENV="test", JWT_SECRET=SecretStr("short"))

    assert cfg.APP_ENV == "test"


def test_placeholder_jwt_secret_is_allowed_in_development() -> None:
    placeholder = "CHANGE_ME_dev_jwt_secret_replace_in_production"
    cfg = make_test_config(APP_ENV="development", JWT_SECRET=SecretStr(placeholder))

    assert cfg.JWT_SECRET.get_secret_value() == placeholder


@pytest.mark.parametrize("minutes", [5, 10080, 43200])
def test_jwt_expire_minutes_accepts_values_in_range(minutes: int) -> None:
    cfg = make_test_config(JWT_EXPIRE_MINUTES=minutes)

    assert minutes == cfg.JWT_EXPIRE_MINUTES


@pytest.mark.parametrize("minutes", [-1, 0, 4, 43201])
def test_jwt_expire_minutes_rejects_values_out_of_range(minutes: int) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(JWT_EXPIRE_MINUTES=minutes)

    assert "JWT_EXPIRE_MINUTES" in str(exc_info.value)


def test_jwt_expire_minutes_defaults_to_seven_days() -> None:
    assert make_test_config().JWT_EXPIRE_MINUTES == 10080


def test_production_api_and_worker_run_without_the_owner_url() -> None:
    # Compose never gives api/worker MIGRATION_DATABASE_URL (#11); Alembic requires it instead.
    cfg = make_prod_config(MIGRATION_DATABASE_URL=None)

    assert cfg.MIGRATION_DATABASE_URL is None
    assert cfg.safe_summary()["MIGRATION_DATABASE_URL_SET"] is False


@pytest.mark.parametrize(
    "db_url",
    [
        "postgresql+asyncpg://db:5432/au_sports",
        "postgresql+asyncpg://@db:5432/au_sports",
        "postgresql+asyncpg://au_sports_app:secret1@db:5432/au_sports?user=",
    ],
)
def test_production_without_the_owner_url_still_requires_an_explicit_app_role(
    db_url: str,
) -> None:
    # Without MIGRATION_DATABASE_URL there is nothing to compare against, but an omitted role
    # would still fall back to the OS user or PGUSER.
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(DATABASE_URL=SecretStr(db_url), MIGRATION_DATABASE_URL=None)

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "MIGRATION_DATABASE_URL" not in err
    assert "secret1" not in err


@pytest.mark.parametrize(
    ("db_url", "mig_url"),
    [
        (
            "postgresql+asyncpg://au_sports_owner:secret1@db:5432/au_sports",
            "postgresql+asyncpg://au_sports_owner:secret1@db:5432/au_sports",
        ),
        (
            "postgresql+asyncpg://au_sports_owner:secret1@db:5432/au_sports",
            "postgresql+asyncpg://au_sports_owner:secret2@db:5432/au_sports?ssl=require",
        ),
        (
            "postgresql+asyncpg://au%5Fsports_owner:secret1@db:5432/au_sports",
            "postgresql+asyncpg://au_sports_owner:secret1@db:5432/au_sports",
        ),
        # Mixed omitted-username cases must fail: omitted users fall back to OS/PGUSER defaults.
        (
            "postgresql+asyncpg://db:5432/au_sports",
            "postgresql+asyncpg://au_sports_owner:secret1@db:5432/au_sports",
        ),
        (
            "postgresql+asyncpg://au_sports_app:secret1@db:5432/au_sports",
            "postgresql+asyncpg://db:5432/au_sports",
        ),
        (
            "postgresql+asyncpg://db-a:5432/au_sports",
            "postgresql+asyncpg://db-b:5432/other_db",
        ),
        (
            "postgresql+asyncpg://@db:5432/au_sports",
            "postgresql+asyncpg://au_sports_owner:secret1@db:5432/au_sports",
        ),
        # `?user=` overrides netloc username in SQLAlchemy's asyncpg dialect.
        (
            "postgresql+asyncpg://au_sports_app:secret1@db:5432/au_sports?user=au_sports_owner",
            "postgresql+asyncpg://au_sports_owner:secret2@db:5432/au_sports",
        ),
        (
            "postgresql+asyncpg://db:5432/au_sports?user=au_sports_owner",
            "postgresql+asyncpg://au_sports_owner:secret2@db:5432/au_sports",
        ),
        (
            "postgresql+asyncpg://au_sports_app:secret1@db:5432/au_sports?user=",
            "postgresql+asyncpg://au_sports_owner:secret2@db:5432/au_sports",
        ),
    ],
)
def test_production_rejects_matching_or_ambiguous_db_roles(
    db_url: str,
    mig_url: str,
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(
            DATABASE_URL=SecretStr(db_url),
            MIGRATION_DATABASE_URL=SecretStr(mig_url),
        )

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "MIGRATION_DATABASE_URL" in err
    assert "secret1" not in err
    assert "secret2" not in err
    assert "au_sports_owner" not in err


def test_production_allows_distinct_explicit_query_user_roles() -> None:
    cfg = make_prod_config(
        DATABASE_URL=SecretStr("postgresql+asyncpg://db:5432/au_sports?user=au_sports_app"),
        MIGRATION_DATABASE_URL=SecretStr(
            "postgresql+asyncpg://au_sports_owner:secret2@db:5432/au_sports"
        ),
    )
    assert cfg.APP_ENV == "production"


def test_production_reports_same_db_role_alongside_other_violations() -> None:
    shared_dsn = "postgresql+asyncpg://shared_owner:pw@db:5432/au_sports"
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(
            DATABASE_URL=SecretStr(shared_dsn),
            MIGRATION_DATABASE_URL=SecretStr(shared_dsn),
            COOKIE_SECURE=False,
        )

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "MIGRATION_DATABASE_URL" in err
    assert "COOKIE_SECURE" in err


def test_non_production_allows_equal_database_and_migration_urls() -> None:
    cfg = make_test_config(
        APP_ENV="development",
        DATABASE_URL=SecretStr(TEST_MIGRATION_URL),
        MIGRATION_DATABASE_URL=SecretStr(TEST_MIGRATION_URL),
    )
    assert cfg.DATABASE_URL.get_secret_value() == cfg.MIGRATION_DATABASE_URL.get_secret_value()  # type: ignore[union-attr]


@pytest.mark.parametrize(
    "bad_client_id",
    [
        "",
        "   ",
        ".apps.googleusercontent.com",
        "  .apps.googleusercontent.com  ",
        "not-a-google-id.example.com",
        "bad id.apps.googleusercontent.com",
    ],
)
def test_production_requires_google_client_id(bad_client_id: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(GOOGLE_CLIENT_ID=bad_client_id)

    assert "GOOGLE_CLIENT_ID" in str(exc_info.value)


def test_production_rejects_smtp_security_none() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(SMTP_SECURITY="none")

    assert "SMTP_SECURITY" in str(exc_info.value)


@pytest.mark.parametrize(
    "app_base_url",
    [
        "http://sports.ahduni.edu.in",
        "http://localhost:5173",
        "https://localhost:5173",
        "https://mail.localhost",
        "https://127.0.0.1",
        "https://[::1]",
        "https://user@sports.ahduni.edu.in",
        "https://sports.ahduni.edu.in?redirect=elsewhere",
        "https://sports.ahduni.edu.in:0",
        "not-a-url",
    ],
)
def test_production_rejects_invalid_app_base_url(app_base_url: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(APP_BASE_URL=app_base_url)

    assert "APP_BASE_URL" in str(exc_info.value)


def test_production_accepts_https_app_base_url() -> None:
    cfg = make_prod_config(APP_BASE_URL="https://sports.ahduni.edu.in")

    assert cfg.APP_BASE_URL == "https://sports.ahduni.edu.in"


def test_production_requires_https_cors_origins() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(CORS_ORIGINS="http://sports.ahduni.edu.in")

    assert "CORS_ORIGINS" in str(exc_info.value)


@pytest.mark.parametrize(
    "bad_origins",
    [
        "*",
        "http://localhost:5173,*",
        "http://localhost:5173/",
        "http://localhost:5173/api",
        "ftp://localhost:5173",
        "localhost:5173",
        "http://LOCALHOST:5173",
        "http://localhost:0",
        "http://localhost:99999",
    ],
)
def test_cors_origins_rejects_wildcard_and_malformed_values(bad_origins: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(CORS_ORIGINS=bad_origins)

    assert "CORS_ORIGINS" in str(exc_info.value)


@pytest.mark.parametrize("app_env", ["development", "test", "production"])
@pytest.mark.parametrize("empty", ["", " , ", []], ids=["empty", "only-commas", "empty-list"])
def test_cors_origins_must_not_be_empty_in_any_environment(app_env: str, empty: object) -> None:
    # The Origin check on mutations uses this list: empty would refuse every write.
    make_config = make_prod_config if app_env == "production" else make_test_config
    with pytest.raises(ValidationError) as exc_info:
        make_config(APP_ENV=app_env, CORS_ORIGINS=empty)

    assert "CORS_ORIGINS must list at least one origin." in str(exc_info.value)


def test_production_reports_every_violation_at_once() -> None:
    weak_secret = "short"  # noqa: S105
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(
            GOOGLE_CLIENT_ID="",
            JWT_SECRET=SecretStr(weak_secret),
            COOKIE_SECURE=False,
            APP_BASE_URL="http://localhost:5173",
            CORS_ORIGINS="http://sports.ahduni.edu.in",
            SMTP_SECURITY="none",
        )

    err = str(exc_info.value)
    for name in (
        "GOOGLE_CLIENT_ID",
        "JWT_SECRET",
        "COOKIE_SECURE",
        "APP_BASE_URL",
        "CORS_ORIGINS",
        "SMTP_SECURITY",
    ):
        assert name in err
    assert weak_secret not in err
    assert "sports.ahduni.edu.in" not in err


def test_values_are_parsed_from_real_environment_strings(monkeypatch: pytest.MonkeyPatch) -> None:
    for field_name in AppConfig.model_fields:
        monkeypatch.delenv(field_name, raising=False)
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://app:pw@db:5432/au_sports")
    monkeypatch.setenv("JWT_SECRET", "dev-secret-that-is-at-least-32-characters")
    monkeypatch.setenv("COOKIE_SECURE", "true")
    monkeypatch.setenv("JWT_EXPIRE_MINUTES", "60")
    monkeypatch.setenv("LOG_LEVEL", "debug")
    monkeypatch.setenv("SUPER_ADMIN_EMAILS", " Boss@AhdUni.edu.in , second@ahduni.edu.in ")
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:5173, https://sports.ahduni.edu.in")
    monkeypatch.setenv("SMTP_USERNAME", "")
    monkeypatch.setenv("SMTP_PASSWORD", "")

    cfg = AppConfig(_env_file=None)

    assert cfg.COOKIE_SECURE is True
    assert cfg.JWT_EXPIRE_MINUTES == 60
    assert cfg.LOG_LEVEL == "DEBUG"
    assert cfg.SUPER_ADMIN_EMAILS == ["boss@ahduni.edu.in", "second@ahduni.edu.in"]
    assert cfg.CORS_ORIGINS == ["http://localhost:5173", "https://sports.ahduni.edu.in"]
    assert cfg.SMTP_USERNAME is None
    assert cfg.SMTP_PASSWORD is None


def test_missing_required_variables_are_named(monkeypatch: pytest.MonkeyPatch) -> None:
    for field_name in AppConfig.model_fields:
        monkeypatch.delenv(field_name, raising=False)

    with pytest.raises(ValidationError) as exc_info:
        AppConfig(_env_file=None)

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "JWT_SECRET" in err


def test_super_admin_emails_normalizes_valid_au_address() -> None:
    cfg = make_test_config(SUPER_ADMIN_EMAILS=" Boss@AhdUni.edu.in ")
    assert cfg.SUPER_ADMIN_EMAILS == ["boss@ahduni.edu.in"]


def test_super_admin_emails_rejects_other_domains_and_names_variable() -> None:
    """Only @ahduni.edu.in, and personal @gmail.com (Super admin only, ADR-017)."""
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SUPER_ADMIN_EMAILS=" Boss@AhdUni.edu.in ,x@yahoo.com")

    err = str(exc_info.value)
    assert "SUPER_ADMIN_EMAILS" in err
    assert "x@yahoo.com" not in err


def test_super_admin_emails_accepts_a_personal_gmail_address() -> None:
    cfg = make_test_config(SUPER_ADMIN_EMAILS=" Boss@AhdUni.edu.in , Owner.Personal@GMAIL.com ")
    assert cfg.SUPER_ADMIN_EMAILS == ["boss@ahduni.edu.in", "owner.personal@gmail.com"]


def test_database_url_requires_asyncpg_scheme_without_leaking_secret() -> None:
    bad_dsn = "postgresql://user:super_secret_db_pw@localhost:5432/au_sports"
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(DATABASE_URL=SecretStr(bad_dsn))

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "super_secret_db_pw" not in err


@pytest.mark.parametrize(
    "bad_port_dsn",
    [
        "postgresql+asyncpg://user:super_secret_db_pw@localhost:notaport/au_sports",
        "postgresql+asyncpg://user:super_secret_db_pw@localhost:0/au_sports",
    ],
)
def test_database_url_rejects_invalid_port_without_leaking_secret(bad_port_dsn: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(DATABASE_URL=SecretStr(bad_port_dsn))

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "super_secret_db_pw" not in err


def test_id_card_storage_dir_requires_absolute_path() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(ID_CARD_STORAGE_DIR=Path("relative/id-cards"))

    assert "ID_CARD_STORAGE_DIR" in str(exc_info.value)


def test_smtp_credentials_must_be_both_or_neither() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(
            SMTP_USERNAME="mailer@ahduni.edu.in", SMTP_SECURITY="starttls", SMTP_PASSWORD=None
        )
    assert "SMTP_USERNAME" in str(exc_info.value)

    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SMTP_USERNAME=None, SMTP_PASSWORD=SecretStr("smtp-secret"))
    assert "SMTP_PASSWORD" in str(exc_info.value)


def test_smtp_from_rejects_invalid_address_and_header_injection() -> None:
    with pytest.raises(ValidationError):
        make_test_config(SMTP_FROM="not-an-email")

    with pytest.raises(ValidationError):
        make_test_config(SMTP_FROM="AU Sports <sports@ahduni.edu.in>\r\nBcc: evil@example.com")


def test_repr_model_dump_and_safe_summary_never_reveal_secrets() -> None:
    db_secret = "ultra-secret-db-password-9876"  # noqa: S105
    mig_secret = "ultra-secret-mig-password-5432"  # noqa: S105
    jwt_secret = "ultra-secret-jwt-key-1234567890-abcdef123456"  # noqa: S105
    smtp_secret = "ultra-secret-smtp-password-1111"  # noqa: S105

    cfg = make_prod_config(
        DATABASE_URL=SecretStr(f"postgresql+asyncpg://app:{db_secret}@db:5432/au_sports"),
        MIGRATION_DATABASE_URL=SecretStr(
            f"postgresql+asyncpg://owner:{mig_secret}@db:5432/au_sports"
        ),
        JWT_SECRET=SecretStr(jwt_secret),
        SMTP_USERNAME="sports-noreply@ahduni.edu.in",
        SMTP_PASSWORD=SecretStr(smtp_secret),
    )

    rendered = " ".join(
        [
            repr(cfg),
            str(cfg),
            repr(cfg.model_dump()),
            cfg.model_dump_json(),
            repr(cfg.safe_summary()),
        ]
    )

    for secret in (db_secret, mig_secret, jwt_secret, smtp_secret):
        assert secret not in rendered

    summary = cfg.safe_summary()
    assert summary["APP_ENV"] == "production"
    assert summary["COOKIE_SECURE"] is True
    assert summary["SMTP_AUTH_CONFIGURED"] is True
    assert summary["SMTP_FROM"] == cfg.SMTP_FROM
    assert "DATABASE_URL" not in summary
    assert "MIGRATION_DATABASE_URL" not in summary
    assert "JWT_SECRET" not in summary
    assert "SMTP_PASSWORD" not in summary


def test_smtp_reply_to_is_optional_and_validated() -> None:
    assert make_test_config().SMTP_REPLY_TO is None
    assert make_test_config(SMTP_REPLY_TO="  ").SMTP_REPLY_TO is None
    assert (
        make_test_config(SMTP_REPLY_TO="office@example.test").SMTP_REPLY_TO == "office@example.test"
    )
    with pytest.raises(ValidationError):
        make_test_config(SMTP_REPLY_TO="not-an-email")


def test_smtp_credentials_are_refused_without_tls() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(
            SMTP_USERNAME="sender@example.test",
            SMTP_PASSWORD=SecretStr("pw"),
            SMTP_SECURITY="none",
        )
    assert "SMTP_SECURITY" in str(exc_info.value)


# --- Attacks: unsafe or confusing values are refused, and errors never echo them -------------


def _env_config(monkeypatch: pytest.MonkeyPatch, **env: str) -> AppConfig:
    """Build AppConfig from real environment strings only (no .env files)."""
    for field_name in AppConfig.model_fields:
        monkeypatch.delenv(field_name, raising=False)
    base = {
        "DATABASE_URL": "postgresql+asyncpg://app:pw-1234@db:5432/au_sports",
        "JWT_SECRET": "dev-secret-that-is-at-least-32-characters",
    }
    for name, value in {**base, **env}.items():
        monkeypatch.setenv(name, value)
    return AppConfig(_env_file=None)


@pytest.mark.parametrize("app_env", ["Production", "PRODUCTION", " production", "prod", "staging"])
def test_an_app_env_that_is_not_exactly_one_of_the_three_is_refused(
    monkeypatch: pytest.MonkeyPatch, app_env: str
) -> None:
    # Fail closed: a near-miss of "production" must not quietly start with development rules.
    with pytest.raises(ValidationError) as exc_info:
        _env_config(monkeypatch, APP_ENV=app_env)

    assert "APP_ENV" in str(exc_info.value)


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("JWT_EXPIRE_MINUTES", "60.5"),
        ("JWT_EXPIRE_MINUTES", "1e3"),
        ("JWT_EXPIRE_MINUTES", "0x10"),
        ("JWT_EXPIRE_MINUTES", ""),
        ("JWT_EXPIRE_MINUTES", "true"),
        ("JWT_EXPIRE_MINUTES", "4"),
        ("JWT_EXPIRE_MINUTES", "43201"),
        ("COOKIE_SECURE", "maybe"),
        ("COOKIE_SECURE", "2"),
        ("SMTP_PORT", "0"),
        ("SMTP_PORT", "65536"),
        ("SMTP_PORT", "-25"),
        ("EMAIL_MAX_PER_MINUTE", "0"),
        ("EMAIL_DAILY_LIMIT", "-1"),
        ("EMAIL_MAX_ATTEMPTS", "1.5"),
        ("SMTP_SECURITY", "TLS"),
        ("LOG_LEVEL", "CRITICAL"),
    ],
)
def test_type_confused_environment_values_are_refused_and_named_without_the_value(
    monkeypatch: pytest.MonkeyPatch, name: str, value: str
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        _env_config(monkeypatch, **{name: value})

    err = str(exc_info.value)
    assert name in err
    assert "pw-1234" not in err
    assert "input_value" not in err


@pytest.mark.parametrize(
    "bad_origin",
    [
        "http://user@localhost:5173",
        "http://user:pw@localhost:5173",
        "http://localhost:5173?x=1",
        "http://localhost:5173#top",
        "http://",
        "http:localhost:5173",
        "http:///localhost:5173",
        "javascript://localhost:5173",
        "null",
        "http://[::A]:5173",
        "https://Sports.ahduni.edu.in",
        "http://localhost:5173/ ",
        "http://localhost:-1",
        "http://*.ahduni.edu.in",
    ],
)
def test_cors_origin_attacks_are_refused(bad_origin: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(CORS_ORIGINS=bad_origin)

    assert "CORS_ORIGINS" in str(exc_info.value)


def test_cors_origins_are_trimmed_and_accept_ipv6_hosts() -> None:
    cfg = make_test_config(CORS_ORIGINS=" http://[::1]:5173 ,, https://sports.ahduni.edu.in ")

    assert cfg.CORS_ORIGINS == ["http://[::1]:5173", "https://sports.ahduni.edu.in"]


@pytest.mark.parametrize("origin", ["https://sports.ahduni.edu.in:443", "http://localhost:80"])
def test_cors_origin_with_a_default_port_is_refused(origin: str) -> None:
    with pytest.raises(ValidationError):
        make_test_config(CORS_ORIGINS=origin)


@pytest.mark.parametrize(
    "bad_email",
    [
        "boss@ahduni.edu.in.evil.example",
        "boss@evilahduni.edu.in",
        "boss@sub.ahduni.edu.in.",
        "boss@b@ahduni.edu.in",
        "@ahduni.edu.in",
        "boss@ahduni.edu.in\x00",
        "bo ss@ahduni.edu.in",
        "boss\n@ahduni.edu.in",
        "boss@ahduni..edu.in",
        "BOSS@AHDUNİ.EDU.IN",  # dotted capital I lower-cases to "i" plus a combining dot
        "boss@ahduni.edu.in;evil@example.com",
        # Personal accounts: gmail.com exactly (ADR-017), nothing that only looks like it.
        "boss@gmail.com.evil.example",
        "boss@sub.gmail.com",
        "boss@evilgmail.com",
        "boss@googlemail.com",
        "boss@gmail.co",
        "boss@b@gmail.com",
        "@gmail.com",
        "bo\u200bss@gmail.com",
        "\u212aevin@gmail.com",  # Kelvin sign: lower-cases to "k"
        "boss@gmail.com;evil@example.com",
    ],
)
def test_super_admin_email_lookalikes_are_refused_without_echo(bad_email: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SUPER_ADMIN_EMAILS=bad_email)

    err = str(exc_info.value)
    assert "SUPER_ADMIN_EMAILS" in err
    assert "evil" not in err


def test_super_admin_emails_accept_a_list_and_none_and_drop_duplicates() -> None:
    from_list = make_test_config(SUPER_ADMIN_EMAILS=["Boss@ahduni.edu.in", " boss@AHDUNI.edu.in"])
    from_none = make_test_config(SUPER_ADMIN_EMAILS=None)

    assert from_list.SUPER_ADMIN_EMAILS == ["boss@ahduni.edu.in"]
    assert from_none.SUPER_ADMIN_EMAILS == []


def test_a_non_list_super_admin_value_is_refused() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SUPER_ADMIN_EMAILS=42)

    assert "SUPER_ADMIN_EMAILS" in str(exc_info.value)


@pytest.mark.parametrize(
    "bad_dsn",
    [
        "postgresql+asyncpg://user:pw-1234@/au_sports",
        "postgresql+asyncpg://user:pw-1234@db:5432",
        "postgresql+asyncpg://user:pw-1234@db:5432/",
        "postgresql+psycopg://user:pw-1234@db:5432/au_sports",
        "  ",
    ],
)
def test_database_url_without_host_or_database_is_refused_without_the_password(
    bad_dsn: str,
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(DATABASE_URL=SecretStr(bad_dsn))

    err = str(exc_info.value)
    assert "DATABASE_URL" in err
    assert "pw-1234" not in err


def test_database_url_surrounding_whitespace_is_stripped() -> None:
    cfg = make_test_config(DATABASE_URL=SecretStr("  postgresql+asyncpg://a:b@db:5432/x \n"))

    assert cfg.DATABASE_URL.get_secret_value() == "postgresql+asyncpg://a:b@db:5432/x"


@pytest.mark.parametrize("blank", ["", "   ", "\t\n"])
def test_a_blank_jwt_secret_is_refused_even_in_test(blank: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(JWT_SECRET=SecretStr(blank))

    assert "JWT_SECRET must not be empty." in str(exc_info.value)


def test_blank_optional_secrets_become_none() -> None:
    cfg = make_test_config(MIGRATION_DATABASE_URL=SecretStr("  "), SMTP_PASSWORD=SecretStr(""))

    assert cfg.MIGRATION_DATABASE_URL is None
    assert cfg.SMTP_PASSWORD is None


@pytest.mark.parametrize(
    "placeholder",
    ["Change-Me-0123456789abcdef0123456789", "xx-REPLACE_ME-0123456789abcdef0123", "ChangeMe" * 5],
)
def test_production_placeholder_check_ignores_case_and_never_echoes_the_secret(
    placeholder: str,
) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(JWT_SECRET=SecretStr(placeholder))

    err = str(exc_info.value)
    assert "placeholder" in err
    assert placeholder not in err


@pytest.mark.parametrize(
    "smtp_from",
    [
        "AU Sports <sports@ahduni.edu.in>\nBcc: evil@example.com",
        "AU Sports <sports@ahduni.edu.in>\rBcc: evil@example.com",
        "<>",
        "AU Sports <sports at ahduni.edu.in>",
        "sports@localhost",
    ],
)
def test_smtp_from_attacks_are_refused(smtp_from: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(SMTP_FROM=smtp_from)

    assert "SMTP_FROM" in str(exc_info.value)


# --- SMTP_FROM / SMTP_REPLY_TO: one rule for both headers (#154, #231) -----------------------
# Each value below used to pass the start-up check and then fail on every email (the message
# could not be built, or the server refused a non-ASCII sender), or go out malformed. The app
# must refuse to start instead, naming the variable.

_HEADER_ATTACKS = [
    pytest.param("AU Sports\u2028 <team@example.test>", id="unicode-line-separator"),
    pytest.param("AU Sports\u2029 <team@example.test>", id="unicode-paragraph-separator"),
    pytest.param("AU Sports\x85 <team@example.test>", id="next-line-NEL"),
    pytest.param("AU Sports\x0b <team@example.test>", id="vertical-tab"),
    pytest.param("AU Sports\x0c <team@example.test>", id="form-feed"),
    pytest.param("AU Sports\x1c <team@example.test>", id="file-separator"),
    pytest.param("AU Sports\x00 <team@example.test>", id="NUL"),
    pytest.param("AU Sports\x7f <team@example.test>", id="DEL"),
    pytest.param("AU Sports\t<team@example.test>", id="tab"),
    pytest.param("\u202eAU Sports <team@example.test>", id="direction-override"),
    pytest.param("AU \u2066Sports\u2069 <team@example.test>", id="direction-isolate"),
    pytest.param("AU Sports \udc80 <team@example.test>", id="lone-surrogate"),
    pytest.param("AU Sports: Booking <team@example.test>", id="unquoted-colon-is-a-group"),
    pytest.param("Team: team@example.test;", id="group-syntax"),
    pytest.param("AU Sports <team@example.test", id="unclosed-angle-bracket"),
    pytest.param("AU Sports, Booking <team@example.test>", id="unquoted-comma-two-names"),
    pytest.param("team@example.test, other@example.test", id="two-addresses"),
    pytest.param("AU Sports <team@example.test> trailing", id="trailing-text"),
    pytest.param("AU Sports <team@example.test>,", id="trailing-comma"),
    pytest.param("AU <ñoreply@example.test>", id="non-ascii-local-part"),
    pytest.param("AU <team@exämple.test>", id="non-ascii-domain"),
    pytest.param("AU <team@[127.0.0.1]>", id="domain-literal"),
    # RFC 5321: a local part of at most 64 octets, a path of at most 256 (254 for the address);
    # a longer sender is refused by the server on every email.
    pytest.param(f"AU <{'a' * 65}@example.test>", id="local-part-over-64"),
    pytest.param(f"AU <a@{'b' * 62}.{'c' * 62}.{'d' * 62}.{'e' * 62}.test>", id="address-over-254"),
    pytest.param("", id="empty"),
    pytest.param("   ", id="blank"),
]


@pytest.mark.parametrize("field", ["SMTP_FROM", "SMTP_REPLY_TO"])
@pytest.mark.parametrize("value", _HEADER_ATTACKS)
def test_sender_headers_every_email_would_fail_on_are_refused_at_start_up(
    field: str, value: str
) -> None:
    if field == "SMTP_REPLY_TO" and not value.strip():
        # An empty reply-to means "none" (F6 footer: "Please don't reply"), not an error.
        assert make_test_config(SMTP_REPLY_TO=value).SMTP_REPLY_TO is None
        return
    with pytest.raises(ValidationError) as exc_info:
        make_test_config(**{field: value})

    assert field in str(exc_info.value)


_GOOD_SENDERS = [
    ("AU Sports Booking <team@example.test>", "AU Sports Booking", "team@example.test"),
    ('"AU Sports, Booking" <team@example.test>', "AU Sports, Booking", "team@example.test"),
    ('"Sports: Booking" <team@example.test>', "Sports: Booking", "team@example.test"),
    # Devanagari and Gujarati display names (the Gujarati one has a zero-width joiner).
    (
        "AU स्पोर्ट्स <team@example.test>",
        "AU स्पोर्ट्स",
        "team@example.test",
    ),
    (
        "સ્\u200dપોર્ટ્સ <team@example.test>",
        "સ્\u200dપોર્ટ્સ",
        "team@example.test",
    ),
    ("<team@example.test>", "", "team@example.test"),
    ("team@example.test", "", "team@example.test"),
    (f"{'a' * 64}@example.test", "", f"{'a' * 64}@example.test"),
    ("  AU Sports Booking <team@example.test>  ", "AU Sports Booking", "team@example.test"),
]


@pytest.mark.parametrize("field", ["SMTP_FROM", "SMTP_REPLY_TO"])
@pytest.mark.parametrize(("value", "name", "address"), _GOOD_SENDERS)
def test_every_sender_header_the_config_accepts_builds_one_mailbox(
    field: str, value: str, name: str, address: str
) -> None:
    from app.services.email.render import RenderedEmail
    from app.services.email.smtp import SmtpSettings, build_message

    cfg = make_test_config(**{field: value})
    message = build_message(
        SmtpSettings.from_config(cfg), "student@example.test", RenderedEmail("Subject", "Body")
    )
    header = message["From" if field == "SMTP_FROM" else "Reply-To"]
    (mailbox,) = header.addresses
    assert (mailbox.display_name, mailbox.addr_spec) == (name, address)
    assert header.defects == ()


def test_the_smtp_from_default_is_a_neutral_reserved_placeholder() -> None:
    default = AppConfig.model_fields["SMTP_FROM"].default
    # The owner decided on 22 Dec 2026 that the name is always "Ahmedabad University", never "AU".
    assert default == "Ahmedabad University Sports Booking <noreply@example.com>"
    assert default == make_test_config().SMTP_FROM
    assert "ahduni" not in default.lower()


@pytest.mark.parametrize(
    "smtp_from",
    [
        AppConfig.model_fields["SMTP_FROM"].default,
        "AU Sports Booking <NoReply@Example.COM>",
        "team@example.net",
        "team@example.org",
        "team@mail.example.com",
        "team@sports.example",
        "team@mailer.test",
        "team@nowhere.invalid",
        "team@box.localhost",
    ],
)
def test_production_refuses_a_placeholder_sender(smtp_from: str) -> None:
    # A deployment that forgets SMTP_FROM must not start and send every email from a placeholder.
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(SMTP_FROM=smtp_from)

    assert "SMTP_FROM" in str(exc_info.value)
    assert "placeholder" in str(exc_info.value)


def test_production_refuses_a_placeholder_reply_to_but_allows_none() -> None:
    assert make_prod_config(SMTP_REPLY_TO=None).SMTP_REPLY_TO is None
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(SMTP_REPLY_TO="office@example.com")
    assert "SMTP_REPLY_TO" in str(exc_info.value)


@pytest.mark.parametrize(
    "smtp_from",
    [
        "AU Sports Booking <au.sports.booking@gmail.com>",
        "AU Sports Booking <sports.office@ahduni.edu.in>",
        # Lookalikes of the reserved names are real domains and must not be refused.
        "team@example.com.au",
        "team@notexample.com",
        "team@testing.in",
    ],
)
def test_production_accepts_a_real_sending_mailbox(smtp_from: str) -> None:
    assert smtp_from == make_prod_config(SMTP_FROM=smtp_from).SMTP_FROM


def test_env_example_and_security_doc_agree_with_the_sender_defaults(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # #154 acceptance: "defaults and docs agree" for the sender and the daily limit.
    for field_name in AppConfig.model_fields:
        monkeypatch.delenv(field_name, raising=False)
    repo_root = Path(__file__).resolve().parents[3]
    cfg = AppConfig(_env_file=repo_root / ".env.example")
    smtp_from_default = AppConfig.model_fields["SMTP_FROM"].default
    daily_default = AppConfig.model_fields["EMAIL_DAILY_LIMIT"].default
    assert smtp_from_default == cfg.SMTP_FROM
    assert cfg.EMAIL_DAILY_LIMIT == daily_default == 400
    assert cfg.SMTP_REPLY_TO is None  # F6: unset until the sports office gives an inbox it reads

    security = (repo_root / "docs" / "04-engineering" / "security.md").read_text(encoding="utf-8")
    assert f"| `SMTP_FROM` | `str` (default `{smtp_from_default}`)" in security
    assert f"| `EMAIL_DAILY_LIMIT` | `int` (default `{daily_default}`)" in security
    # Main names the login SMTP_USERNAME (#145); the old SMTP_USER name must not come back.
    for doc in (repo_root / ".env.example", repo_root / "docs" / "04-engineering" / "security.md"):
        text = doc.read_text(encoding="utf-8")
        assert "SMTP_USER=" not in text
        assert "`SMTP_USER`" not in text


def test_get_config_is_cached_and_read_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for field_name in AppConfig.model_fields:
        monkeypatch.delenv(field_name, raising=False)
    monkeypatch.chdir(Path(__file__).parent)  # no .env files here
    monkeypatch.setenv("DATABASE_URL", "postgresql+asyncpg://app:pw@db:5432/au_sports")
    monkeypatch.setenv("JWT_SECRET", "dev-secret-that-is-at-least-32-characters")

    first = get_config()

    assert get_config() is first
    assert first.APP_ENV == "development"


@pytest.mark.parametrize("app_env", ["development", "test"])
def test_auth_test_mode_is_allowed_in_development_and_test(app_env: str) -> None:
    assert make_test_config(APP_ENV=app_env, AUTH_TEST_MODE=True).AUTH_TEST_MODE is True


def test_auth_test_mode_defaults_to_false() -> None:
    assert make_test_config().AUTH_TEST_MODE is False


def test_auth_test_mode_with_production_fails_at_start_up() -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(AUTH_TEST_MODE=True)

    assert "AUTH_TEST_MODE" in str(exc_info.value)


@pytest.mark.parametrize("value", [True, "true", "TRUE", "1", "yes", "on"])
def test_auth_test_mode_is_refused_in_production_however_it_is_spelled(value: object) -> None:
    with pytest.raises(ValidationError, match="AUTH_TEST_MODE"):
        make_prod_config(AUTH_TEST_MODE=value)


@pytest.mark.parametrize(
    "app_env", ["Production", "PRODUCTION", " production", "production ", "prod", "staging", ""]
)
def test_auth_test_mode_cannot_slip_through_an_odd_app_env(app_env: str) -> None:
    # APP_ENV is case-sensitive and closed: none of these is development or test.
    with pytest.raises(ValidationError):
        make_test_config(APP_ENV=app_env, AUTH_TEST_MODE=True)


@pytest.mark.parametrize("value", [False, "false", "0", "no", "off"])
def test_auth_test_mode_off_is_fine_in_production(value: object) -> None:
    assert make_prod_config(AUTH_TEST_MODE=value).AUTH_TEST_MODE is False


def test_auth_test_mode_from_the_environment_in_production_fails_at_start_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prod = make_prod_config()
    for name, value in {
        "APP_ENV": "production",
        "AUTH_TEST_MODE": "true",
        "DATABASE_URL": prod.DATABASE_URL.get_secret_value(),
        "JWT_SECRET": prod.JWT_SECRET.get_secret_value(),
        "GOOGLE_CLIENT_ID": prod.GOOGLE_CLIENT_ID,
        "COOKIE_SECURE": "true",
        "APP_BASE_URL": prod.APP_BASE_URL,
        "CORS_ORIGINS": ",".join(prod.CORS_ORIGINS),
    }.items():
        monkeypatch.setenv(name, value)

    with pytest.raises(ValidationError, match="AUTH_TEST_MODE"):
        AppConfig(_env_file=None)


def test_safe_summary_shows_whether_auth_test_mode_is_on() -> None:
    assert make_test_config(AUTH_TEST_MODE=True).safe_summary()["AUTH_TEST_MODE"] is True
    assert make_test_config().safe_summary()["AUTH_TEST_MODE"] is False


def test_production_requires_the_privacy_contact_email() -> None:
    """Production refuses to start without the privacy notice's grievance contact (#103)."""
    for bad in (None, "", "   ", "privacy@example.com"):
        with pytest.raises(ValidationError) as exc_info:
            make_prod_config(PRIVACY_CONTACT_EMAIL=bad)
        assert "PRIVACY_CONTACT_EMAIL" in str(exc_info.value)
    cfg = make_prod_config(PRIVACY_CONTACT_EMAIL="  privacy-office@ahduni.edu.in ")
    assert cfg.PRIVACY_CONTACT_EMAIL == "privacy-office@ahduni.edu.in"


def test_privacy_contact_email_is_optional_outside_production_but_must_be_an_address() -> None:
    assert make_test_config().PRIVACY_CONTACT_EMAIL is None
    assert make_test_config(PRIVACY_CONTACT_EMAIL="  ").PRIVACY_CONTACT_EMAIL is None
    with pytest.raises(ValidationError):
        make_test_config(PRIVACY_CONTACT_EMAIL="not-an-email")


# --- The rate limits cannot be switched off in production (H-04, 25 Dec 2026) -----------------


def test_production_refuses_to_start_with_the_rate_limits_off() -> None:
    with pytest.raises(ValidationError, match="RATE_LIMIT_ENABLED must be true in production"):
        make_prod_config(RATE_LIMIT_ENABLED=False)


@pytest.mark.parametrize("value", [False, "false", "FALSE", "0", "no", "off"])
def test_rate_limits_off_is_refused_in_production_however_it_is_spelled(value: object) -> None:
    with pytest.raises(ValidationError, match="RATE_LIMIT_ENABLED"):
        make_prod_config(RATE_LIMIT_ENABLED=value)


def test_rate_limits_off_from_the_environment_in_production_fails_at_start_up(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    prod = make_prod_config()
    for name, value in {
        "APP_ENV": "production",
        "RATE_LIMIT_ENABLED": "false",
        "DATABASE_URL": prod.DATABASE_URL.get_secret_value(),
        "JWT_SECRET": prod.JWT_SECRET.get_secret_value(),
        "GOOGLE_CLIENT_ID": prod.GOOGLE_CLIENT_ID,
        "COOKIE_SECURE": "true",
        "APP_BASE_URL": prod.APP_BASE_URL,
        "CORS_ORIGINS": ",".join(prod.CORS_ORIGINS),
        "SMTP_FROM": prod.SMTP_FROM,
        "PRIVACY_CONTACT_EMAIL": str(prod.PRIVACY_CONTACT_EMAIL),
    }.items():
        monkeypatch.setenv(name, value)

    with pytest.raises(ValidationError, match="RATE_LIMIT_ENABLED"):
        AppConfig(_env_file=None)


def test_production_starts_with_the_rate_limits_on() -> None:
    assert make_prod_config().RATE_LIMIT_ENABLED is True
    assert make_prod_config(RATE_LIMIT_ENABLED=True).RATE_LIMIT_ENABLED is True


@pytest.mark.parametrize("app_env", ["development", "test"])
def test_load_tests_may_still_switch_the_rate_limits_off_outside_production(app_env: str) -> None:
    assert make_test_config(APP_ENV=app_env, RATE_LIMIT_ENABLED=False).RATE_LIMIT_ENABLED is False
