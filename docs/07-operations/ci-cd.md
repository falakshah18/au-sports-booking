# CI and deploy pipeline

How code is checked on GitHub and how it reaches production. The deploy itself is `deploy/gcp/deploy.sh`; the Google Cloud side is described in [deploy/gcp/README.md](../../deploy/gcp/README.md). Repository: `falakshah18/au-sports-booking`. Written 20 Dec 2026.

Not verified: the deploy workflow and `deploy/gcp/setup-github-deploy.sh` were checked with `actionlint` and `shellcheck` and against the GitHub API, but have not run against the live Google Cloud project (needs gcloud access and the one-time setup below). Expect to fix a missing permission on the first run; the error message names it. The supply-chain hardening of 25 Dec 2026 (Firebase CLI from a lockfile before sign-in, the stricter `skip_gate`, digest-pinned CI images, no persisted checkout token, Dependabot cooldown) was checked with actionlint 1.7.12, zizmor 1.33.1 and the regression scripts in `.github/scripts/`. The follow-up the same day (the gate moved into `deploy-gate.sh` with tests, job-level concurrency with `deploy-production` on the deploy job only, the skip list in a file, the Firebase CLI no longer run during its install) was checked with actionlint 1.7.12, shellcheck and the regression scripts, but not with zizmor (the `security` job runs it on the pull request). The first real run of both is the next push to `main` and the next deploy. The gate change made later the same day (a workflow a commit did not start is judged by its newest earlier run, a gate whose commit was superseded still fails on a real failure, a deploy job that finds `main` moved on fails, and check runs of scheduled and manual runs no longer count) was checked with `test-deploy-gate.sh` in a Linux container, shellcheck, actionlint 1.7.12 and the shapes of real GitHub API answers for this repository, but not with zizmor and not yet on a real push.

## Workflows

All are in `.github/workflows/`. Times are measured on recent runs on `main` (Dec 2026).

