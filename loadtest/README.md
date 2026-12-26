# Load test: the 8 AM booking rush (#102)

k6 scripts that prove the app stays fast (p95 < 500 ms per endpoint) and never over-books
when hundreds of students race for the same slots. Never run this against a host that has real
students on it: the seed refuses to run next to real student accounts, and `rush.js` refuses any
non-local `BASE_URL` unless `ALLOW_NON_LOCAL=1` (set it only for the agreed test VM).

| File | Purpose |
|---|---|
| `k6/rush.js` | Scenarios `browse`, `rush`, `staff`, thresholds, counters |
| `k6/lib/session.js` | Loads `tokens.json`; sends session + CSRF cookies, `X-CSRF-Token`, `Origin` |
| `sql/invariants.sql` | The 6 over-booking checks (each must return 0 rows) |
| `check-invariants.sh` | Runs the SQL in the `db` container, using k6's counters |
| `../backend/scripts/loadtest_seed.py` | Seed and cleanup of the test data and tokens |
| `../docs/07-operations/load-test-report.md` | Results and verdict |

## Status of the endpoints (stacked on #30, `feat/30-rate-limiting`)

| Endpoint | State | k6 |
|---|---|---|
| `GET /me`, `/sports`, `/slots`, `POST /bookings`, `GET /admin/bookings/today`, `/admin/home` | exist | always on; `POST /bookings` sends `companions: 0` (the tentative party size is required since #348 and does not affect capacity) |
| `GET /me/quota/today` | on `main` (#53) | on; `QUOTA=0` turns it off |
| `POST /bookings/{id}/cancel` | on `main` (#52, #224; app limit `booking_cancel` 10 per minute per student) | on; `CANCEL=0` turns it off |
| rate limits | nginx `limit_req` per IP (`api` 100 r/s burst 200, #30's table, decision G38) and the app's per-student `booking_create` (10 per minute per student, decision H9) on `POST /bookings` | Run B exercises both; a booker makes at most 3 attempts, so the per-student limit must never answer `429` (`tests/integration/test_loadtest_seed.py` checks it with the seeded tokens) |

With `CANCEL=0` the 10 % cancel step and the "freed spots are re-booked" behaviour are not
exercised. Invariant 6 stays correct either way (it subtracts successful cancels).

## Assumptions (hosting)

Production is decided (Firebase Hosting + Cloud Run + Cloud SQL, [ADR-013](../docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md), 17 Dec 2026), but the Compose stack is what this runbook drives: it assumes only the repository's Docker Compose
stack (nginx the only published port) on a test host, reached at `https://<APP_HOST>`, never the production project (the nginx `limit_req` steps below do not exist on Cloud Run, where the app's own per-user limits apply and the per-IP limit is the app's `X-Forwarded-For` rule),
and a generator machine on the campus network (students are assumed to share one campus IP,
decision F9). Commands use `docker compose`; on another orchestrator run the same image and
entrypoint. VM sizing, `UVICORN_WORKERS`, the pool and Postgres settings are recorded per run in
the report, not assumed here.

## 1. Seed (on the test host, in the api container)

```sh
# Inside the api container; --tokens-out - writes the file to stdout, keep it OFF the repo.
docker compose run --rm -T --entrypoint python api -m scripts.loadtest_seed \
  --confirm-non-production --tokens-out - > loadtest/tokens.json
```

Creates sport "Load test" with 5 whole courts (capacity 1: every V1 court is a whole court,
decisions A4 and G30, so the issue's 3 × 4 + 1 × 2 + 1 × 1 = 15 spots per start became 5 and the 20
target slots hold 20 bookings, not 60), 500 `APPROVED` students
`loadtest.s001..s500@ahduni.edu.in`, 5 staff (1 Super admin, 4 Admins), and a session
JWT (3 h, signed with this environment's `JWT_SECRET` by the app's own function) plus CSRF value
for each. It refuses without `--confirm-non-production`, and when any student's email does not start
with `loadtest.`. Re-running adds nothing twice and issues fresh tokens.

## 2. Run (generator on a separate machine; k6 in Docker if not installed)

Target slots are the 16:00-19:00 IST starts on the 5 courts (20 court-slots). Run in the morning,
ideally at 08:00 IST, and finish before 15:30.

```sh
mkdir -p loadtest/results
docker run --rm -i -v "$PWD/loadtest:/loadtest" -w /loadtest \
  -e BASE_URL=https://<APP_HOST> -e ALLOW_NON_LOCAL=1 grafana/k6 run k6/rush.js
```

Env knobs: `BROWSERS` (500), `BOOKERS` (200), `RAMP` (60s), `HOLD` (5m), `RUSH_WINDOW`
(60 = bookers start spread over 60 s), `QUOTA=0`, `CANCEL=0`, `ORIGIN` (default `BASE_URL`; set to the
allowed `https://<APP_HOST>`), `TOKENS` (path of the tokens file).

| Run | How |
|---|---|
| **Run A: capacity** | Temporarily exempt the generator IP from nginx `limit_req` (snippet below; an empty key is never limited); remove it afterwards. Default knobs. |
| **Run B: real limits** | No exemption. Everything comes from one IP: students are assumed to share one campus IP (NAT), decision of 13 Dec 2026, adjust after AU IT answers (#106). A `429` here is a finding: tune the limits (#30) and re-run. |
| **Worst case** | `RUSH_WINDOW=5` (all 200 bookers within 5 s). |
| **Baseline** | `BROWSERS=50 BOOKERS=20`; compare `GET /slots` and `POST /bookings` p95 with NFR-03 (200 / 300 ms). |
| **Stress (report only)** | `BROWSERS=1000 BOOKERS=400`: accounts are reused (500 exist), report where latency breaks. |

Run A exemption (temporary; in `deploy/nginx/nginx.conf`, replacing the two `limit_req_zone` lines;
`203.0.113.7` stands for the generator's address as nginx sees it):

```nginx
geo $loadtest_exempt { default 0; 203.0.113.7 1; }
map $loadtest_exempt $limit_key { 0 $binary_remote_addr; 1 ""; }
limit_req_zone $limit_key zone=api:10m rate=100r/s;
limit_req_zone $limit_key zone=upload:10m rate=5r/s;
```

Revert the file (`git checkout deploy/nginx/nginx.conf`) and rebuild nginx right after Run A;
`backend/tests/unit/test_nginx_rate_limits.py` fails while the exemption is in the repository.

Thresholds (k6 exits non-zero when breached): `p(95)<500` for every tagged endpoint (and the
static file), zero 5xx, zero 429, every check true, and at least one booking made. `201` and
`409` are expected for `POST /bookings`. A run that books nothing fails: it started after the
target slots, or the courts were still full from an earlier run (clean up first, section 5). A
run started late in the day can still pass with only some slots left, so keep to the times above.

`handleSummary` writes `loadtest/results/summary.json` and `results/counters.json` (201s, successful
cancels, `expected_confirmed`, 409/429/5xx counts). Both are git-ignored.

## 3. Invariants (after every run)

```sh
loadtest/check-invariants.sh     # DB_EXEC="docker exec -i <container>" to pick another db container
```

Each of the 6 queries must print `(0 rows)`: over capacity, spot out of range, spot used twice, two
bookings of one student in a slot, over daily quota, and CONFIRMED rows in the 20 target slots
`<>` k6's `created - cancelled` (also must be <= 20).

## 4. Watch the VM during runs

`docker stats --no-stream` every 5 s to CSV, `vmstat 5`, `select count(*) from pg_stat_activity`,
the slow-query log; check no container restarted or was OOM-killed (`docker inspect -f
'{{.RestartCount}} {{.State.OOMKilled}}'`). Keep `workers x (pool + overflow)` + the worker's
connections < `max_connections` - 10 when tuning `UVICORN_WORKERS` and the pool.

Note next to the p95 result: all 5 courts are in one sport, so bookings hold the sport row only
`FOR SHARE`; different courts book in parallel and only bookings for the same court queue on its
venue row lock.

## 5. Clean up

```sh
docker compose run --rm --entrypoint python api -m scripts.loadtest_seed --confirm-non-production --cleanup
rm -f loadtest/tokens.json; rm -rf loadtest/results
```

Remove the Run A nginx exemption. Rotate `JWT_SECRET` if the test ran on the production VM
(kills every test session). Tick the steps off in the report.
