"""docker-compose.yml gives api and worker every AppConfig variable but the owner URL (#11), and
the same ID card volume (#119)."""

import re
from pathlib import Path

from app.core.config import AppConfig

COMPOSE_FILE = Path(__file__).resolve().parents[3] / "docker-compose.yml"
OWNER_ONLY = {"MIGRATION_DATABASE_URL"}
# Set by Cloud Run itself, never by Compose (#296).
# Set only on Cloud Run: K_SERVICE by the platform, TICK_* by deploy.sh (ADR-016; Compose runs
# the worker process instead of the scheduler wake-up).
CLOUD_RUN_ONLY = {"K_SERVICE", "TICK_AUDIENCE", "TICK_CALLER_EMAIL"}
NEVER_IN_APP_ENV = {
    "MIGRATION_DATABASE_URL",
    "POSTGRES_PASSWORD",
    "DB_OWNER_USER",
    "DB_OWNER_PASSWORD",
    "DB_APP_PASSWORD",
}


def _app_environment(text: str) -> list[str]:
    """Return the variable names listed under the `x-app-environment` anchor."""
    lines = text.splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("x-app-environment:"))
    names: list[str] = []
    for line in lines[start + 1 :]:
        if not line.startswith(" "):
            break
        match = re.fullmatch(r"\s+-\s+([A-Z][A-Z0-9_]*)\s*", line)
        if match:
            names.append(match.group(1))
    return names


def test_api_and_worker_get_app_config_but_no_owner_or_superuser_secret() -> None:
    text = COMPOSE_FILE.read_text(encoding="utf-8")
    names = _app_environment(text)

    assert len(names) == len(set(names))
    assert set(names) == set(AppConfig.model_fields) - OWNER_ONLY - CLOUD_RUN_ONLY
    assert not set(names) & NEVER_IN_APP_ENV
    # Both long-running services use the list above, and no service loads .env wholesale.
    assert text.count("environment: *app-environment") == 2
    assert "env_file" not in text


def test_every_service_runs_with_no_new_privileges() -> None:
    """Security review CFG-3 (#101): a process in any container cannot gain privileges."""
    text = COMPOSE_FILE.read_text(encoding="utf-8")
    services = text.split("\nservices:\n", 1)[1].split("\nvolumes:\n", 1)[0]
    names = re.findall(r"^  ([a-z]+):\s*$", services, flags=re.MULTILINE)

    assert names == ["db", "migrate", "api", "worker", "nginx"]
    assert services.count("      - no-new-privileges:true") == len(names)


def _service_block(text: str, service: str) -> list[str]:
    """The lines of one service under `services:` (two-space indented key to the next one)."""
    lines = text.splitlines()
    start = lines.index(f"  {service}:")
    block: list[str] = []
    for line in lines[start + 1 :]:
        if line.strip() and not line.startswith("    "):
            break
        block.append(line.strip())
    return block


def test_the_worker_mounts_the_id_card_volume_the_api_writes() -> None:
    # The nightly orphan sweep (#119) runs in the worker: without the volume it would scan the
    # image's empty /data/id-cards and never delete anything.
    text = COMPOSE_FILE.read_text(encoding="utf-8")
    mount = f"- id_cards:{AppConfig.model_fields['ID_CARD_STORAGE_DIR'].default.as_posix()}"
    assert mount in _service_block(text, "api")
    assert mount in _service_block(text, "worker")


E2E_COMPOSE_FILE = COMPOSE_FILE.with_name("docker-compose.e2e.yml")


def _code_lines(lines: list[str]) -> list[str]:
    return [line for line in lines if line and not line.startswith("#")]


def _e2e_anchor(text: str) -> list[str]:
    """The stripped lines of the `x-e2e-environment` anchor (up to `services:`)."""
    block = text.split("\nx-e2e-environment:", 1)[1].split("\nservices:\n", 1)[0]
    return _code_lines([line.strip() for line in block.splitlines()])


def _owner_url_lines(text: str, service: str) -> list[str]:
    return [
        line
        for line in _code_lines(_service_block(text, service))
        if "MIGRATION_DATABASE_URL" in line
    ]


def test_the_e2e_override_gives_the_owner_url_to_migrate_and_api_only() -> None:
    # #91: `python -m app.e2e_fixtures reset` truncates tables as the owner role, so the api
    # container gets MIGRATION_DATABASE_URL in the Playwright stack; the worker and nginx never.
    text = E2E_COMPOSE_FILE.read_text(encoding="utf-8")
    services = text.split("\nservices:\n", 1)[1]
    names = re.findall(r"^  ([a-z]+):\s*$", services, flags=re.MULTILINE)

    assert {"api", "worker", "nginx", "mailpit", "migrate"} <= set(names)
    assert _owner_url_lines(text, "api") == ["MIGRATION_DATABASE_URL: *e2e-owner-url"]
    assert _owner_url_lines(text, "migrate")[0].startswith(
        "MIGRATION_DATABASE_URL: &e2e-owner-url "
    )
    for service in set(names) - {"api", "migrate"}:
        assert _owner_url_lines(text, service) == [], service
    assert not any("MIGRATION_DATABASE_URL" in line for line in _e2e_anchor(text))


def test_the_e2e_stack_only_ever_uses_its_own_database() -> None:
    # `reset` empties users and bookings: whatever DATABASE_URL / MIGRATION_DATABASE_URL say in
    # .env (a shared or remote database), the e2e api, worker and migrate use the `db` service
    # of their own Compose project.
    text = E2E_COMPOSE_FILE.read_text(encoding="utf-8")
    urls = [
        line.split(":", 1)[1].strip()
        for line in _e2e_anchor(text) + _owner_url_lines(text, "migrate")
        if line.startswith(("DATABASE_URL:", "MIGRATION_DATABASE_URL:"))
    ]

    assert len(urls) == 2
    for url in urls:
        assert re.search(r"postgresql\+asyncpg://\S+@db:5432/\$\{POSTGRES_DB\}$", url), url


def test_the_e2e_override_turns_on_test_sign_in_only_with_app_env_test() -> None:
    anchor = _e2e_anchor(E2E_COMPOSE_FILE.read_text(encoding="utf-8"))

    assert "APP_ENV: test" in anchor
    assert 'AUTH_TEST_MODE: "true"' in anchor


def test_every_e2e_only_service_runs_with_no_new_privileges() -> None:
    # The base file's services keep theirs (merged); a service only the override defines needs
    # its own (security review CFG-3, #101).
    text = E2E_COMPOSE_FILE.read_text(encoding="utf-8")
    base = COMPOSE_FILE.read_text(encoding="utf-8")
    services = text.split("\nservices:\n", 1)[1]
    for service in re.findall(r"^  ([a-z]+):\s*$", services, flags=re.MULTILINE):
        if f"\n  {service}:\n" in base:
            continue
        assert "- no-new-privileges:true" in _service_block(text, service), service


def test_the_e2e_stack_publishes_its_ports_on_this_machine_only() -> None:
    # AUTH_TEST_MODE signs anyone in as anyone (even a Super admin): nobody else on the network
    # (a CI runner's neighbours, campus Wi-Fi) may reach the e2e nginx or Mailpit.
    text = E2E_COMPOSE_FILE.read_text(encoding="utf-8")

    nginx = _code_lines(_service_block(text, "nginx"))
    assert "ports: !override" in nginx  # replaces the base file's 0.0.0.0 port, not adds to it
    assert '- "127.0.0.1:${NGINX_PORT:-8080}:8080"' in nginx
    assert '- "127.0.0.1:${E2E_MAILPIT_PORT:-8025}:8025"' in _service_block(text, "mailpit")
