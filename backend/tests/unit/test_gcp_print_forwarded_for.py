"""``deploy.sh --print-forwarded-for`` really shows the client address the api logged (BACKEND-8).

deploy/gcp/README.md and docs/LAUNCH_CHECKLIST.md tell the operator to run it after a deploy and
check that ``client_ip`` is their own public address, because ``TRUSTED_PROXY_HOPS=2`` relies on
Hosting's exact ``X-Forwarded-For`` shape. Until 25 Dec 2026 its ``client_ip`` column was always
empty: it asked for ``/api/v1/health``, whose access line is logged at DEBUG (production runs at
INFO), and filtered on ``httpRequest``, which only Cloud Run's own request log has.

The script runs here against stub ``curl`` and ``gcloud``; the request it sends is then replayed
against the real app with production's ``TRUSTED_PROXY_HOPS`` and ``LOG_LEVEL``, and its Cloud
Logging filter and columns are checked against the JSON line the app actually writes (Cloud Run
stores a JSON stdout line as ``jsonPayload``).
"""

import json
import os
import re
import shutil
import stat
import subprocess
from pathlib import Path

import httpx
import pytest

from app.core import logging as app_logging
from app.main import create_app
from tests.conftest import make_test_config

REPO_DIR = Path(__file__).resolve().parents[3]
GCP_DIR = REPO_DIR / "deploy" / "gcp"
BASH = shutil.which("bash")
CLIENT = "203.0.113.7"  # the operator's public address
HOSTING = "198.51.100.66"  # Hosting's egress address, which Cloud Run appends

pytestmark = pytest.mark.skipif(BASH is None, reason="bash is not installed")

_LOGGING_STUB = """#!/usr/bin/env bash
n=$(find "$LOG_DIR" -type f | wc -l)
printf '%s\\0' "$(basename "$0")" "$@" >"$LOG_DIR/$(printf '%04d' "$n")"
if [[ "$(basename "$0")" == curl ]]; then
  # Answer like the api through Hosting: it echoes a valid X-Request-ID.
  for arg in "$@"; do
    case "$arg" in [Xx]-[Rr]equest-[Ii][Dd]:*) rid="${arg#*: }" ;; esac
  done
  case " $* " in
    *" -D "*) printf 'HTTP/2 401\\r\\nx-request-id: %s\\r\\n\\r\\n' "${rid:-none}" ;;
  esac
  exit 0
fi
printf '/api/v1/me\\t401\\t%s\\t%s\\n' "$CLIENT" "$HOSTING"
"""


def _write_stub(directory: Path, name: str, body: str) -> None:
    path = directory / name
    path.write_bytes(body.encode("utf-8"))
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


