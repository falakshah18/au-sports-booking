"""The Firebase / Cloud Run deploy scripts agree with the app (#296, #297).

``setup.sh`` and ``deploy.sh`` run from a copy of ``deploy/gcp`` against stub ``gcloud``,
``openssl``, ``psql``, ``curl``, ``git``, ``pnpm`` and ``firebase`` commands, so the database
URLs and Cloud Run settings checked here are byte for byte the ones the scripts would send to
Google. Each runs twice: with LF files, and with CRLF ``config.env`` / ``production.env`` as a
Windows checkout (``core.autocrlf=true``) or editor leaves them.
"""

import os
import re
import shutil
import stat
import subprocess
from dataclasses import dataclass
from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.dialects.postgresql.asyncpg import dialect as asyncpg_dialect
from sqlalchemy.engine import make_url

from tests.conftest import make_prod_config

REPO_DIR = Path(__file__).resolve().parents[3]
GCP_DIR = REPO_DIR / "deploy" / "gcp"
BACKEND_DIR = REPO_DIR / "backend"
SOCKET_DIR = "/cloudsql/sportsbooking-ahduni:asia-south1:sports-db"
EXPECTED_SMTP_FROM = "Ahmedabad University Sports Booking <sports-booking@ahduni.edu.in>"
CLIENT_ID = "1234567890-abcdef.apps.googleusercontent.com"
SUPER_ADMINS = "manager@ahduni.edu.in,deputy@ahduni.edu.in"
IMAGE_TAG = "0123456789ab"
BASH = shutil.which("bash")

pytestmark = pytest.mark.skipif(BASH is None, reason="bash is not installed")

# Logs every call (arguments NUL separated, one file each) and keeps created secrets. For setup.sh
# every `describe` says "missing", so it creates everything; deploy.sh needs smtp-password to exist.
_GCLOUD_STUB = """#!/usr/bin/env bash
n=$(find "$LOG_DIR" -type f | wc -l)
printf '%s\\0' "$@" >"$LOG_DIR/$(printf '%04d' "$n")"
# The project always exists (setup.sh reads its number for the scheduler's agent, ADR-016).
if [[ "$1" == projects && "$2" == describe ]]; then printf '123456789012\n'; exit 0; fi
# setup.sh reads the _Default sink's exclusions (F-17, #313): name;name<TAB>disabled;disabled.
if [[ "$1 $2 $3" == "logging sinks describe" ]]; then
  printf '%s\n' "${SINK_EXCLUSIONS:-}"
  exit 0
fi
case " $* " in *" describe "*) [[ "${DESCRIBE_EXISTS:-0}" == 1 ]] || exit 1 ;; esac
# Removing a binding that is not there fails in gcloud; get-iam-policy prints what remains.
if [[ "$1 $2 $3" == "storage buckets remove-iam-policy-binding" ]]; then
  exit "${REMOVE_BINDING_EXIT:-0}"
fi
if [[ "$1 $2 $3" == "storage buckets get-iam-policy" ]]; then
  [[ "${GET_POLICY_EXIT:-0}" == 0 ]] || exit "$GET_POLICY_EXIT"
  printf '%s\n' "${BUCKET_POLICY:-}"
  exit 0
fi
# An existing api service answers with its URL (the scheduler calls it, ADR-016).
if [[ "$1 $2 $3" == "run services describe" ]]; then printf '%s\n' "$API_URL_STUB"; fi
if [[ "$1" == secrets && "$2" == create ]]; then cat >"$CAPTURE_DIR/$3"; fi
exit 0
"""
# base64 output with the characters that would break a URL: random_secret must strip them.
_OPENSSL_STUB = """#!/usr/bin/env bash
if [[ "$2" == -hex ]]; then printf '%096d\\n' 7; exit 0; fi
printf 'Ab/Cd+Ef=Gh/Ij+Kl=Mn/Op+Qr=St/Uv+Wx=Yz/0123456789aBcDeFgHiJkLmNoPqRsTuVwXyZ01\\n'
"""
_CURL_STUB = """#!/usr/bin/env bash
case " $* " in *" -w "*) printf '200' ;; esac
exit 0
"""
_GIT_STUB = f"#!/usr/bin/env bash\nprintf '{IMAGE_TAG}\\n'\n"
_OK_STUB = "#!/usr/bin/env bash\nexit 0\n"
# pnpm is logged like gcloud (first argument "pnpm"), with the build settings it ran under last.
_PNPM_STUB = """#!/usr/bin/env bash
n=$(find "$LOG_DIR" -type f | wc -l)
printf '%s\\0' pnpm "$@" "env:VITE_API_BASE_URL=${VITE_API_BASE_URL-<unset>}" \\
  "env:VITE_USE_MOCKS=${VITE_USE_MOCKS-<unset>}" >"$LOG_DIR/$(printf '%04d' "$n")"
exit 0
"""


