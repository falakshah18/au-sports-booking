"""The api image caps glibc's malloc arenas, and the docs name the upload slots (26 Dec 2026).

Repeated ID photo uploads made the api's resident memory climb from 139 to 369 MiB and then level
off, while spool files and open descriptors went back to 0: not a leak, but glibc keeping a malloc
arena per busy thread (up to 8 per CPU) and their freed memory with it. With ``MALLOC_ARENA_MAX=2``
it stayed near 275 MiB (measured in the backend test container). The image's final stage is what
Cloud Build and Compose run (no ``--target``), so that is the stage that must set it. Every test
here failed before its fix.
"""

import re
import shlex
from pathlib import Path

import pytest

from app.api.v1 import me

REPO = Path(__file__).resolve().parents[3]
DOCKERFILE = REPO / "backend" / "Dockerfile"


def _instructions(text: str) -> list[tuple[str, str]]:
    """(INSTRUCTION, arguments) per instruction: comment lines dropped, continuations joined."""
    found: list[tuple[str, str]] = []
    pending = ""
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        pending += stripped
        if pending.endswith("\\"):
            pending = pending[:-1] + " "
            continue
        keyword, _, args = pending.partition(" ")
        found.append((keyword.upper(), args.strip()))
        pending = ""
    return found


def _final_stage(text: str) -> tuple[str, dict[str, str]]:
    """The last stage's name and the environment its ENV instructions set."""
    name, env = "", dict[str, str]()
    for keyword, args in _instructions(text):
        if keyword == "FROM":
            words = args.split()
            name = words[-1] if len(words) >= 3 and words[-2].upper() == "AS" else ""
            env = {}
        elif keyword == "ENV":
            tokens = shlex.split(args)
            if "=" not in tokens[0]:  # the legacy `ENV KEY value` form
                env[tokens[0]] = " ".join(tokens[1:])
                continue
            for token in tokens:
                key, _, value = token.partition("=")
                env[key] = value
    return name, env


def test_the_runtime_image_keeps_two_malloc_arenas() -> None:
    name, env = _final_stage(DOCKERFILE.read_text(encoding="utf-8"))
    assert name == "runtime"
    assert env.get("MALLOC_ARENA_MAX") == "2"
    # The ENV that was already there is kept.
    assert env["TZ"] == "Asia/Kolkata"
    assert env["PYTHONUNBUFFERED"] == "1"


@pytest.mark.parametrize(
    ("dockerfile", "expected"),
    [
        # Only in a comment, or only in the builder stage: not set where the api runs.
        ("FROM a AS runtime\n# ENV MALLOC_ARENA_MAX=2\nUSER app\n", None),
        ("FROM a AS builder\nENV MALLOC_ARENA_MAX=2\nFROM b AS runtime\nUSER app\n", None),
        # A later ENV wins, in either form, and inside a continued instruction.
        ("FROM a AS runtime\nENV MALLOC_ARENA_MAX=2\nENV MALLOC_ARENA_MAX=8\n", "8"),
        ("FROM a AS runtime\nENV MALLOC_ARENA_MAX 2\n", "2"),
        ("FROM a AS runtime\nENV TZ=x \\\n    MALLOC_ARENA_MAX=2\n", "2"),
    ],
)
def test_the_check_reads_only_what_the_final_stage_sets(
    dockerfile: str, expected: str | None
) -> None:
    assert _final_stage(dockerfile)[1].get("MALLOC_ARENA_MAX") == expected


def test_no_deploy_file_sets_a_different_arena_cap() -> None:
    # Cloud Run's --set-env-vars and Compose's environment override the image's ENV.
    files = [*REPO.glob("docker-compose*.yml"), *(REPO / "deploy" / "gcp").glob("*")]
    for path in files:
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8")
        for value in re.findall(r"MALLOC_ARENA_MAX\s*[=:]\s*\"?(\w*)", text):
            assert value == "2", path


def test_the_handover_says_why_the_image_sets_it() -> None:
    backend = (REPO / "handover" / "code-reference" / "backend.md").read_text(encoding="utf-8")
    row = next(line for line in backend.splitlines() if line.startswith("| `Dockerfile` |"))
    assert "`MALLOC_ARENA_MAX=2`" in row


def test_the_docs_name_the_upload_slots_among_the_onboarding_refusals() -> None:
    slots = f"{me.MAX_UPLOADS_IN_PROGRESS} upload slots"
    items = (REPO / "docs" / "06-open-items.md").read_text(encoding="utf-8")
    item_75 = next(line for line in items.splitlines() if line.startswith("| 75 |"))
    assert slots in item_75
    assert "`MAX_UPLOADS_IN_PROGRESS`" in item_75
    errors = (REPO / "docs" / "04-engineering" / "error-handling.md").read_text(encoding="utf-8")
    line = next(row for row in errors.splitlines() if row.startswith("- `503 SERVICE_UNAVAILABLE`"))
    assert slots in line
    assert "`MAX_UPLOADS_IN_PROGRESS`" in line