@pytest.fixture(scope="module")
def script_run(tmp_path_factory: pytest.TempPathFactory) -> tuple[list[list[str]], str]:
    """Run ``deploy.sh --print-forwarded-for``; return every curl/gcloud call and its output."""
    assert BASH is not None
    root = tmp_path_factory.mktemp("forwarded-for")
    here = root / "repo" / "deploy" / "gcp"
    here.mkdir(parents=True)
    for name in ("deploy.sh", "config.env"):
        shutil.copyfile(GCP_DIR / name, here / name)
    stubs, logs = root / "bin", root / "calls"
    stubs.mkdir()
    logs.mkdir()
    for name in ("curl", "gcloud"):
        _write_stub(stubs, name, _LOGGING_STUB)
    _write_stub(stubs, "sleep", "#!/usr/bin/env bash\nexit 0\n")
    env = {
        "PATH": f"{stubs}{os.pathsep}{os.environ.get('PATH', '')}",
        "HOME": str(root),
        "LOG_DIR": str(logs),
        "CLIENT": CLIENT,
        "HOSTING": HOSTING,
    }
    result = subprocess.run(  # noqa: S603 (copied repo script, stub tools)
        [BASH, str(here / "deploy.sh"), "--print-forwarded-for"],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    calls = [log.read_bytes().decode("utf-8").split("\0")[:-1] for log in sorted(logs.iterdir())]
    return calls, result.stdout


def _only(calls: list[list[str]], tool: str) -> list[str]:
    [call] = [call for call in calls if call[0] == tool]
    return call[1:]


def _request(calls: list[list[str]]) -> tuple[str, dict[str, str]]:
    """The path and headers of the request the script sent through Hosting."""
    args = _only(calls, "curl")
    [url] = [arg for arg in args if arg.startswith("https://")]
    headers = dict(
        args[i + 1].split(": ", 1)
        for i, arg in enumerate(args)
        if arg == "-H" and i + 1 < len(args)
    )
    return httpx.URL(url).path, headers


def _logging_read(calls: list[list[str]]) -> tuple[str, list[str]]:
    """The filter and the printed fields of the script's ``gcloud logging read``."""
    args = _only(calls, "gcloud")
    assert args[:2] == ["logging", "read"]
    format_value = args[args.index("--format") + 1]
    match = re.fullmatch(r"value\((.*)\)", format_value)
    assert match, format_value
    fields = [field.strip() for field in match.group(1).split(",")]
    positional = [arg for arg in args[2:] if "=" in arg and not arg.startswith("-")]
    [filter_text] = positional
    return filter_text, fields


async def _logged_line(
    path: str, headers: dict[str, str], capsys: pytest.CaptureFixture[str]
) -> dict[str, object]:
    """The JSON line the api writes for that request behind Hosting, as production runs it."""
    config = make_test_config(TRUSTED_PROXY_HOPS=2, LOG_LEVEL="INFO")
    app = create_app(config)
    capsys.readouterr()
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app, client=("169.254.169.126", 4321)),
        base_url="http://testserver",
    ) as client:
        # Hosting replaces the browser's header with its address; Cloud Run appends Hosting's.
        await client.get(path, headers={**headers, "X-Forwarded-For": f"{CLIENT}, {HOSTING}"})
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines() if line.strip()]
    access = [line for line in lines if line.get("logger") == "app.access"]
    assert len(access) == 1, f"no access line at INFO for {path}: {lines}"
    entry: dict[str, object] = access[0]
    return entry


def _matches(term: str, payload: dict[str, object]) -> bool:
    match = re.fullmatch(r'([\w.]+)\s*(=|:)\s*"?(.*?)"?', term.strip())
    assert match, f"cannot read the filter term {term!r}"
    field, operator, value = match.groups()
    if field.startswith("resource."):  # Cloud Run's own labels on every entry of the service
        return True
    assert field.startswith("jsonPayload."), f"{field}: the app's JSON line has no such field"
    key = field.removeprefix("jsonPayload.")
    if key not in payload:
        return False
    return str(payload[key]) == value if operator == "=" else value in str(payload[key])


def test_the_request_is_one_the_api_logs_at_info(script_run: tuple[list[list[str]], str]) -> None:
    path, _ = _request(script_run[0])
    assert path.startswith("/api/v1/")
    assert path not in app_logging._HEALTH_PATHS  # logged at DEBUG, which production drops


async def test_the_filter_finds_exactly_the_apis_line_for_that_request(
    script_run: tuple[list[list[str]], str], capsys: pytest.CaptureFixture[str]
) -> None:
    calls, _ = script_run
    path, headers = _request(calls)
    filter_text, _ = _logging_read(calls)
    payload = await _logged_line(path, headers, capsys)

    terms = filter_text.split(" AND ")
    assert all(_matches(term, payload) for term in terms), (terms, payload)
    # Only this request's line: its own request ID, not any recent one.
    assert f'jsonPayload.request_id="{payload["request_id"]}"' in terms
    assert 'jsonPayload.logger="app.access"' in terms


async def test_the_columns_show_the_client_and_the_address_cloud_run_saw(
    script_run: tuple[list[list[str]], str], capsys: pytest.CaptureFixture[str]
) -> None:
    calls, output = script_run
    path, headers = _request(calls)
    _, fields = _logging_read(calls)
    payload = await _logged_line(path, headers, capsys)

    assert "jsonPayload.client_ip" in fields
    assert "jsonPayload.edge_ip" in fields
    for field in fields:
        assert field.startswith("jsonPayload."), field
        assert field.removeprefix("jsonPayload.") in payload, (field, payload)
    assert payload["client_ip"] == CLIENT
    assert payload["edge_ip"] == HOSTING
    assert CLIENT in output and HOSTING in output  # the line gcloud returned is printed