| Workflow | Runs on | What it checks | Time | Needed to merge a PR | Needed to deploy |
|---|---|---|---|---|---|
| `backend.yml` (`backend`) | PR and push to `main`, only when `backend/**`, `deploy/**`, `docker-compose*.yml`, the workflow itself, or the few frontend and docs files its parity tests read change | `lint` (ruff, mypy, shellcheck of the scripts in `deploy/postgres/init`, `deploy/nginx` and `deploy/gcp`), `test` (pytest with PostgreSQL, migrations, roles, seed), `docker-build` (compose credentials check, nginx config and headers, image build) | 9 to 13 min (`test` is stopped after 25) | Yes: `lint`, `test`, `docker-build` | Yes: its newest run on the commit, or on the nearest earlier commit when the commit did not start it |
| `frontend.yml` (`Frontend`) | PR and push to `main`, only when `frontend/**` or the workflow itself changes | `Lint, typecheck, test, build`, then the production bundle checks (no developer sign-in, no mock backend, performance budget). Since 25 Dec 2026 also `Playwright, mock backend (<project>)`, one job per project of `playwright.mocks.config.ts` (`android-chromium`, `iphone-webkit`, `desktop-chromium`), side by side: the specs that need no Docker stack, against `pnpm dev:mocks` | `Lint, typecheck, test, build`: 2.5 to 3.5 min. Mock backend jobs: not measured on CI yet (about 10 min each locally); each is stopped after 30 | Yes: `Lint, typecheck, test, build`. The mock backend jobs are not in the proposed ruleset | Yes, every job: its newest run on the commit, or on the nearest earlier commit when the commit did not start it |
| `e2e.yml` (`E2E`) | Every PR and every push to `main` | `Playwright`: browser tests against the compose stack (real API, database, worker, Mailpit) | 7 to 9 min | Not in the proposed ruleset (see [CONTRIBUTING.md](../../CONTRIBUTING.md)); recommended | Yes, its run on the commit itself. It is also the trigger |
| `security.yml` (`security`) | Every PR, every push to `main`, Monday 08:30 IST, and by hand | `python-deps`, `frontend-deps`, `secrets`, `images (api)`, `images (nginx)`, `actionlint` (actionlint and zizmor over every workflow and `dependabot.yml`, shellcheck, the helper scripts' regression tests), `trivy-config (warn only)`. Details: [security-scanning.md](security-scanning.md) | 1 to 2 min | Yes, all but `trivy-config` | Yes, its push run on the commit itself; and the `secrets` job of its push runs on earlier commits (a weekly or manual run, which scans the whole history, can stand in for those) |
| `deploy-tools.yml` (`deploy-tools`) | PR and push to `main`, only when `.github/deploy-tools/**`, its install script, `deploy.yml` or the workflow itself change | `firebase-cli`: installs the Firebase CLI exactly as the deploy job does (lockfile, install scripts off) and checks it starts and loads its deploy code | under 1 min | No | Yes: its newest run on the commit, or on the nearest earlier commit when the commit did not start it |
| `backend-soak.yml` (`backend-soak`) | Push to `main` when `backend/**` changes, by hand, and PRs that edit the soak tests | Long randomised concurrency runs (`pytest -m soak`) | about 1 min | No | Yes: its newest run on the commit, or on the nearest earlier commit when the commit did not start it |
| `backend-nightly.yml` | 03:00 IST every night and by hand | The whole concurrency suite, 5 repeats | about 2 min | No | No: it runs on the head of `main`, but the gate does not count its check runs |
| `deploy.yml` (`deploy`) | After `E2E` finishes on a push to `main`, and by hand | The gate, then the deploy (below) | gate: up to 40 min of waiting; deploy: not measured yet | No | It is the deploy |

Because `backend.yml`, `frontend.yml`, `backend-soak.yml` and `deploy-tools.yml` have `paths` filters, a docs-only push does not start them. A required status check that never runs blocks a pull request, so the ruleset in CONTRIBUTING.md has a caveat about this. For a deploy, the gate below judges such a workflow by its newest run on an earlier commit instead, because that run tested the code the push ships.

Concurrency: `E2E`, `backend`, `Frontend`, `backend-soak` and `deploy-tools` cancel an older run of the same workflow on the same branch when a newer one starts, on pull requests and on `main` alike. That is safe for the deploy gate: the newer run tests the newer commit's whole tree, which holds the older commit's code, and the gate takes the newer run. `security` cancels older runs only on pull requests. On `main` each push run has a concurrency group of its own (since 26 Dec 2026), so it always runs to the end, because its `secrets` job scans only that push's commits and the gate needs every one of those scans. `cancel-in-progress: false` alone would not do: GitHub keeps one waiting run per group, so a third quick push would replace the second while it waits. Weekly and manual `security` runs do not cancel each other. `test-deploy-workflow.sh` checks `security.yml`'s concurrency.

## How the deploy gate works

`deploy.yml` has two jobs.

1. **`gate`** starts when `E2E` has finished with `success` on a push to `main` (a pull request or a scheduled run does not count). It then looks at the commit that was tested and loops every 30 seconds, for at most 40 minutes:
   - It reads the newest 100 push runs on `main` (`actions/runs?branch=main&event=push`, one page) and takes, for each workflow, the newest run on the commit itself or on an earlier commit in its history (asked once per commit, with `compare/{run's commit}...{commit}`). A workflow with a `paths` filter that the commit did not start (`backend`, `Frontend` with its mock backend jobs, `backend-soak`, `deploy-tools`) is judged by its newest earlier run, because the commit ships the code that run tested: a failure there blocks the commit, and a run still going makes it wait. Runs on commits outside the history (a newer commit, or one a force push left behind) do not count, nor do the earlier runs of a workflow whose file is not in the commit (`contents/.github/workflows?ref={commit}`): a deleted workflow, or a renamed one (a rename makes it a new workflow), can never run again, and GitHub keeps listing it as active, so its state cannot tell. An earlier run cannot vouch for the commit if GitHub skipped a push after it: the same compare lists the commits in between, and one whose message holds `[skip ci]`, `[ci skip]`, `[no ci]`, `[skip actions]`, `[actions skip]` or a `skip-checks: true` trailer, and that has no `E2E` or `security` run of its own, fails the gate (since 26 Dec 2026).
   - `E2E` and `security` run on every push, so only their runs on the commit itself count, and both must exist. A commit they have not run on is treated as untested, not as passed.
   - On a push, `security`'s `secrets` job scans only the commits of that push (the weekly and manual runs scan the whole history), so a secret it found on an earlier commit is not found again. The gate therefore also reads `security`'s push runs on earlier commits, back to the oldest in those 100 runs: if one's `secrets` job did not pass (failed, or cancelled before it scanned), or GitHub skipped a push in between, the gate fails, unless a weekly or manual `security` run on the commit or after that push passed its `secrets` job (since 26 Dec 2026).
   - A workflow that is turned off (Actions > the workflow > Disable workflow, which needs no commit) still counts with every run it has: a failed run on the commit, or on the earlier commit the gate takes, still blocks. If it did not run on the commit, the gate fails at once and names it, because no run can vouch for the commit. Before 26 Dec 2026 the gate dropped every run of a turned-off workflow, so turning off a failed workflow let its failing code deploy.
   - Check runs (`commits/{sha}/check-runs`) count only when they belong to the commit's own push runs or come from an app other than GitHub Actions. The nightly `backend-nightly` run, a weekly or manual `security` run and Dependabot also leave check runs on the head of `main`; they never block a deploy. The combined commit status (`commits/{sha}/status`) counts as well.
   - Any run or check that finished with a result other than `success`, `skipped` or `neutral` fails the gate: nothing is deployed. While the commit is the head of `main`, a cancelled run counts as failed. The error names the workflow and, for an earlier run, the commit it ran on.
   - Anything still queued or running makes it wait.
   - Before all of that, and after every poll, it compares the commit with the current head of `main`. Once `main` has moved on, this run deploys nothing: the newer commit has its own run, and deploying the older one would put old code live. If one of this commit's runs or checks failed, the gate still fails, and its error says that `main` moved on too. If nothing failed, or a newer push only cancelled a run (`backend`, `Frontend`, `backend-soak` and `deploy-tools` cancel the older commit's runs on `main`; see Concurrency above), it stops without failing. A gate that finds `main` already moved on when it starts stops at once, without reading the checks.
   - When it passes, it lists the run it counted for each workflow (with the commit, for an earlier run); under "Not checked", the workflows in the commit with no push run on it or before it among those 100 runs (`backend-nightly` always, being scheduled), marked when turned off; and the workflows whose earlier runs it did not count because their file is gone.
   - A poll costs 4 API requests (the push runs, the check runs, the commit status, the head of `main`); the workflow list, the workflow files, each compare (every page), and the jobs of an earlier `security` run that did not pass are read once per run, and `security`'s full scans only when an earlier push is not covered. `GITHUB_TOKEN` allows 1,000 requests an hour per repository, for all jobs together, and a gate polls at most 80 times.
   - The logic is in `.github/scripts/deploy-gate.sh`, with regression tests in `test-deploy-gate.sh` (a fake GitHub API).
