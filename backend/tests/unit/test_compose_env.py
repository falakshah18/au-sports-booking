"""docker-compose.yml gives api and worker every AppConfig variable but the owner URL (#11), and
the same ID card volume (#119)."""

import re
from pathlib import Path

from app.core.config import AppConfig

COMPOSE_FILE = Path(__file__).resolve().parents[3] / "docker-compose.yml"
OWNER_ONLY = {"MIGRATION_DATABASE_URL"}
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
    assert set(names) == set(AppConfig.model_fields) - OWNER_ONLY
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
