# ADR-016: Scale to Zero (Cloud Scheduler Wake-ups Instead of an Always-on Worker)

- **Status:** Accepted (2026-12-19). Amends [ADR-013](./ADR-013-firebase-hosting-cloud-run.md) (the worker pool and the warm `api` instance) and [ADR-015](./ADR-015-installable-app-service-worker.md) (what the service worker keeps on install).
- **Context:** The product owner asked for the lowest possible hosting bill now that V1 is live, with the app still fast and the PWA still working. Two things in the first deploy were billed every second of the month whether anyone used the app or not:
  - the Cloud Run **worker pool** (1 vCPU, 512 MiB, always on) that sends the email outbox and runs the daily jobs;
  - one **idle `api` instance** (`--min-instances 1`, 1 vCPU, 1 GiB) kept warm for the 8 AM rush.

  Everything else is usage-based and stays inside the free tiers at AU's scale, apart from Cloud SQL, which cannot scale to zero.
- **Decision:**
  - **No always-on worker in production.** Cloud Scheduler job `worker-tick` calls `POST /api/v1/internal/tick` on the `api` service once a minute. That request runs one pass of what the worker loop did: the daily jobs that are due (`Scheduler.tick`), then the email outbox until nothing is due, the send budget is used up or 40 seconds have passed (`app/worker/tick.py`). The same `Scheduler` and `OutboxWorker` classes, locks and limits are used, so `python -m app.worker` (Compose, CI, e2e) keeps working and both can even run side by side.
  - **The caller is checked in the app.** The service is public (Hosting needs that), so Cloud Run's IAM cannot protect the route. Scheduler sends a Google-signed OIDC token for the service account `sports-scheduler`. The app accepts only that token: Google's signature and times, audience `TICK_AUDIENCE` (the URL Scheduler calls), issuer Google, and `email` exactly `TICK_CALLER_EMAIL` with `email_verified` true (`app/auth/scheduler_caller.py`). The route exists only when both settings are set, is not in the public API schema, and is the one entry in the CSRF middleware's `MACHINE_ROUTES` (no browser, cookie or `Origin` is involved). `401` without a bearer token, `403` for any other caller, `503` when Google's certificates cannot be fetched.
  - **What the loop kept in memory, the wake-up keeps on the runner:** an SMTP-login or quota pause (15 minutes, 1 hour) is remembered between wake-ups, so the mailbox is not retried every minute; a second wake-up while one is still running in the same process is skipped (`busy`).
  - **`api` scales to zero** (`--min-instances 0`), with `--cpu-boost` for cold starts and `--timeout 300` (a wake-up that runs the 03:15 purge may take longer than a minute). The scheduler's request every minute keeps one instance warm anyway, and Cloud Run bills request-based instances only while a request runs, so staying warm costs nothing.
  - **Artifact Registry keeps the newest 2 images** (a cleanup policy in `setup.sh`); each deploy pushes about 0.3 GB and only 0.5 GB is free.
  - **The service worker keeps less on install** (amends ADR-015): only the shell, the manifest and the files `index.html` loads (9 files instead of every page). Those are taken from the browser cache when the page has just downloaded them (`cache: 'default'` for hashed files; only `index.html` and the manifest are re-asked from the server). The page also tells the worker which built files it already loaded on a first visit (`KEEP`), so an offline launch still works. Other pages are kept the first time they are opened. A student never downloads the staff pages, on the first visit or after a release.
- **Expected monthly cost** (USD, list prices for asia-south1, Tier 1, from the official pricing pages on 19 Dec 2026; free tiers are per billing account):

  | Item | Before | After |
  | --- | --- | --- |
  | Worker pool, 1 vCPU / 0.5 GiB always on | about $25–31 | $0 (removed) |
  | Idle `api` instance, 1 vCPU / 1 GiB | about $13 | $0 (min 0) |
  | Cloud Scheduler, 1 job | – | $0 (3 jobs free) |
  | `api` requests and CPU (incl. 43,200 wake-ups) | $0 (free tier) | $0 (free tier) |
  | Cloud SQL db-f1-micro + 10 GB SSD + backups | about $10 | about $10 |
  | Artifact Registry images | grows every deploy | about $0 (2 kept) |
  | Firebase Hosting (10 GB stored, 360 MB a day sent free) | $0 | $0 |
  | **Total** | **about $48–55** | **about $10** |

  Cloud SQL is the floor: it cannot scale to zero, and db-f1-micro is its smallest tier.
- **Consequences:**
  - An email now goes out up to about a minute after the action that queued it (it was up to 5 seconds). Nothing the app sends is time-critical to the second.
  - A daily job runs within a minute of its time, as before.
  - A cold start can still happen: after a deploy, or when a second instance starts during a rush. `--cpu-boost` keeps it short.
  - If Cloud Scheduler stops calling, emails and daily jobs wait (nothing is lost: the outbox and `job_runs` are in the database). The admin Home's email banner and `job_runs` show it. `deploy.sh` runs the job once and only then deletes the old worker pool.
  - To go back: set `API_MIN_INSTANCES=1` in `deploy/gcp/config.env`, or deploy the worker pool again; both work with this code.
- **Follow-up, 22 Dec 2026 (fewer requests, lighter images).** Scaling to zero leaves Cloud SQL as the cost floor (about ₹850 a month plus storage, unchanged), so the rest of the bill follows how many requests reach Cloud Run and how many bytes leave Hosting. The AU Native release cuts both: one `GET /slots/summary` replaces ten `GET /slots` on the Book page (about 13 → 5 requests on opening it, about 10 → 2 per day change), no polling in hidden tabs and slower polling on Today (15 s) and staff Home (30 s), WebP images (the Book page's tile images 1.25 MB → 273 KB) and long CDN caching for the built files and the invite link previews. Details and the measured caching headers: [performance-budget.md, "Performance and cost"](../07-operations/performance-budget.md#performance-and-cost-22-dec-2026); polling intervals: [ADR-007](./ADR-007-polling-tanstack-query.md). Not yet checked against a real bill.