2. **`deploy`** runs only if the gate passed. It joins the concurrency group `deploy-production` and waits there while another run's deploy is running. Once it holds the group it checks out that exact commit and checks again that it is still the head of `main`. If not (main moved on while it waited, or it is a late "Re-run failed jobs"), it deploys nothing, says so in its summary and fails: a green job in the `production` environment would make GitHub record a successful deployment, with the site's address, of a commit that was never deployed. The newer commit's own run deploys `main`. It never deploys a commit other than the one its gate checked, so an approval on the `production` environment always covers the commit the run shows. Then it writes `deploy/gcp/production.env` from repository variables and installs the Firebase CLI from `.github/deploy-tools/package-lock.json` with install scripts off. Only then does it sign in to Google Cloud and run `./deploy/gcp/deploy.sh`: build the image with Cloud Build, run the `migrate` job, deploy the `api` service, update and run the `worker-tick` scheduler job, build the SPA and deploy Firebase Hosting, then the smoke test (`GET /api/v1/health` must answer 200).

Safeguards:

- **Environment `production`.** The deploy job runs in a GitHub environment of that name, so reviewers and a branch restriction can be added in the repository settings. Google Cloud accepts only tokens from jobs in that environment (next point), so no workflow change can deploy without passing its reviewers.
- **No stored key.** Google Cloud sign-in uses Workload Identity Federation. The pool accepts a token only from this repository, the `main` branch and the `production` environment (`deploy/gcp/setup-github-deploy.sh`).
- **Never two at once, never cancelled.** There is no workflow-level concurrency; each job sets its own. Only the deploy job is in the concurrency group `deploy-production`, with `cancel-in-progress: false`: a running deploy is always allowed to finish. It joins that group only when its gate said deploy; a deploy job that is skipped gets a group of its own (`deploy-not-run-<run id>`), so it never touches `deploy-production`. Gates of different runs wait side by side (each in a group of its own, `deploy-gate-<run id>`), so a gate that waits up to 40 minutes holds nothing up. GitHub keeps one waiting job per group, so a waiting deploy job is replaced by a newer one; only a gate that found its commit at the head of `main` gets that far, so the newer one is for the same or a newer commit (one exception under Limits). A gate that refuses a skip, fails or stands down never reaches the group, so it cannot cancel another run's waiting deploy.
- **Least privilege.** The workflow has `contents: read`; only the deploy job also has `id-token: write`. Third-party actions are pinned to commit SHAs.
- **Firebase CLI pinned, verified and installed without scripts.** The CLI and its ~580 dependencies come from a committed lockfile (each tarball checked against its sha512), are installed with every install script off before the Google Cloud sign-in step, so no install script runs and the credential file does not exist yet, and are not run during the install (the version is read from package metadata). Before 25 Dec 2026 the job ran `npm install --global firebase-tools@16.0.1` after signing in, resolving the dependencies fresh with install scripts on. This is not isolation from the deploy credential: the deploy job has `id-token: write`, so code in any of its steps could ask GitHub for a token that the Workload Identity provider accepts, and `deploy.sh` runs this same CLI (`firebase deploy`), the frontend's `pnpm install` and the Vite build after the sign-in (Limits). The protection is that the code is pinned, lockfile-verified and owned in CODEOWNERS (`.github/deploy-tools/`).
- **No token left in the checkout.** Every `actions/checkout` sets `persist-credentials: false`: no job pushes, so none needs the token in `.git/config`.
- **Secrets are not in GitHub.** The database URLs, `JWT_SECRET` and the SMTP password stay in Google Secret Manager; `deploy.sh` passes Cloud Run only their names. GitHub holds only non-secret repository variables.
- **Every push to `main` redeploys,** including a docs-only one: the image is rebuilt, the (idempotent) migrations run again and the site is republished.

