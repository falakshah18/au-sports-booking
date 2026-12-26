# Security Scanning

The repository is public, so known-vulnerable dependencies, committed secrets and vulnerable container images are caught automatically: on every pull request, on every push to `main` and once a week (#108). Everything here is free for a public repository and uses open-source scanners. How to report a vulnerability privately: [`SECURITY.md`](../../SECURITY.md). Secrets rules and rotation: [security.md → Secrets Handling](../04-engineering/security.md#secrets-handling).

## At a Glance

`.github/workflows/security.yml` runs these jobs. All of them except `trivy-config` are required checks ([CONTRIBUTING.md → Branch protection proposal](../../CONTRIBUTING.md#branch-protection-proposal-for-the-repo-owner)); none of them needs a secret, so they also run on pull requests from forks and from Dependabot.

| Job | Tool | What it scans | Fails the build on | Exceptions |
|---|---|---|---|---|
| `python-deps` | `pip-audit` 2.10.1 | Backend runtime dependencies exactly as locked: `uv export --frozen --no-dev` (what the `api` image installs) | Any known vulnerability (PyPI advisory feed; it has no severity levels) | `PIP_AUDIT_EXCEPTIONS` in the workflow |
| `frontend-deps` | `pnpm audit` (the pnpm version in `frontend/package.json`) | Frontend production dependencies (`--prod`) from `frontend/pnpm-lock.yaml` | A HIGH or CRITICAL advisory | `PNPM_AUDIT_EXCEPTIONS` in the workflow |
| `secrets` | gitleaks 8.30.1 (`gitleaks/gitleaks-action` v3) | Pull request: its commits. Push to `main`: the pushed commits. Weekly and manual runs: the full history. Always `--redact`. | Any finding | [`.gitleaks.toml`](../../.gitleaks.toml) (clearly fake test values only), inline `gitleaks:allow`, `.gitleaksignore` |
| `images (api)`, `images (nginx)` | Trivy (`aquasecurity/trivy-action` v0.36.0) | The images built from `backend/Dockerfile` and `deploy/nginx/Dockerfile`: OS packages and the Python packages inside | A HIGH or CRITICAL vulnerability that has a fix (`ignore-unfixed`) | [`.trivyignore`](../../.trivyignore), each entry with `exp:` |
| `actionlint` | actionlint 1.7.12, zizmor 1.33.1 (offline, auditor persona), shellcheck and regression tests | Every workflow, `dependabot.yml` and `.github/scripts/*.sh`; exception expiry, reasons, duplicate IDs and pnpm workspace bypass cases; the deploy gate (`test-deploy-gate.sh`, a fake GitHub API) and its skip check (`test-skip-gate.sh`); the deploy workflow's structure (`test-deploy-workflow.sh`: no workflow-level concurrency, a group of its own per gate, `deploy-production` on the deploy job only, and no deploy step once its commit is no longer the head of `main`); the Firebase CLI install, which must run no package code (`test-install-deploy-tools.sh`); a CODEOWNERS owner for every deploy file (`test-codeowners.sh`) | Any error or zizmor finding (for example a checkout that keeps the token, an image not pinned by digest, a package installed outside a lockfile, a Dependabot ecosystem without a 7-day cooldown) | Fix the workflow; a reviewed false positive gets an inline `# zizmor: ignore[<audit>]` with its reason |
| `trivy-config (warn only)` | Trivy `config` | Dockerfiles and Compose files | Never: a finding marks the step red, the job stays green | None needed |

The weekly run is Monday 08:30 IST (03:00 UTC); **Run workflow** on the Actions tab starts the same thing by hand. GitHub disables scheduled workflows in a public repository after 60 days without commits; re-enable it on the Actions tab if that happens.

Locally, the pre-commit hook runs the same gitleaks version with the same `.gitleaks.toml` on every commit ([CONTRIBUTING.md](../../CONTRIBUTING.md#one-time-setup)).

GitHub adds, once the repo owner switches them on (next section): Dependabot alerts and security updates, Dependabot version updates (`.github/dependabot.yml`), secret scanning with push protection, CodeQL code scanning, and private vulnerability reporting.

## Repository Settings (Repo Owner)

Contributors cannot change these, so the repo owner applies them once. In **Settings → Advanced Security** (called **Code security** or **Code security and analysis** on older pages):

| Setting | Set to |
|---|---|
| Private vulnerability reporting | **Enable** |
| Dependency graph | **Enabled** (default for public repositories; Dependabot needs it) |
| Dependabot → Dependabot alerts | **Enable** |
| Dependabot → Dependabot security updates | **Enable** |
| Dependabot → Grouped security updates | **Enable** |
| Dependabot → Dependabot version updates | Nothing to click: `.github/dependabot.yml` turns them on when it reaches `main` |
| Code scanning → CodeQL analysis | **Set up → Default**. Languages: **Python**, **JavaScript/TypeScript**, **GitHub Actions**. Query suite: **Default**. Then **Enable CodeQL**. |
| Secret Protection → Secret scanning | **Enable** (on by default for public repositories) |
| Secret Protection → Push protection | **Enable** |

The same with the GitHub CLI, as a repository admin:

```bash
repo=falakshah18/au-sports-booking
gh api --method PUT "repos/$repo/private-vulnerability-reporting"
gh api --method PUT "repos/$repo/vulnerability-alerts"          # Dependabot alerts
gh api --method PUT "repos/$repo/automated-security-fixes"      # Dependabot security updates
gh api --method PATCH "repos/$repo" --input - <<'JSON'
{ "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" } } }
JSON
gh api --method PATCH "repos/$repo/code-scanning/default-setup" --input - <<'JSON'
{ "state": "configured", "query_suite": "default",
  "languages": ["python", "javascript-typescript", "actions"] }
JSON
```

Check: the **Security** tab lists Dependabot, Code scanning (a completed CodeQL analysis) and Secret scanning as enabled, and **Insights → Dependency graph → Dependabot** shows the five entries from `dependabot.yml` with a recent check.

## Dependabot

`.github/dependabot.yml` checks four ecosystems (five entries) every Monday at 09:00 IST and keeps at most 5 open pull requests per entry (2 for the deploy tools). Minor and patch updates are grouped into one pull request per entry; a major update comes on its own, because it needs reading the changelog.

| Ecosystem | Directory | Cooldown (days) | Commit prefix, label |
|---|---|---|---|
| `uv` | `/backend` (`pyproject.toml`, `uv.lock`) | 7, major 14 | `chore(backend)`, `backend` |
| `npm` | `/frontend` (pnpm: `pnpm-lock.yaml`) | 7, major 14 | `chore(frontend)`, `frontend` |
| `npm` | `/.github/deploy-tools` (the deploy job's Firebase CLI, `package-lock.json`) | 7, major 14 | `chore(platform)`, `devops` |
| `docker` | `/backend`, `/deploy/nginx` (base images) | 7 | `chore(platform)`, `devops` |
| `github-actions` | `/` (`.github/workflows/`) | 7 | `chore(platform)`, `devops` |

- **Cooldown (25 Dec 2026):** a version update proposes a release only once it is 7 days old (14 for a major), so a hijacked release that the registry pulls within days never reaches a pull request. Without the setting GitHub waits 3 days. Security updates ignore the cooldown. zizmor in the `actionlint` job fails if an entry drops below 7 days. The frontend's own pnpm installs have no such delay yet (pnpm `minimumReleaseAge` in `frontend/pnpm-workspace.yaml`), nor does `uv lock` (`exclude-newer`): both are open follow-ups.
- Images inside workflow files (the CI PostgreSQL service, the nginx used to check its config) are pinned by digest, but no Dependabot ecosystem reads them: refresh them by hand ([ci-cd.md → Pinned tools and images](ci-cd.md#pinned-tools-and-images)).

- Every third-party action is pinned to a full commit SHA with a version comment (`uses: owner/action@<sha> # v1.2.3`); Dependabot updates the SHA and the comment together. Pin new actions the same way, looking the SHA up with `gh api repos/<owner>/<repo>/git/ref/tags/<tag>` (an annotated tag needs one more step: `gh api repos/<owner>/<repo>/git/tags/<sha>`).
- Base images: a new Python or Node.js release line is a deliberate upgrade (ADR-001: Python 3.13 in `pyproject.toml` and CI, Node 24 for the frontend), so Dependabot ignores Python minor/major and Node major updates. nginx even minor versions are the stable line (1.30 since April 2026) and odd ones mainline (1.31): close a mainline proposal with `@dependabot ignore this minor version`, and move to the next stable line when it is released, because nginx stops rebuilding the images of the previous one.
- Security updates (from the Dependabot alerts) are not limited by this file and arrive whenever an advisory is published.
- If Dependabot cannot update a lockfile (for example a pnpm release it does not support yet), it reports the error under **Insights → Dependency graph → Dependabot**; update by hand until it catches up.

## What Fails the Build, and Why

- **Python (any known vulnerability):** the runtime set is small (about 45 locked packages) and every one ships in the `api` image, so nothing is filtered. Dev tools (pytest, ruff, mypy) never ship and are left to the Dependabot alerts.
- **Frontend (HIGH and CRITICAL, production dependencies):** only `dependencies` end up in the bundle; build and test tools (Vite, Vitest, ESLint) run on developer machines and CI only, and their advisories reach us as Dependabot alerts. Lower severities are reported in the log but do not block.
- **Images (fixable HIGH and CRITICAL):** a vulnerability with no fixed package yet cannot be acted on, so it would only block every pull request; the weekly run fails as soon as a fix ships. Official base images are rebuilt only every few weeks, so the final stage of each Dockerfile applies the distribution's security fixes itself (`apt-get upgrade --with-new-pkgs` in `backend/Dockerfile`, `apk upgrade --ignore 'nginx*'` in `deploy/nginx/Dockerfile`, leaving the five nginx.org packages alone; `--ignore` takes one glob, and bare package names on that command line would become upgrade targets rather than exclusions), and the `api` image drops the system `pip`: the app runs from `/app/.venv`, and pip only brought its own vendored copies of urllib3, msgpack and setuptools. Nginx uses the official unprivileged image, runs as UID 101, and listens on container port 8080. A replacement `nginx.conf` (issue #9) must keep `listen 8080`, keep `pid` and every `*_temp_path` under `/tmp`, and must not set a `user` directive. Its root build context is restricted by `.dockerignore` to the frontend inputs and nginx files, so deployment secrets, Git history, and unrelated backend files are not sent to the builder. The scan builds with a freshly pulled base and no layer cache, so it sees what a build today would ship. The same holds on the VM: an image is only as patched as its last build, so rebuild with `docker compose build --pull --no-cache` to pick up new fixes.
- **Secrets (any finding):** a leaked credential in a public repository is exposed the moment it is pushed.
- **Dockerfile and Compose misconfigurations (warn only):** findings are visible but do not block merges, so review them instead of treating a green job as a clean scan. The nginx root-user finding is fixed by the unprivileged image and explicit `USER 101`. Trivy has no Docker Compose checks yet (its IaC coverage is Dockerfile, Kubernetes, Helm, Terraform, CloudFormation, Azure ARM and Ansible), so for Compose this job reports nothing; the credential split between Compose services is checked by the `docker-build` job in `backend.yml` instead ([security.md](../04-engineering/security.md#database-roles)).

## Adding an Exception

Fix first: upgrade the package (`uv lock --upgrade-package <name>` in `backend/`, `pnpm update <name>` in `frontend/`), take the Dependabot pull request, or rebuild on a newer base image. Add an exception only when no fixed release exists yet or the vulnerable code cannot be reached in this application (say which), and always with a reason and a review date at most 3 months ahead. `.github/CODEOWNERS` assigns the scanner workflow and helpers, allowlists, security policy, Docker build context, nginx build/runtime configuration, and the deploy workflow, its Firebase CLI lockfile (`.github/deploy-tools/`) and the list of who may skip the deploy gate (`.github/scripts/skip-gate-users.txt`) to `@falakshah18`; the rest of the DevOps owner entries are placeholders. Code-owner review is enforced only when the proposed branch ruleset is active.

- **Python:** a line in `PIP_AUDIT_EXCEPTIONS` in `security.yml`, for example `GHSA-xxxx-xxxx-xxxx 2027-03-15 no fixed release yet; we never parse untrusted input with it`. `PYSEC-`, `GHSA-` and `CVE-` IDs all work.
- **Frontend:** the same format in `PNPM_AUDIT_EXCEPTIONS`, with the `GHSA-` ID from the audit output. Do not use `pnpm audit --ignore` locally: pnpm 12 writes the ID into `frontend/pnpm-workspace.yaml` (`audit.ignore`), where it would never expire, and the `frontend-deps` job refuses that key.
- **Images:** an entry in `.trivyignore`: a comment line with the reason, who checked it and when, then `CVE-YYYY-NNNNN exp:YYYY-MM-DD`. An entry without `exp:` fails the job.

The workflow validates exception dates before scanning: dependency exceptions cannot be more than 3 months ahead, and `.trivyignore` entries need a non-empty reason comment, a valid future `exp:` date no more than 3 months ahead, and a unique ID. A dependency exception remains active through its review-by date in India time and stops applying the following day (`.github/scripts/scan-exceptions.sh` drops it with a warning). Trivy treats an image exception's `exp:` date as expired from 00:00 UTC on that date, so the validator rejects the current UTC date as well as earlier dates; the scan then fails until someone re-checks the issue and either fixes it or moves the expiry.

## When gitleaks Finds Something

The job summary lists each finding (rule, file, line, commit) with the value redacted; the redacted SARIF report is attached as the `gitleaks-results.sarif` artifact. Treat every finding as real until shown otherwise.

- **A real secret:** rotate it first ([security.md → Secrets Handling](../04-engineering/security.md#secrets-handling)), because it stays readable in forks, pull request refs and caches even after the history is rewritten. Then remove it from history with `git filter-repo`; that needs a force push to `main`, which the proposed ruleset forbids, so the repo owner coordinates it.
- **A fake value in backend tests:** say so in the line: keep ruff's `# noqa: S105`/`S106` marker or put `fake`, `dummy`, `test` or `example` in the name ([`.gitleaks.toml`](../../.gitleaks.toml)). Other rules (AWS, GitHub, Google keys, private keys) still apply to tests: use a value that does not match a real key format.
- **Any other false positive:** add `gitleaks:allow` in a comment at the end of that line. For a finding in an old commit that cannot change, add its fingerprint (`<commit>:<path>:<rule-id>:<line>`, shown in the job log) to `.gitleaksignore` at the repository root, with a `#` comment line above it giving the reason.

Never widen `.gitleaks.toml` to a whole directory or rule to silence a finding.

## When a Scan Fails on `main` or in the Weekly Run

A new advisory can turn `main` red without any code change. Open an issue labelled `security` (P0 for a CRITICAL one), then fix it as in [Adding an Exception](#adding-an-exception); Dependabot security updates often have the pull request ready already. Pull requests opened meanwhile fail the same check, so the fix comes first.

## Proving the Scanners Work

Once, after this workflow is on `main`, on a throwaway branch with a draft pull request (delete both afterwards):

1. **Secrets:** add a fake AWS-style access key to a file outside `backend/tests/`, for example `deploy/leak-test.txt` with `aws_access_key_id = AKIA` followed by 16 random characters from `A-Z` and `2-7` (`AKIAIOSFODNN7EXAMPLE` will not do: gitleaks ignores AWS's documentation example). `secrets` must fail. Push protection may block the push first, which also proves it works; allow it as a test.
2. **Python:** `uv add 'jinja2==2.11.2'` in `backend/`. `python-deps` must fail.
3. **Frontend:** `pnpm add lodash@4.17.20` in `frontend/`. `frontend-deps` must fail.
4. **Images:** in `deploy/nginx/Dockerfile`, go back to `FROM nginx/nginx-unprivileged:1.28-alpine` and delete the `apk upgrade` line. `images (nginx)` must fail: that image is no longer rebuilt and its nginx, OpenSSL and brotli packages have fixable CRITICAL vulnerabilities. (The first CI run of #184, before the Dockerfile fixes, already showed this for both images.)

## Limits

- pip-audit reads PyPI's advisory feed (the PyPA advisory database); Dependabot alerts use the GitHub Advisory Database and cover dev dependencies too.
- On a pull request, gitleaks-action asks the API for the pull request's commits and reads only the first page (30 commits). Longer pull requests are covered by the scan of the squash-merged commit on `main` and by the weekly full-history scan.
- If the repository moves to an organisation, gitleaks-action needs a licence key (`GITLEAKS_LICENSE`): replace that step with the `gitleaks` binary or the `ghcr.io/gitleaks/gitleaks` image at the same version, running `gitleaks git --redact` over the pull request's commit range.
- No job uploads SARIF to code scanning, so none needs `security-events: write`; results are in the job logs and summaries, and CodeQL fills the code scanning tab. A job that uploads SARIF later gets `security-events: write` on that job only, and skips the upload on pull requests from forks (their token is read-only).
- The `actionlint` job lints every workflow since 25 Dec 2026 (before, only `security.yml` and `deploy.yml`). zizmor runs `--offline`, so its online audits (known-vulnerable actions, impostor commits) do not run; every action is SHA-pinned and Dependabot alerts cover known-vulnerable ones. `shellcheck` over `deploy/**/*.sh` runs in the `lint` job of `backend.yml`.