@dataclass
class ScriptRun:
    calls: list[list[str]]
    secrets: dict[str, str]
    here: Path
    returncode: int = 0
    output: str = ""


def _write(path: Path, text: str, *, crlf: bool = False) -> None:
    data = text.replace("\r\n", "\n")
    path.write_bytes((data.replace("\n", "\r\n") if crlf else data).encode("utf-8"))


def _write_stub(directory: Path, name: str, body: str) -> None:
    path = directory / name
    _write(path, body)
    path.chmod(path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


PRIVACY_CONTACT = "sports-admin@ahduni.edu.in"
API_URL = "https://api-abc123-el.a.run.app"
SCHEDULER_SA = "sports-scheduler@sportsbooking-ahduni.iam.gserviceaccount.com"


def _production_env(personal_domains: str = "") -> str:
    """The example as an operator fills it in: only the three values it leaves empty.

    ``personal_domains`` fills the optional ``SUPER_ADMIN_PERSONAL_DOMAINS`` (open item 37).
    """
    text = (GCP_DIR / "production.env.example").read_bytes().decode("utf-8")
    text = text.replace("\r\n", "\n")
    text = text.replace("\nGOOGLE_CLIENT_ID=\n", f"\nGOOGLE_CLIENT_ID={CLIENT_ID}\n")
    text = text.replace("\nSUPER_ADMIN_EMAILS=\n", f"\nSUPER_ADMIN_EMAILS={SUPER_ADMINS}\n")
    # #103 (merged with #293): deploy.sh stops without one plain grievance address.
    text = text.replace(
        "\nPRIVACY_CONTACT_EMAIL=\n", f"\nPRIVACY_CONTACT_EMAIL={PRIVACY_CONTACT}\n"
    )
    if personal_domains:
        text = text.replace(
            "\nSUPER_ADMIN_PERSONAL_DOMAINS=\n",
            f"\nSUPER_ADMIN_PERSONAL_DOMAINS={personal_domains}\n",
        )
        assert personal_domains in text
    assert CLIENT_ID in text
    assert SUPER_ADMINS in text
    assert PRIVACY_CONTACT in text
    return text


def _run_script(
    root: Path,
    script: str,
    *,
    crlf: bool,
    describe_exists: bool,
    personal_domains: str = "",
    sink_exclusions: str = "",
    stub_env: dict[str, str] | None = None,
    check: bool = True,
) -> ScriptRun:
    """Copy deploy/gcp into root/repo, run one script with stub tools, return what it sent."""
    assert BASH is not None
    here = root / "repo" / "deploy" / "gcp"
    here.mkdir(parents=True)
    for name in ("backend", "frontend"):
        (root / "repo" / name).mkdir()
    for name in ("setup.sh", "deploy.sh", "cloudbuild.yaml", "cloudsql-roles.sql"):
        shutil.copyfile(GCP_DIR / name, here / name)
    _write(here / "config.env", (GCP_DIR / "config.env").read_bytes().decode("utf-8"), crlf=crlf)
    _write(here / "production.env", _production_env(personal_domains), crlf=crlf)

    stubs, logs, capture = root / "bin", root / "calls", root / "secrets"
    for directory in (stubs, logs, capture):
        directory.mkdir()
    _write_stub(stubs, "gcloud", _GCLOUD_STUB)
    _write_stub(stubs, "openssl", _OPENSSL_STUB)
    _write_stub(stubs, "curl", _CURL_STUB)
    _write_stub(stubs, "git", _GIT_STUB)
    _write_stub(stubs, "pnpm", _PNPM_STUB)
    for name in ("psql", "pg_isready", "cloud-sql-proxy", "firebase"):
        _write_stub(stubs, name, _OK_STUB)

    env = {
        "PATH": f"{stubs}{os.pathsep}{os.environ.get('PATH', '')}",
        "HOME": str(root),
        "LOG_DIR": str(logs),
        "CAPTURE_DIR": str(capture),
        "DESCRIBE_EXISTS": "1" if describe_exists else "0",
        "API_URL_STUB": API_URL,
        "SINK_EXCLUSIONS": sink_exclusions,
        **(stub_env or {}),
    }
    result = subprocess.run(  # noqa: S603 (copied repo script, stub tools)
        [BASH, str(here / script)],
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    if check:
        assert result.returncode == 0, result.stdout + result.stderr
    calls = [log.read_bytes().decode("utf-8").split("\0")[:-1] for log in sorted(logs.iterdir())]
    secrets = {path.name: path.read_bytes().decode("utf-8") for path in capture.iterdir()}
    return ScriptRun(
        calls=calls,
        secrets=secrets,
        here=here,
        returncode=result.returncode,
        output=result.stdout + result.stderr,
    )


@pytest.fixture(scope="module", params=["lf", "crlf"])
def setup_run(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> ScriptRun:
    root = tmp_path_factory.mktemp(f"setup-{request.param}")
    return _run_script(root, "setup.sh", crlf=request.param == "crlf", describe_exists=False)


@pytest.fixture(scope="module", params=["lf", "crlf"])
def setup_rerun(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> ScriptRun:
    """setup.sh run again on a project where everything exists (the live project's case)."""
    root = tmp_path_factory.mktemp(f"setup-again-{request.param}")
    return _run_script(root, "setup.sh", crlf=request.param == "crlf", describe_exists=True)


@pytest.fixture(scope="module", params=["lf", "crlf"])
def deploy_run(
    request: pytest.FixtureRequest, tmp_path_factory: pytest.TempPathFactory
) -> ScriptRun:
    root = tmp_path_factory.mktemp(f"deploy-{request.param}")
    return _run_script(root, "deploy.sh", crlf=request.param == "crlf", describe_exists=True)


def _call(run: ScriptRun, *prefix: str) -> list[str]:
    matches = [call for call in run.calls if call[: len(prefix)] == list(prefix)]
    assert len(matches) == 1, (prefix, run.calls)
    return matches[0]


def _option(call: list[str], name: str) -> str:
    return call[call.index(name) + 1]


# --- setup.sh: the database URLs it stores --------------------------------------------------


def test_setup_sh_stores_database_urls_the_production_config_accepts(setup_run: ScriptRun) -> None:
    app_url = setup_run.secrets["database-url"]
    owner_url = setup_run.secrets["migration-database-url"]

    cfg = make_prod_config(
        DATABASE_URL=SecretStr(app_url), MIGRATION_DATABASE_URL=SecretStr(owner_url)
    )

    # Stored exactly as the config uses it: no stray CR or newline from a CRLF config.env.
    assert cfg.DATABASE_URL.get_secret_value() == app_url
    assert app_url.startswith("postgresql+asyncpg://au_sports_app:")
    assert owner_url.startswith("postgresql+asyncpg://au_sports_owner:")


@pytest.mark.parametrize(
    ("secret", "role"),
    [("database-url", "au_sports_app"), ("migration-database-url", "au_sports_owner")],
)
def test_setup_sh_database_urls_connect_through_the_cloud_sql_socket(
    setup_run: ScriptRun, secret: str, role: str
) -> None:
    # `localhost` only satisfies the config check: asyncpg takes the host from ?host=.
    dialect = asyncpg_dialect()  # type: ignore[no-untyped-call]
    _, kwargs = dialect.create_connect_args(  # type: ignore[no-untyped-call]
        make_url(setup_run.secrets[secret])
    )

    assert kwargs["host"] == SOCKET_DIR
    assert kwargs["user"] == role
    assert kwargs["database"] == "au_sports"
    assert "port" not in kwargs


def test_setup_sh_passwords_have_no_url_special_characters(setup_run: ScriptRun) -> None:
    for secret in ("database-url", "migration-database-url"):
        password = make_url(setup_run.secrets[secret]).password
        assert password is not None
        assert re.fullmatch(r"[A-Za-z0-9]{48}", password), secret


def test_setup_sh_sends_clean_names_to_gcloud(setup_run: ScriptRun) -> None:
    assert _call(setup_run, "config", "set", "project") == [
        "config",
        "set",
        "project",
        "sportsbooking-ahduni",
    ]
    assert not [arg for call in setup_run.calls for arg in call if "\r" in arg]


@pytest.mark.parametrize(
    "bad_url",
    [
        # The shape setup.sh wrote before #302: no host at all, so the api exited on start.
        f"postgresql+asyncpg://au_sports_app:pw@/au_sports?host={SOCKET_DIR}",
        f"postgresql+asyncpg://au_sports_app:pw@localhost/?host={SOCKET_DIR}",
    ],
)
def test_socket_url_without_host_or_database_is_refused_without_leaking_it(bad_url: str) -> None:
    with pytest.raises(ValidationError) as exc_info:
        make_prod_config(DATABASE_URL=SecretStr(bad_url))

    err = str(exc_info.value)
    assert "DATABASE_URL must include a host and database name." in err
    assert "pw@" not in err


# --- setup.sh: who can read the ID photos -------------------------------------------------

# Google adds these to every new bucket, so each project Viewer and Editor can read its objects.
DEFAULT_BINDINGS = {
    ("projectViewer:sportsbooking-ahduni", "roles/storage.legacyObjectReader"),
    ("projectViewer:sportsbooking-ahduni", "roles/storage.legacyBucketReader"),
    ("projectEditor:sportsbooking-ahduni", "roles/storage.legacyObjectOwner"),
    ("projectEditor:sportsbooking-ahduni", "roles/storage.legacyBucketOwner"),
}
ID_BUCKET = "gs://sportsbooking-ahduni-id-cards"


def _bucket_setup(root: Path, **stub_env: str) -> ScriptRun:
    return _run_script(
        root, "setup.sh", crlf=False, describe_exists=True, stub_env=stub_env, check=False
    )


def test_setup_sh_takes_the_id_photos_away_from_project_viewers_and_editors(
    setup_rerun: ScriptRun,
) -> None:
    removed = [
        call
        for call in setup_rerun.calls
        if call[:3] == ["storage", "buckets", "remove-iam-policy-binding"]
    ]
    assert {call[3] for call in removed} == {ID_BUCKET}
    assert {(_option(call, "--member"), _option(call, "--role")) for call in removed} == (
        DEFAULT_BINDINGS
    )


def test_setup_sh_goes_on_when_the_default_bindings_are_already_gone(tmp_path: Path) -> None:
    run = _bucket_setup(tmp_path, REMOVE_BINDING_EXIT="1")

    assert run.returncode == 0, run.output
    assert _call(run, "storage", "buckets", "add-iam-policy-binding")


@pytest.mark.parametrize("member", ["projectViewer", "projectEditor"])
def test_setup_sh_stops_if_viewers_or_editors_can_still_read_the_photos(
    tmp_path: Path, member: str
) -> None:
    policy = f'{{"bindings": [{{"members": ["{member}:sportsbooking-ahduni"]}}]}}'
    run = _bucket_setup(tmp_path, REMOVE_BINDING_EXIT="1", BUCKET_POLICY=policy)

    assert run.returncode != 0
    assert "can still read" in run.output


def test_setup_sh_keeps_the_owners_binding(tmp_path: Path) -> None:
    policy = '{"bindings": [{"members": ["projectOwner:sportsbooking-ahduni"]}]}'
    run = _bucket_setup(tmp_path, BUCKET_POLICY=policy)

    assert run.returncode == 0, run.output


def test_setup_sh_stops_if_the_bucket_policy_cannot_be_read(tmp_path: Path) -> None:
    run = _bucket_setup(tmp_path, GET_POLICY_EXIT="1")

    assert run.returncode != 0


# --- setup.sh: request-log privacy (F-17, #313) ---------------------------------------------

SEARCH_FILTER = 'logName:"run.googleapis.com%2Frequests" AND httpRequest.requestUrl=~"[?&]q="'
SEARCH_EXCLUSION = (
    f"name=exclude-search-terms,filter={SEARCH_FILTER},description=Staff search terms (F-17)"
)


def _setup_with_sink_exclusions(root: Path, value: str) -> ScriptRun:
    return _run_script(root, "setup.sh", crlf=False, describe_exists=True, sink_exclusions=value)


def test_setup_sh_sets_30_day_log_retention(setup_rerun: ScriptRun) -> None:
    call = _call(setup_rerun, "logging", "buckets", "update", "_Default")
    assert _option(call, "--location") == "global"
    assert _option(call, "--retention-days") == "30"


def test_setup_sh_reads_the_exclusion_name_and_disabled_state(tmp_path: Path) -> None:
    run = _setup_with_sink_exclusions(tmp_path, "")
    call = _call(run, "logging", "sinks", "describe", "_Default")
    assert _option(call, "--format") == "value(exclusions[].name,exclusions[].disabled)"


def test_setup_sh_adds_the_search_exclusion_when_absent(tmp_path: Path) -> None:
    run = _setup_with_sink_exclusions(tmp_path, "")
    call = _call(run, "logging", "sinks", "update", "_Default")
    assert _option(call, "--add-exclusion") == SEARCH_EXCLUSION


def test_setup_sh_updates_the_search_exclusion_when_present(tmp_path: Path) -> None:
    run = _setup_with_sink_exclusions(tmp_path, "exclude-search-terms\t")
    call = _call(run, "logging", "sinks", "update", "_Default")
    assert _option(call, "--update-exclusion") == SEARCH_EXCLUSION


def test_setup_sh_reenables_a_disabled_search_exclusion(tmp_path: Path) -> None:
    run = _setup_with_sink_exclusions(tmp_path, "exclude-search-terms\tTrue")
    updates = [call for call in run.calls if call[:4] == ["logging", "sinks", "update", "_Default"]]
    assert len(updates) == 2
    assert _option(updates[0], "--remove-exclusions") == "exclude-search-terms"
    assert _option(updates[1], "--add-exclusion") == SEARCH_EXCLUSION


def test_setup_sh_handles_crlf_from_gcloud(tmp_path: Path) -> None:
    run = _setup_with_sink_exclusions(tmp_path, "exclude-search-terms\tTrue\r")
    updates = [call for call in run.calls if call[:4] == ["logging", "sinks", "update", "_Default"]]
    assert len(updates) == 2
    assert _option(updates[0], "--remove-exclusions") == "exclude-search-terms"
    assert _option(updates[1], "--add-exclusion") == SEARCH_EXCLUSION


def test_setup_sh_does_not_mistake_a_similar_exclusion_name(tmp_path: Path) -> None:
    run = _setup_with_sink_exclusions(tmp_path, "exclude-search-terms-old\t")
    call = _call(run, "logging", "sinks", "update", "_Default")
    assert _option(call, "--add-exclusion") == SEARCH_EXCLUSION


# --- deploy.sh: what it sends to Cloud Build and Cloud Run ---------------------------------


def test_deploy_sh_builds_with_buildkit(deploy_run: ScriptRun) -> None:
    # backend/Dockerfile uses RUN --mount=type=cache, which `gcloud builds submit --tag` rejects.
    assert "--mount=type=cache" in (BACKEND_DIR / "Dockerfile").read_text(encoding="utf-8")
    build = _call(deploy_run, "builds", "submit")
    image = f"asia-south1-docker.pkg.dev/sportsbooking-ahduni/sports/backend:{IMAGE_TAG}"

    assert "--tag" not in build
    assert _option(build, "--config") == str(deploy_run.here / "cloudbuild.yaml")
    assert _option(build, "--substitutions") == f"_IMAGE={image}"
    # A named staging bucket skips gcloud's project-wide bucket listing (storage.buckets.list),
    # which the GitHub deploy account does not have.
    assert (
        _option(build, "--gcs-source-staging-dir") == "gs://sportsbooking-ahduni_cloudbuild/source"
    )
    cloudbuild = (GCP_DIR / "cloudbuild.yaml").read_text(encoding="utf-8")
    assert "DOCKER_BUILDKIT=1" in cloudbuild
    assert 'images: ["${_IMAGE}"]' in cloudbuild


def test_deploy_sh_sends_the_production_settings_unchanged(deploy_run: ScriptRun) -> None:
    call = _call(deploy_run, "run", "deploy", "api")
    raw = _option(call, "--set-env-vars")
    assert raw.startswith("^|^")
    settings = dict(item.split("=", 1) for item in raw.removeprefix("^|^").split("|"))

    assert settings["SMTP_FROM"] == EXPECTED_SMTP_FROM
    assert settings["SMTP_USERNAME"] == "sports-booking@ahduni.edu.in"
    assert settings["GOOGLE_CLIENT_ID"] == CLIENT_ID
    assert settings["SUPER_ADMIN_EMAILS"] == SUPER_ADMINS
    assert settings["PRIVACY_CONTACT_EMAIL"] == PRIVACY_CONTACT
    assert settings["APP_BASE_URL"] == "https://sportsbooking-ahduni.web.app"
    assert settings["CORS_ORIGINS"] == (
        "https://sportsbooking-ahduni.web.app,https://sportsbooking-ahduni.firebaseapp.com"
    )
    assert settings["ID_CARD_STORAGE_DIR"] == "/data/id-cards"
    assert settings["TRUSTED_PROXY_HOPS"] == "2"
    assert settings["EMAIL_DAILY_LIMIT"] == "1500"
    # The campus check ships off, with the agreed 30 m buffer and 100 m accuracy limit (ADR-021).
    assert settings["GEOFENCE_ENABLED"] == "false"
    assert settings["GEOFENCE_BUFFER_M"] == "30"
    assert settings["GEOFENCE_MAX_ACCURACY_M"] == "100"
    assert "SMTP_REPLY_TO" not in settings
    # Optional and left empty in the example: not sent, so the api keeps gmail.com (item 37).
    assert "SUPER_ADMIN_PERSONAL_DOMAINS" not in settings
    # Cloud Scheduler's wake-up (ADR-016): the audience is the URL the job calls.
    assert settings["TICK_AUDIENCE"] == f"{API_URL}/api/v1/internal/tick"
    assert settings["TICK_CALLER_EMAIL"] == SCHEDULER_SA
    assert _option(call, "--add-volume-mount") == "volume=id-cards,mount-path=/data/id-cards"
    # Scale to zero (ADR-016): no idle instance is billed.
    assert _option(call, "--min-instances") == "0"
    assert "--cpu-boost" in call
    assert _option(call, "--timeout") == "300"


@pytest.mark.parametrize("crlf", [False, True], ids=["lf", "crlf"])
def test_deploy_sh_passes_personal_domains_only_when_set(tmp_path: Path, crlf: bool) -> None:
    """Open item 37: another personal domain is added in production.env ("on Firebase")."""
    run = _run_script(
        tmp_path,
        "deploy.sh",
        crlf=crlf,
        describe_exists=True,
        personal_domains="gmail.com,outlook.com",
    )
    raw = _option(_call(run, "run", "deploy", "api"), "--set-env-vars")
    settings = dict(item.split("=", 1) for item in raw.removeprefix("^|^").split("|"))
    assert settings["SUPER_ADMIN_PERSONAL_DOMAINS"] == "gmail.com,outlook.com"
    # What Cloud Run receives starts the api.
    cfg = make_prod_config(
        SUPER_ADMIN_EMAILS=settings["SUPER_ADMIN_EMAILS"],
        SUPER_ADMIN_PERSONAL_DOMAINS=settings["SUPER_ADMIN_PERSONAL_DOMAINS"],
    )
    assert cfg.SUPER_ADMIN_PERSONAL_DOMAINS == ["gmail.com", "outlook.com"]


def test_deploy_sh_points_the_scheduler_at_the_api_with_its_service_account(
    deploy_run: ScriptRun,
) -> None:
    job = _call(deploy_run, "scheduler", "jobs", "update", "http", "worker-tick")
    tick = f"{API_URL}/api/v1/internal/tick"
    assert _option(job, "--uri") == tick
    assert _option(job, "--oidc-token-audience") == tick
    assert _option(job, "--oidc-service-account-email") == SCHEDULER_SA
    assert _option(job, "--schedule") == "* * * * *"
    assert _option(job, "--http-method") == "POST"


def test_deploy_sh_removes_the_worker_pool_only_after_the_wake_up_ran(
    deploy_run: ScriptRun,
) -> None:
    order = [" ".join(call[:4]) for call in deploy_run.calls]
    ran = order.index("scheduler jobs run worker-tick")
    deleted = order.index("beta run worker-pools delete")
    assert ran < deleted
    assert not [
        call for call in deploy_run.calls if call[:4] == ["beta", "run", "worker-pools", "deploy"]
    ]


def test_deploy_sh_never_sends_a_carriage_return(deploy_run: ScriptRun) -> None:
    assert deploy_run.calls
    assert not [arg for call in deploy_run.calls for arg in call if "\r" in arg]


def test_deploy_sh_keeps_git_bash_from_rewriting_paths_and_urls(deploy_run: ScriptRun) -> None:
    deploy = (GCP_DIR / "deploy.sh").read_text(encoding="utf-8")
    match = re.search(r"^export MSYS2_ARG_CONV_EXCL='([^']*)'$", deploy, re.MULTILINE)
    assert match is not None
    prefixes = tuple(match.group(1).split(";"))
    # Not a blanket opt-out (`*`): gcloud's own launcher needs its paths rewritten.
    assert "*" not in prefixes

    # Every argument that carries /data/id-cards or an https:// value starts with a prefix.
    risky = [
        arg
        for call in deploy_run.calls
        for arg in call
        if ("/data/" in arg or "https://" in arg) and not arg.startswith("--")
    ]
    assert risky
    for arg in risky:
        assert arg.startswith(prefixes), arg


# --- production.env.example -------------------------------------------------------------------


def _source_env_file(path: Path) -> subprocess.CompletedProcess[str]:
    assert BASH is not None
    script = 'set -euo pipefail; set -a; source "$1"; set +a; printf "%s" "$SMTP_FROM"'
    return subprocess.run(  # noqa: S603 (fixed script)
        [BASH, "-c", script, "bash", str(path)],
        env={"PATH": os.environ.get("PATH", "")},
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def test_production_env_example_can_be_sourced_by_bash() -> None:
    result = _source_env_file(GCP_DIR / "production.env.example")

    assert result.returncode == 0, result.stderr
    assert result.stdout == EXPECTED_SMTP_FROM
    assert make_prod_config(SMTP_FROM=result.stdout).SMTP_FROM == EXPECTED_SMTP_FROM


def test_unquoted_display_name_breaks_source(tmp_path: Path) -> None:
    # Why the example quotes SMTP_FROM: bash reads `<` as a redirect and the words as commands.
    env_file = tmp_path / "production.env"
    _write(env_file, f"SMTP_FROM={EXPECTED_SMTP_FROM}\n")

    result = _source_env_file(env_file)

    assert result.returncode != 0
    assert result.stdout != EXPECTED_SMTP_FROM


# --- Least privilege and database hardening (cloud audit, 19 Dec 2026) -----------------------

RUNTIME = "serviceAccount:sports-runtime@sportsbooking-ahduni.iam.gserviceaccount.com"
MIGRATE = "serviceAccount:sports-migrate@sportsbooking-ahduni.iam.gserviceaccount.com"


def test_setup_sh_gives_the_owner_login_only_to_the_migrate_account(
    setup_rerun: ScriptRun,
) -> None:
    setup_run = setup_rerun
    # The api runs as sports-runtime: code running in it must never be able to read the
    # database owner's URL (DDL rights). Only the migrate job's own account may.
    granted = {
        (call[2], _option(call, "--member"))
        for call in setup_run.calls
        if call[:2] == ["secrets", "add-iam-policy-binding"]
    }
    removed = {
        (call[2], _option(call, "--member"))
        for call in setup_run.calls
        if call[:2] == ["secrets", "remove-iam-policy-binding"]
    }
    assert ("migration-database-url", MIGRATE) in granted
    assert ("migration-database-url", RUNTIME) not in granted
    assert ("migration-database-url", RUNTIME) in removed  # an older setup.sh granted it
    for secret in ("database-url", "jwt-secret", "smtp-password"):
        assert (secret, MIGRATE) not in granted
    assert ("database-url", RUNTIME) in granted


def test_setup_sh_hardens_the_database(setup_run: ScriptRun) -> None:
    create = _call(setup_run, "sql", "instances", "create")
    patch = _call(setup_run, "sql", "instances", "patch")
    for call in (create, patch):
        # Encrypted connections only, and only through the Cloud SQL connectors (Cloud Run's
        # socket, cloud-sql-proxy): the public IP can't be reached with a plain password.
        assert _option(call, "--ssl-mode") == "ENCRYPTED_ONLY"
        assert _option(call, "--connector-enforcement") == "REQUIRED"
        # Cloud SQL refuses any password-policy flag unless the policy itself is switched on
        # (live, 19 Dec 2026: "field 'enable_password_policy' needs to be set explicitly").
        assert "--enable-password-policy" in call
        assert _option(call, "--password-policy-min-length") == "16"
        assert "--password-policy-disallow-username-substring" in call
        # Sunday 02:30 IST is Saturday 21:00 UTC (gcloud's day and hour are UTC).
        assert _option(call, "--maintenance-window-day") == "SAT"
        assert _option(call, "--maintenance-window-hour") == "21"
    # The generated passwords (48 letters and digits) satisfy that policy: no symbols needed.
    assert "--password-policy-complexity" not in patch


def test_deploy_sh_runs_migrations_as_their_own_account(deploy_run: ScriptRun) -> None:
    job = _call(deploy_run, "run", "jobs", "deploy", "migrate")
    assert _option(job, "--service-account") == MIGRATE.removeprefix("serviceAccount:")
    api = _call(deploy_run, "run", "deploy", "api")
    assert _option(api, "--service-account") == RUNTIME.removeprefix("serviceAccount:")
    assert "migration-database-url" not in _option(api, "--set-secrets")


# --- Security review (19 Dec 2026): least privilege for the public api ------------------------

RUNTIME_SA = "sports-runtime@sportsbooking-ahduni.iam.gserviceaccount.com"
MIGRATE_SA = "sports-migrate@sportsbooking-ahduni.iam.gserviceaccount.com"


def test_setup_sh_gives_the_owner_database_url_only_to_the_migration_account(
    setup_rerun: ScriptRun,
) -> None:
    """The api answers the internet; a bug that lets it read Secret Manager must not hand out
    the owner role (DDL, and the right to rewrite the audit log's scrub function)."""
    granted = {
        (call[2], _option(call, "--member"))
        for call in setup_rerun.calls
        if call[:2] == ["secrets", "add-iam-policy-binding"]
    }
    assert ("migration-database-url", f"serviceAccount:{MIGRATE_SA}") in granted
    assert ("migration-database-url", f"serviceAccount:{RUNTIME_SA}") not in granted
    for secret in ("database-url", "jwt-secret", "smtp-password"):
        assert (secret, f"serviceAccount:{RUNTIME_SA}") in granted
        assert (secret, f"serviceAccount:{MIGRATE_SA}") not in granted
    # A project set up before this change loses the runtime's old grant.
    revoked = _call(setup_rerun, "secrets", "remove-iam-policy-binding", "migration-database-url")
    assert _option(revoked, "--member") == f"serviceAccount:{RUNTIME_SA}"
    assert _option(revoked, "--role") == "roles/secretmanager.secretAccessor"
    # The migration account reaches Cloud SQL and nothing else (no bucket, no other secret).
    project_roles = {
        (_option(call, "--member"), _option(call, "--role"))
        for call in setup_rerun.calls
        if call[:2] == ["projects", "add-iam-policy-binding"]
    }
    assert (f"serviceAccount:{MIGRATE_SA}", "roles/cloudsql.client") in project_roles
    bucket_members = {
        _option(call, "--member")
        for call in setup_rerun.calls
        if call[:3] == ["storage", "buckets", "add-iam-policy-binding"]
    }
    assert bucket_members == {f"serviceAccount:{RUNTIME_SA}"}


def test_deploy_sh_runs_migrations_as_the_migration_account(deploy_run: ScriptRun) -> None:
    job = _call(deploy_run, "run", "jobs", "deploy", "migrate")
    assert _option(job, "--service-account") == MIGRATE_SA
    assert _option(job, "--set-secrets") == "MIGRATION_DATABASE_URL=migration-database-url:latest"
    api = _call(deploy_run, "run", "deploy", "api")
    assert _option(api, "--service-account") == RUNTIME_SA
    assert "migration-database-url" not in _option(api, "--set-secrets")


def test_deploy_sh_builds_the_spa_with_a_relative_api_and_checks_dist(
    deploy_run: ScriptRun,
) -> None:
    """A deployer's frontend/.env.local must not point the SPA (and its CSRF header) at
    another origin, and the CI dist check (no mocks, CSP, worker) runs on what is deployed."""
    pnpm = [call[1:] for call in deploy_run.calls if call[:1] == ["pnpm"]]
    commands = [call[0] for call in pnpm]
    assert commands == ["install", "build", "check:dist"]
    build = pnpm[1]
    assert "env:VITE_API_BASE_URL=/api/v1" in build
    assert "env:VITE_USE_MOCKS=false" in build