Limits to know about:

- A migration runs before the new api starts, and a deploy does not undo it. A failed deploy after the migration step leaves the database one step ahead of the old api.
- If E2E passes but another check fails or is cancelled while its commit is still the head of `main` (a security job, or the backend `test` job stopped by its time limit) and is later re-run green, nothing redeploys by itself (the trigger was E2E). Start a manual run (Actions > deploy > Run workflow, branch `main`), or "Re-run all jobs" on that commit's `deploy` run while it is still the head. This happened on 22 Dec 2026: the backend `test` job on the push for #335 ran past its old 15-minute limit; the re-run passed in 12 minutes and the deploy was re-run by hand. The limit is now 25 minutes.
- A failed run of `backend`, `Frontend`, `backend-soak` or `deploy-tools` blocks not only its own commit but every later commit that does not start that workflow (since 25 Dec 2026; before, the next docs-only push deployed code whose tests had failed). To unblock, push a fix that touches the workflow's paths, or, for a flaky failure, re-run the failed run and then start a manual run (nothing redeploys by itself). Deleting or renaming the workflow's file also ends it, as a commit. The gate searches the newest 100 push runs on `main`: a workflow whose newest run is older than that is not checked, and the gate's log lists it under "Not checked".
- A `deploy` job that finds `main` has moved on fails without deploying (since 25 Dec 2026; it used to end green, which made GitHub show that commit as the live deployment). This is expected when commits land while a deploy runs or waits for approval, and needs nothing: the newest commit's own deploy run deploys `main` once its tests pass (its gate can take up to 40 minutes, then the approval), so the newest commit is usually not live yet at that moment. Do not start a manual run while that run is still going: its deploy job and the manual run's would replace each other in `deploy-production`, and one shows cancelled. Start a manual run only if the newest commit's deploy run ended cancelled. If its gate failed, fix what it names; a manual run would fail the same way.
- A push with `[skip ci]` (or the like) starts no workflow, so nothing tests or scans it. The next commit's gate then fails for each workflow with a `paths` filter whose newest run is older than that push, and for `security`'s secrets scan, until each of them has run again after it: push a change in that workflow's paths, and run `security` by hand (Actions > security > Run workflow, branch `main`) for the full-history scan. Do not use `[skip ci]` on `main`.
- A `security` push run that ends without its `secrets` job passing (cancelled by hand, stopped by its time limit, or a real finding) blocks the following deploys until it is re-run green (Re-run all jobs) or a manual `security` run's full-history scan passes. Pushes in quick succession no longer cause this: since 26 Dec 2026 `security`'s push runs on `main` are never cancelled or replaced by a newer push (Concurrency, above); until then, the second of two pushes within about two minutes cancelled the first's run before its scan.
- Turning a workflow off and back on between two pushes can leave a push it should have checked unchecked; the gate sees only the workflow's state now. Branch protection with required checks (step 4) stops such a push: a required check of a turned-off workflow never reports, so the pull request cannot merge.
- Re-running only the `deploy` job of an older run ("Re-run failed jobs" after a failed deploy, or "Re-run job") deploys nothing, and fails, once its commit is no longer the head of `main`. If, at that moment, the newest commit's deploy job was waiting behind a running deploy, GitHub cancels that waiting job, because a group keeps only one. The newest commit then shows a cancelled `deploy` run and is not deployed until the next push. Recovery: start a manual run from `main`. To redeploy, prefer a manual run to re-running an old run's deploy job; re-running a failed deploy is fine while its commit is still the head.
- A deploy job that is waiting behind a running deploy can be replaced by one queued later, again because a group keeps only one waiting job. For a normal run this is harmless: the later one is for the same or a newer commit. A `skip_gate` run caught this way shows as cancelled; start it again.
- The SPA is still built inside `deploy.sh`, in the deploy job, after the sign-in: `pnpm install --frozen-lockfile` (lockfile and integrity checked; only `msw` may run a build script) and the Vite build run frontend packages while the Google credential exists. Moving the build earlier in the same job would not help: the job has `id-token: write`, so code in any of its steps can ask GitHub for a token that Google Cloud accepts (see "Firebase CLI pinned" above). The remedy is to build the SPA in a separate job without `id-token: write` and hand the built files to the deploy job, which needs a change to `deploy.sh` and `deploy.yml` ([open item 74](../06-open-items.md)).
- Code in this repository can only make skipping the gate harder. While `main` has no branch protection, anyone who can push to `main` can change `deploy.yml`, the gate scripts or `.github/scripts/skip-gate-users.txt` themselves. The real protection is required reviewers with "Prevent self-review" on the `production` environment (one-time setup, step 2): only the repository owner can change environment settings (an admin under an organisation), Google Cloud accepts only tokens from jobs in that environment, and with self-review prevented the person who started or re-ran a run cannot approve it. Add branch protection with code-owner review on `main` (step 4) so that what a reviewer approves has itself been reviewed.

