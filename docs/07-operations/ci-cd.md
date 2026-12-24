# CI and deploy pipeline

How code is checked on GitHub and how it reaches production. The deploy itself is `deploy/gcp/deploy.sh`; the Google Cloud side is described in [deploy/gcp/README.md](../../deploy/gcp/README.md). Repository: `falakshah18/au-sports-booking`. Written 20 Dec 2026.

Not verified: the deploy workflow and `deploy/gcp/setup-github-deploy.sh` were checked with `actionlint` and `shellcheck` and against the GitHub API, but have not run against the live Google Cloud project (needs gcloud access and the one-time setup below). Expect to fix a missing permission on the first run; the error message names it. The supply-chain hardening of 25 Dec 2026 (Firebase CLI from a lockfile before sign-in, the stricter `skip_gate`, digest-pinned CI images, no persisted checkout token, Dependabot cooldown) was checked with actionlint 1.7.12, zizmor 1.33.1 and the regression scripts in `.github/scripts/`; its first real run is the next push to `main` and the next deploy.

## Workflows

All are in `.github/workflows/`. Times are measured on recent runs on `main` (Dec 2026).

| Workflow | Runs on | What it checks | Time | Needed to merge a PR | Needed to deploy |
|---|---|---|---|---|---|
| `backend.yml` (`backend`) | PR and push to `main`, only when `backend/**`, `deploy/**`, `docker-compose*.yml`, the workflow itself, or the few frontend and docs files its parity tests read change | `lint` (ruff, mypy, shellcheck of the scripts in `deploy/postgres/init`, `deploy/nginx` and `deploy/gcp`), `test` (pytest with PostgreSQL, migrations, roles, seed), `docker-build` (compose credentials check, nginx config and headers, image build) | 9 to 13 min (`test` is stopped after 25) | Yes: `lint`, `test`, `docker-build` | Yes, when it ran |
| `frontend.yml` (`Frontend`) | PR and push to `main`, only when `frontend/**` changes | `Lint, typecheck, test, build`, then the production bundle checks (no developer sign-in, no mock backend, performance budget) | 2.5 to 3.5 min | Yes | Yes, when it ran |
| `e2e.yml` (`E2E`) | Every PR and every push to `main` | `Playwright`: browser tests against the compose stack (real API, database, worker, Mailpit) | 7 to 9 min | Not in the proposed ruleset (see [CONTRIBUTING.md](../../CONTRIBUTING.md)); recommended | Yes, always. It is also the trigger |
| `security.yml` (`security`) | Every PR, every push to `main`, Monday 08:30 IST, and by hand | `python-deps`, `frontend-deps`, `secrets`, `images (api)`, `images (nginx)`, `actionlint` (actionlint and zizmor over every workflow and `dependabot.yml`, shellcheck, the helper scripts' regression tests), `trivy-config (warn only)`. Details: [security-scanning.md](security-scanning.md) | 1 to 2 min | Yes, all but `trivy-config` | Yes, always |
| `deploy-tools.yml` (`deploy-tools`) | PR and push to `main`, only when `.github/deploy-tools/**`, its install script, `deploy.yml` or the workflow itself change | `firebase-cli`: installs the Firebase CLI exactly as the deploy job does (lockfile, install scripts off) and checks it starts and loads its deploy code | under 1 min | No | Yes, when it ran |
| `backend-soak.yml` (`backend-soak`) | Push to `main` when `backend/**` changes, by hand, and PRs that edit the soak tests | Long randomised concurrency runs (`pytest -m soak`) | about 1 min | No | Yes, when it ran |
| `backend-nightly.yml` | 03:00 IST every night and by hand | The whole concurrency suite, 5 repeats | about 2 min | No | No (not tied to a commit on `main`) |
| `deploy.yml` (`deploy`) | After `E2E` finishes on a push to `main`, and by hand | The gate, then the deploy (below) | gate: up to 40 min of waiting; deploy: not measured yet | No | It is the deploy |

Because `backend.yml`, `frontend.yml` and `backend-soak.yml` have `paths` filters, a docs-only push does not start them. A required status check that never runs blocks a pull request, so the ruleset in CONTRIBUTING.md has a caveat about this. Deploys avoid the problem with the gate below.

## How the deploy gate works

`deploy.yml` has two jobs.

1. **`gate`** starts when `E2E` has finished with `success` on a push to `main` (a pull request or a scheduled run does not count). It then looks at the commit that was tested and loops every 30 seconds, for at most 40 minutes:
   - It lists every workflow run for that commit (push events, latest run of each workflow) and every check run, with the GitHub API (`actions/runs?head_sha=...`, `commits/{sha}/check-runs`, `commits/{sha}/status`).
   - Any run or check that finished with a result other than `success`, `skipped` or `neutral` fails the gate: nothing is deployed.
   - Anything still queued or running makes it wait.
   - `E2E` and `security` must exist for the commit. A commit they have not run on is treated as untested, not as passed.
   - Before all of that, and again once everything has passed, it compares the commit with the current head of `main`. If `main` has moved on, this run exits without deploying: the newer commit has its own run, and deploying the older one would put old code live.
2. **`deploy`** runs only if the gate passed. It checks out that exact commit and checks again that it is still the head of `main` (so "Re-run failed jobs" on an old run never puts older code live). It writes `deploy/gcp/production.env` from repository variables and installs the Firebase CLI from `.github/deploy-tools/package-lock.json` with install scripts off. Only then does it sign in to Google Cloud and run `./deploy/gcp/deploy.sh`: build the image with Cloud Build, run the `migrate` job, deploy the `api` service, update and run the `worker-tick` scheduler job, build the SPA and deploy Firebase Hosting, then the smoke test (`GET /api/v1/health` must answer 200).

Safeguards:

- **Environment `production`.** The deploy job runs in a GitHub environment of that name, so reviewers and a branch restriction can be added in the repository settings.
- **No stored key.** Google Cloud sign-in uses Workload Identity Federation. The pool accepts a token only from this repository, the `main` branch and the `production` environment (`deploy/gcp/setup-github-deploy.sh`).
- **Never two at once, never cancelled.** All runs share the concurrency group `deploy-production` with `cancel-in-progress: false`. A run that is waiting is replaced by a newer waiting run; a running deploy is always allowed to finish.
- **Least privilege.** The workflow has `contents: read`; only the deploy job also has `id-token: write`. Third-party actions are pinned to commit SHAs.
- **Nothing installed while signed in.** The Firebase CLI and its ~580 dependencies come from a committed lockfile (each tarball checked against its sha512) with every install script off, and are installed before the Google Cloud sign-in step. Before 25 Dec 2026 the job ran `npm install --global firebase-tools@16.0.1` after signing in, resolving the dependencies fresh with install scripts on.
- **No token left in the checkout.** Every `actions/checkout` sets `persist-credentials: false`: no job pushes, so none needs the token in `.git/config`.
- **Secrets are not in GitHub.** The database URLs, `JWT_SECRET` and the SMTP password stay in Google Secret Manager; `deploy.sh` passes Cloud Run only their names. GitHub holds only non-secret repository variables.
- **Every push to `main` redeploys,** including a docs-only one: the image is rebuilt, the (idempotent) migrations run again and the site is republished.

Limits to know about:

- A migration runs before the new api starts, and a deploy does not undo it. A failed deploy after the migration step leaves the database one step ahead of the old api.
- If E2E passes but another check fails or is cancelled (a security job, or the backend `test` job stopped by its time limit) and is later re-run green, nothing redeploys by itself (the trigger was E2E). Re-run that commit's `deploy` run, or start a manual run. This happened on 22 Dec 2026: the backend `test` job on the push for #335 ran past its old 15-minute limit; the re-run passed in 12 minutes and the deploy was re-run by hand. The limit is now 25 minutes.
- The SPA is still built inside `deploy.sh`, after the sign-in: `pnpm install --frozen-lockfile` (lockfile and integrity checked; only `msw` may run a build script) and the Vite build run frontend packages while the Google credential exists. Moving the build before the sign-in needs a change to `deploy.sh`.
- Code in this repository can only make skipping the gate harder; a person with write access can still change `deploy.yml` on `main`. Required reviewers on the `production` environment (one-time setup, step 2) are what make every deploy, skipped gate or not, wait for a second person.

## One-time setup

Do these in order. `<owner>/<repo>` is `falakshah18/au-sports-booking` today.

**1. Google Cloud (a project Owner, once).** `setup.sh` must already have run ([deploy/gcp/README.md](../../deploy/gcp/README.md)). Then:

```bash
gcloud auth login
./deploy/gcp/setup-github-deploy.sh
# another repository: GITHUB_REPO=<owner>/<repo> ./deploy/gcp/setup-github-deploy.sh
```

It creates the Workload Identity pool `github`, the provider `github-actions` (restricted to the repository, `main` and the `production` environment) and the service account `github-deploy`, grants the roles listed at the top of the script, and prints the two variable values for step 3. It can be run again safely. If a Cloud Build source bucket does not exist yet, it says so: run `./deploy/gcp/deploy.sh --only backend` once by hand, then run the script again.

**2. GitHub environment.** Settings > Environments > New environment, name `production`. Under Deployment branches choose Selected branches and add `main`. To have a person approve every deploy, tick Required reviewers and add them (recommended: it is the only setting that also stops a deploy with the gate skipped, or a re-run, from going out on one person's say). The same from the command line (replace the reviewer id; `gh api users/<login> --jq .id` gives it):

```bash
gh api --method PUT repos/<owner>/<repo>/environments/production --input - <<'JSON'
{ "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true } }
JSON
gh api --method POST repos/<owner>/<repo>/environments/production/deployment-branch-policies -f name=main
```

**3. Repository variables.** Settings > Secrets and variables > Actions > Variables (not Secrets: none of these is secret). Use the same values as `deploy/gcp/production.env`:

```bash
gh variable set GCP_WORKLOAD_IDENTITY_PROVIDER --repo <owner>/<repo> --body '<printed by the script>'
gh variable set GCP_DEPLOY_SERVICE_ACCOUNT     --repo <owner>/<repo> --body '<printed by the script>'
gh variable set GOOGLE_CLIENT_ID               --repo <owner>/<repo> --body '<OAuth client id>'
gh variable set SUPER_ADMIN_EMAILS             --repo <owner>/<repo> --body '<comma separated addresses>'
gh variable set SMTP_USERNAME                  --repo <owner>/<repo> --body '<sending mailbox>'
gh variable set SMTP_FROM                      --repo <owner>/<repo> --body 'Ahmedabad University Sports Booking <sending mailbox>'
gh variable set PRIVACY_CONTACT_EMAIL          --repo <owner>/<repo> --body '<one plain address>'
# optional
gh variable set SMTP_REPLY_TO                  --repo <owner>/<repo> --body '<inbox the office reads>'
gh variable set SUPER_ADMIN_PERSONAL_DOMAINS   --repo <owner>/<repo> --body 'gmail.com'
gh variable set EMAIL_DAILY_LIMIT              --repo <owner>/<repo> --body '1500'
# Optional. 'true' switches on the campus check for student bookings (ADR-021); unset means off.
gh variable set GEOFENCE_ENABLED             --repo <owner>/<repo> --body 'true'
# Optional. Logins besides the repository owner who may skip the test gate (comma separated).
gh variable set DEPLOY_SKIP_GATE_USERS       --repo <owner>/<repo> --body '<login>,<login>'
```

The deploy stops with a message naming any required variable that is empty. The meaning of each one is in [deploy/gcp/README.md](../../deploy/gcp/README.md) and `deploy/gcp/production.env.example`.

**4. Branch protection.** Apply the ruleset in [CONTRIBUTING.md](../../CONTRIBUTING.md#branch-protection-proposal-for-the-repo-owner), so nothing reaches `main` (and so production) without review and passing checks. Consider adding `Playwright` to the required checks.

**5. Prove it.** Actions > deploy > Run workflow on `main`. Watch the gate list the workflows it waits for, approve the deploy if reviewers are set, and open https://sportsbooking-ahduni.web.app when it ends. After that, a merge to `main` deploys by itself.

## Run a deploy by hand

- **From GitHub:** Actions > deploy > Run workflow, branch `main`. It runs the gate and the same deploy job. It still deploys only the head of `main`.
- **Skip the wait for tests (`skip_gate`)** is for an emergency redeploy of a commit whose checks are not finished, because it ships code that may not have been tested. Since 25 Dec 2026 (`.github/scripts/check-skip-gate.sh`, tests in `test-skip-gate.sh`) the gate job refuses it, and nothing is deployed, unless all of these hold:
  - it is a manual run from `main`;
  - the person who started or re-ran the run is the repository owner or a login in the repository variable `DEPLOY_SKIP_GATE_USERS` (comma separated; only an admin can change variables). Apps and bots are always refused;
  - "Why the tests cannot wait" (`skip_gate_reason`) holds 15 to 200 characters of plain ASCII on one line, without `` ` ``, `<` or `>`.

  An accepted request is recorded on the run as a warning annotation ("Deploy gate skipped") and in the gate job's summary, with who and why; the deploy job's summary says the gate was skipped. A re-run of the deploy job checks the person again. Annotations and summaries are kept for the repository's log retention (90 days by default). If the owner is not available in an emergency, deploy by hand from a laptop (below).
- **From a laptop:** `./deploy/gcp/deploy.sh` (or `--only backend` / `--only hosting`) with `gcloud` and `firebase` signed in, and `deploy/gcp/production.env` filled in. Steps and prerequisites: [deploy/gcp/README.md](../../deploy/gcp/README.md).

## Pinned tools and images

| What | Where | Kept current by |
|---|---|---|
| Firebase CLI used by the deploy job | `.github/deploy-tools/package.json` (exact version) and `package-lock.json` (every dependency, with its sha512); installed by `.github/scripts/install-deploy-tools.sh` | Dependabot (`npm`, `/.github/deploy-tools`), after a 7-day cooldown. The `deploy-tools` workflow installs and starts the new version on the pull request |
| Actions | `uses: owner/action@<sha> # vX.Y.Z` in every workflow | Dependabot (`github-actions`) |
| PostgreSQL service of `backend`, `backend-soak`, `backend-nightly` | `image: postgres:16-alpine@sha256:<digest> # 16-alpine on <date>` | By hand (below) |
| nginx used to check the config in `backend`'s `docker-build` job | `NGINX_IMAGE` in `backend.yml` | By hand, together with the `FROM` line of `deploy/nginx/Dockerfile` when it moves to a new nginx line |
| actionlint and zizmor in `security`'s `actionlint` job | `rhysd/actionlint:<version>@sha256:...`, `ghcr.io/zizmorcore/zizmor:<version>@sha256:...` | By hand |

**Firebase CLI install scripts.** The deploy runs `npm ci --ignore-scripts`. In the 16.0.1 tree only two packages have one: `protobufjs` (its postinstall only prints a version-scheme warning) and `re2` (optional; its install script downloads a prebuilt native binary from GitHub or compiles one). Without `re2`, `superstatic` falls back to JavaScript regular expressions inside a `try`/`catch`. That code path is used by `firebase serve` and emulators, not by a Hosting deploy, which uploads files and leaves rewrites to Firebase. The `deploy-tools` workflow checks that `firebase --version` and `firebase deploy --help` (which loads the whole deploy command, superstatic included) work with re2 unbuilt.

**Raise the Firebase CLI by hand** (Dependabot normally does it): in `.github/deploy-tools/`, set the exact version in `package.json`, then `npm install --package-lock-only --ignore-scripts` and commit both files. `npm ci` fails if they disagree.

**Refresh an image digest.** Dependabot's `docker` ecosystem reads Dockerfiles (and Kubernetes manifests), and `github-actions` only `uses:` lines, so neither updates an image inside a workflow. Renovate can, if the owner installs it. Until then, every few months or when an image has a fix you need:

```bash
docker buildx imagetools inspect postgres:16-alpine --format '{{.Manifest.Digest}}'
docker buildx imagetools inspect nginx/nginx-unprivileged:1.31-alpine --format '{{.Manifest.Digest}}'
```

Put the digest after `@` in each workflow that uses the image, update the date in the comment, and let the pull request's CI prove it. The `zizmor` step fails if a service or job container image is not pinned by digest (it does not read `docker run` lines, so keep `NGINX_IMAGE` and the scanner images pinned by review).

## Roll back

The pipeline always deploys the newest commit on `main`, so a rollback has two parts: put the old version live, then stop the next push from undoing it (revert the bad commit on `main`, or disable auto-deploy below until the fix merges).

| What | How |
|---|---|
| api (Cloud Run) | `gcloud run revisions list --service api --region asia-south1`, then `gcloud run services update-traffic api --region asia-south1 --to-revisions <previous-revision>=100` |
| Site (Hosting) | Firebase console > Hosting > release history > Roll back |
| Database | A deploy never runs a downgrade. If a migration is the problem, restore a Cloud SQL backup (commands in the Operations table of [deploy/gcp/README.md](../../deploy/gcp/README.md)) or fix it with a new migration. Restoring loses later bookings |

Roll the api and the site back together when a change touched both, or the page and the API will disagree.

## Turn off automatic deploys

Pick one; the first is the least drastic.

- **Pause:** Actions > deploy > the `...` menu > Disable workflow. Enable it again the same way.
- **Approval before every deploy:** add Required reviewers to the `production` environment. Runs then wait for a person.
- **Cut access:** delete the repository variable `GCP_WORKLOAD_IDENTITY_PROVIDER` (the deploy then fails at its variable check, before it signs in to Google Cloud), or disable the provider: `gcloud iam workload-identity-pools providers update-oidc github-actions --location global --workload-identity-pool github --disabled`.

## What AU must change when it takes over

1. **Repository.** Transfer it to an AU account or organisation (Settings > General > Transfer), or fork it. Then replace `falakshah18` with AU's owner in `.github/CODEOWNERS` and fill the commented `<...>` lines there, in `SECURITY.md` and in the links in the docs that name the repository.
2. **Workload Identity binding.** The binding trusts one repository name. After a transfer run `GITHUB_REPO=<new-owner>/<repo> ./deploy/gcp/setup-github-deploy.sh`, update the two `GCP_*` variables, and remove the old repository's binding:
   `gcloud iam service-accounts remove-iam-policy-binding github-deploy@<project>.iam.gserviceaccount.com --role roles/iam.workloadIdentityUser --member "principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/github/attribute.repository/falakshah18/au-sports-booking"`
3. **Environment and variables.** Recreate the `production` environment and the repository variables in the new repository (they do not move with a fork), and add AU's reviewers to the environment. Under an organisation the "repository owner" is the organisation, not a person, so nobody may skip the test gate until `DEPLOY_SKIP_GATE_USERS` lists the people who may.
4. **Billing and project.** Move the Google Cloud project's billing to an AU billing account and add AU's owners in IAM and Firebase before removing developer access. A new project needs new names in `deploy/gcp/config.env` (`PROJECT_ID`), `.firebaserc`, `firebase.json` (the Cloud Run `serviceId` and region) and the site URL used in `deploy.yml`, and a repeat of `setup.sh`.
5. **GitHub features.** Dependabot, secret scanning and private vulnerability reporting ([security-scanning.md](security-scanning.md#repository-settings-repo-owner)). Under an organisation the `secrets` job needs a gitleaks licence key or a different step (also in security-scanning.md).
6. **Interim settings.** The Super admin, the sending mailbox and the privacy contact are interim: [LAUNCH_CHECKLIST.md](../LAUNCH_CHECKLIST.md). Update the matching repository variables when they change; the next deploy applies them.
