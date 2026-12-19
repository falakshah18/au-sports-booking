"""deploy/gcp/deploy.sh hands PRIVACY_CONTACT_EMAIL (#103) to Cloud Run and to the SPA build.

Production refuses to start without it, so a deploy that leaves it out would ship an api revision
that never becomes ready. The script runs here with fake ``gcloud``, ``pnpm``, ``firebase``,
``curl`` and ``git`` that only record how they were called.
"""

import os
import shutil
import stat
import subprocess
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[3]
GCP = REPO / "deploy" / "gcp"
BASH = shutil.which("bash")

pytestmark = pytest.mark.skipif(
    BASH is None or os.name == "nt", reason="needs a POSIX bash (runs in CI and the dev container)"
)

FAKE = """#!/usr/bin/env bash
{{ printf '%s' "$(basename "$0")"; printf ' %s' "$@"; printf '\\n'; }} >> "{log}"
case "$(basename "$0")" in
  gcloud)
    prev=""
    for arg in "$@"; do
      [[ "$prev" != --set-env-vars ]] || printf 'SET-ENV-VARS %s\n' "$arg" >> "{log}"
      prev="$arg"
    done ;;
  pnpm)
    contact="${{VITE_PRIVACY_CONTACT_EMAIL-<unset>}}"
    printf 'VITE_PRIVACY_CONTACT_EMAIL=%s\\n' "$contact" >> "{log}" ;;
  curl) printf '200' ;;
  git) printf 'abcdef123456\\n' ;;
esac
exit 0
"""

PRODUCTION_ENV = """GOOGLE_CLIENT_ID=1234567890-abc.apps.googleusercontent.com
SUPER_ADMIN_EMAILS=manager@ahduni.edu.in
SMTP_FROM="AU Sports Booking <sports-booking@ahduni.edu.in>"
SMTP_USERNAME=sports-booking@ahduni.edu.in
"""


def _run(tmp_path: Path, privacy_line: str | None, *args: str) -> tuple[int, str, str]:
    """Run a copy of deploy.sh with fake tools; return (exit code, stderr, call log)."""
    gcp = tmp_path / "repo" / "deploy" / "gcp"
    gcp.mkdir(parents=True)
    (tmp_path / "repo" / "frontend").mkdir()
    (tmp_path / "repo" / "backend").mkdir()
    for name in ("deploy.sh", "config.env"):
        # A Windows checkout may hold config.env with CRLF; CI and the deploy machine read LF.
        text = (GCP / name).read_text(encoding="utf-8").replace("\r\n", "\n")
        (gcp / name).write_text(text, encoding="utf-8", newline="\n")
    env_text = PRODUCTION_ENV + (f"{privacy_line}\n" if privacy_line is not None else "")
    (gcp / "production.env").write_text(env_text, encoding="utf-8")

    log = tmp_path / "calls.log"
    log.touch()
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for tool in ("gcloud", "pnpm", "firebase", "curl", "git"):
        path = bin_dir / tool
        path.write_text(FAKE.format(log=log), encoding="utf-8")
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    env = {"PATH": f"{bin_dir}:/usr/bin:/bin", "HOME": str(tmp_path)}
    result = subprocess.run(  # noqa: S603 - fixed script path, test-only
        [str(BASH), str(gcp / "deploy.sh"), *args],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    return result.returncode, result.stderr, log.read_text(encoding="utf-8")


def test_the_example_production_env_lists_it_empty() -> None:
    lines = (GCP / "production.env.example").read_text(encoding="utf-8").splitlines()
    assert "PRIVACY_CONTACT_EMAIL=" in lines


@pytest.mark.parametrize(
    "line",
    [
        None,
        "PRIVACY_CONTACT_EMAIL=",
        'PRIVACY_CONTACT_EMAIL="  "',
        "PRIVACY_CONTACT_EMAIL=not-an-email",
        'PRIVACY_CONTACT_EMAIL="Privacy <dpo@ahduni.edu.in>"',
        'PRIVACY_CONTACT_EMAIL=" dpo@ahduni.edu.in"',
    ],
)
def test_deploy_stops_before_touching_the_project_without_one_plain_address(
    tmp_path: Path, line: str | None
) -> None:
    code, stderr, calls = _run(tmp_path, line)
    assert code != 0
    assert "PRIVACY_CONTACT_EMAIL" in stderr
    assert calls == ""


def test_deploy_stops_on_a_value_that_would_inject_another_cloud_run_setting(
    tmp_path: Path,
) -> None:
    code, stderr, calls = _run(
        tmp_path, "PRIVACY_CONTACT_EMAIL=a|AUTH_TEST_MODE=true@ahduni.edu.in"
    )
    assert code != 0
    assert "PRIVACY_CONTACT_EMAIL" in stderr
    assert calls == ""


def test_the_api_gets_it_and_the_spa_is_built_with_it(tmp_path: Path) -> None:
    code, stderr, calls = _run(tmp_path, "PRIVACY_CONTACT_EMAIL=privacy-office@ahduni.edu.in")
    assert code == 0, stderr

    # The api's settings (no worker pool since ADR-016; the migrate job gets only APP_ENV and
    # LOG_LEVEL).
    shared = [
        line.removeprefix("SET-ENV-VARS ^|^").split("|")
        for line in calls.splitlines()
        if line.startswith("SET-ENV-VARS ") and "GOOGLE_CLIENT_ID=" in line
    ]
    assert shared
    for settings in shared:
        assert "PRIVACY_CONTACT_EMAIL=privacy-office@ahduni.edu.in" in settings

    builds = calls.split("pnpm build")
    assert len(builds) == 2
    assert builds[1].splitlines()[1] == "VITE_PRIVACY_CONTACT_EMAIL=privacy-office@ahduni.edu.in"


def test_a_hosting_only_deploy_still_needs_it_and_builds_the_spa_with_it(tmp_path: Path) -> None:
    code, _, calls = _run(tmp_path, None, "--only", "hosting")
    assert code != 0
    assert calls == ""

    code, stderr, calls = _run(
        tmp_path / "again", "PRIVACY_CONTACT_EMAIL=dpo@ahduni.edu.in", "--only", "hosting"
    )
    assert code == 0, stderr
    assert "gcloud run deploy" not in calls
    assert "VITE_PRIVACY_CONTACT_EMAIL=dpo@ahduni.edu.in" in calls.splitlines()