## One-time setup

Do these in order. `<owner>/<repo>` is `falakshah18/au-sports-booking` today.

**1. Google Cloud (a project Owner, once).** `setup.sh` must already have run ([deploy/gcp/README.md](../../deploy/gcp/README.md)). Then:

```bash
gcloud auth login
./deploy/gcp/setup-github-deploy.sh
# another repository: GITHUB_REPO=<owner>/<repo> ./deploy/gcp/setup-github-deploy.sh
```

It creates the Workload Identity pool `github`, the provider `github-actions` (restricted to the repository, `main` and the `production` environment) and the service account `github-deploy`, grants the roles listed at the top of the script, and prints the two variable values for step 3. It can be run again safely. If a Cloud Build source bucket does not exist yet, it says so: run `./deploy/gcp/deploy.sh --only backend` once by hand, then run the script again.

**2. GitHub environment.** Settings > Environments > New environment, name `production` (only the repository owner can do this on a personal repository; an admin under an organisation). Under Deployment branches choose Selected branches and add `main`. To have a second person approve every deploy, tick Required reviewers, add at least two people, and tick **Prevent self-review**. Without that box, GitHub lets whoever started a run approve it themselves, so the owner could skip the gate and approve their own deploy. With it, someone other than the person who started or re-ran the run must approve, which is why two reviewers are needed. Recommended: it is the only setting that also stops a deploy with the gate skipped, or a re-run, from going out on one person's say. Required reviewers are free on a public repository. The same from the command line (put each reviewer's numeric id in `reviewers`; `gh api users/<login> --jq .id` gives it):

```bash
gh api --method PUT repos/<owner>/<repo>/environments/production --input - <<'JSON'
{
  "prevent_self_review": true,
  "reviewers": [
    { "type": "User", "id": 1111111 },
    { "type": "User", "id": 2222222 }
  ],
  "deployment_branch_policy": { "protected_branches": false, "custom_branch_policies": true }
}
JSON
gh api --method POST repos/<owner>/<repo>/environments/production/deployment-branch-policies -f name=main
# Check: prints the reviewers and "prevent_self_review": true
gh api repos/<owner>/<repo>/environments/production --jq '.protection_rules'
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
```

Who besides the repository owner may skip the test gate is not a variable: it is the file `.github/scripts/skip-gate-users.txt` (see Run a deploy by hand). The repository variable `DEPLOY_SKIP_GATE_USERS` was used until 25 Dec 2026 and is no longer read; if it is set, delete it: `gh variable delete DEPLOY_SKIP_GATE_USERS --repo <owner>/<repo>`.

The deploy stops with a message naming any required variable that is empty. The meaning of each one is in [deploy/gcp/README.md](../../deploy/gcp/README.md) and `deploy/gcp/production.env.example`.

**4. Branch protection.** Apply the ruleset in [CONTRIBUTING.md](../../CONTRIBUTING.md#branch-protection-proposal-for-the-repo-owner), so nothing reaches `main` (and so production) without review and passing checks. Consider adding `Playwright` to the required checks.

**5. Prove it.** Actions > deploy > Run workflow on `main`. Watch the gate list the workflows it waits for, approve the deploy if reviewers are set, and open https://sportsbooking-ahduni.web.app when it ends. After that, a merge to `main` deploys by itself.

## Run a deploy by hand

- **From GitHub:** Actions > deploy > Run workflow, branch `main`. It runs the gate and the same deploy job. It still deploys only the head of `main`.
- **Skip the wait for tests (`skip_gate`)** is for an emergency redeploy of a commit whose checks are not finished, because it ships code that may not have been tested. Since 25 Dec 2026 (`.github/scripts/check-skip-gate.sh`, tests in `test-skip-gate.sh`) the gate job refuses it, and nothing is deployed, unless all of these hold:
  - it is a manual run from `main`;
  - the person who started or re-ran the run is the repository owner or a login in `.github/scripts/skip-gate-users.txt` (one per line; `#` starts a comment; empty by default). Apps and bots are always refused. The list is a committed file rather than a repository variable because GitHub lets any collaborator with write access create and change variables through its REST API. A change to the file is a commit to `main`, which CODEOWNERS sends to the owner for review once the branch ruleset is on; until then anyone who can push to `main` can change it, as they can change the workflow (Limits);
  - "Why the tests cannot wait" (`skip_gate_reason`) holds 15 to 200 characters of plain ASCII on one line, without `` ` ``, `<` or `>`.

  A refused request fails the gate, so the run's deploy job is skipped and never joins `deploy-production`: it cannot cancel another run's waiting deploy. An accepted request does not wait behind another run's gate, only behind a deploy that is already running. It is recorded on the run as a warning annotation ("Deploy gate skipped") and in the gate job's summary, with who and why; the deploy job's summary says the gate was skipped. A re-run of the deploy job checks the person again. Annotations and summaries are kept for the repository's log retention (90 days by default). With "Prevent self-review" on (setup step 2), someone else must approve the deploy. If neither the owner nor a listed person is available in an emergency, deploy by hand from a laptop (below).
- **From a laptop:** `./deploy/gcp/deploy.sh` (or `--only backend` / `--only hosting`) with `gcloud` and `firebase` signed in, and `deploy/gcp/production.env` filled in. Steps and prerequisites: [deploy/gcp/README.md](../../deploy/gcp/README.md).

## Pinned tools and images

| What | Where | Kept current by |
|---|---|---|
| Firebase CLI used by the deploy job | `.github/deploy-tools/package.json` (exact version) and `package-lock.json` (every dependency, with its sha512); installed by `.github/scripts/install-deploy-tools.sh`, which checks the version from package metadata without running the CLI (tests: `test-install-deploy-tools.sh`) | Dependabot (`npm`, `/.github/deploy-tools`), after a 7-day cooldown. The `deploy-tools` workflow installs and starts the new version on the pull request |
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
- **Approval before every deploy:** add Required reviewers to the `production` environment, with "Prevent self-review" ticked (setup step 2). Runs then wait for a person other than the one who started them.
- **Cut access:** delete the repository variable `GCP_WORKLOAD_IDENTITY_PROVIDER` (the deploy then fails at its variable check, before it signs in to Google Cloud), or disable the provider: `gcloud iam workload-identity-pools providers update-oidc github-actions --location global --workload-identity-pool github --disabled`.

## What AU must change when it takes over

1. **Repository.** Transfer it to an AU account or organisation (Settings > General > Transfer), or fork it. Then replace `falakshah18` with AU's owner in `.github/CODEOWNERS` and fill the commented `<...>` lines there, in `SECURITY.md` and in the links in the docs that name the repository.
2. **Workload Identity binding.** The binding trusts one repository name. After a transfer run `GITHUB_REPO=<new-owner>/<repo> ./deploy/gcp/setup-github-deploy.sh`, update the two `GCP_*` variables, and remove the old repository's binding:
   `gcloud iam service-accounts remove-iam-policy-binding github-deploy@<project>.iam.gserviceaccount.com --role roles/iam.workloadIdentityUser --member "principalSet://iam.googleapis.com/projects/<project-number>/locations/global/workloadIdentityPools/github/attribute.repository/falakshah18/au-sports-booking"`
3. **Environment and variables.** Recreate the `production` environment and the repository variables in the new repository (they do not move with a fork), and add AU's reviewers to the environment with "Prevent self-review" ticked (step 2). Under an organisation the "repository owner" is the organisation, not a person, so nobody may skip the test gate until `.github/scripts/skip-gate-users.txt` lists the people who may (and replace `@falakshah18` in `.github/CODEOWNERS`, which owns that file).
4. **Billing and project.** Move the Google Cloud project's billing to an AU billing account and add AU's owners in IAM and Firebase before removing developer access. A new project needs new names in `deploy/gcp/config.env` (`PROJECT_ID`), `.firebaserc`, `firebase.json` (the Cloud Run `serviceId` and region) and the site URL used in `deploy.yml`, and a repeat of `setup.sh`.
5. **GitHub features.** Dependabot, secret scanning and private vulnerability reporting ([security-scanning.md](security-scanning.md#repository-settings-repo-owner)). Under an organisation the `secrets` job needs a gitleaks licence key or a different step (also in security-scanning.md).
6. **Interim settings.** The Super admin, the sending mailbox and the privacy contact are interim: [LAUNCH_CHECKLIST.md](../LAUNCH_CHECKLIST.md). Update the matching repository variables when they change; the next deploy applies them.
