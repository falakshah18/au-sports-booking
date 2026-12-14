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
| `GET /me`, `/sports`, `/slots`, `POST /bookings`, `GET /admin/bookings/today`, `/admin/home` | exist | always on |
| `GET /me/quota/today` | not on this base (#53 open) | off; `QUOTA=1` once merged |
| `POST /bookings/{id}/cancel` | not on this base (#52 open) | off; `CANCEL=1` once merged |
| rate limit on `POST /bookings` | `booking_create` is defined in `LIMITS` but no route uses it yet; only sign-in is limited app-side | nginx `limit_req` (100 r/s per IP, burst 200) is the only limit Run B exercises |

Without `CANCEL=1` the 10 % cancel step and the "freed spots are re-booked" behaviour are not
exercised. Invariant 6 stays correct either way (it subtracts successful cancels).

## 1. Seed (on the test VM, in the api container)

```sh
# Inside the api container; --tokens-out - writes the file to stdout, keep it OFF the repo.
docker compose run --rm -T --entrypoint python api -m scripts.loadtest_seed \
  --confirm-non-production --tokens-out - > loadtest/tokens.json
```

Creates sport "Load test" with 5 whole courts (capacity 1), 500 `APPROVED` students
`loadtest.s001..s500@ahduni.edu.in`, 5 staff (1 super admin, 2 reception, 2 view only), and a session
JWT (3 h, signed with this environment's `JWT_SECRET` by the app's own function) plus CSRF value
for each. It refuses without `--confirm-non-production`, and when any student's email does not start
with `loadtest.`. Re-running adds nothing twice and issues fresh tokens.

## 2. Run (generator on a separate machine; k6 in Docker if not installed)

Target slots are the 16:00-19:00 IST starts on the 5 courts (20 spots). Run in the morning,
ideally at 08:00 IST, and finish before 15:30.

```sh
mkdir -p loadtest/results
docker run --rm -i -v "$PWD/loadtest:/loadtest" -w /loadtest \
  -e BASE_URL=https://<APP_HOST> -e ALLOW_NON_LOCAL=1 grafana/k6 run k6/rush.js
```

Env knobs: `BROWSERS` (500), `BOOKERS` (200), `RAMP` (60s), `HOLD` (5m), `RUSH_WINDOW`
(60 = bookers start spread over 60 s), `QUOTA=1`, `CANCEL=1`, `ORIGIN` (default `BASE_URL`; set to the
allowed `https://<APP_HOST>`), `TOKENS` (path of the tokens file).

| Run | How |
|---|---|
| **Run A: capacity** | Temporarily exempt the generator IP from nginx `limit_req` (a `geo`/`map` giving it an empty key); remove afterwards. Default knobs. |
| **Run B: real limits** | No exemption. Everything comes from one IP: students are assumed to share one campus IP (NAT), decision of 13 Dec 2026, adjust after AU IT answers (#106). A `429` here is a finding: tune the limits (#30) and re-run. |
| **Worst case** | `RUSH_WINDOW=5` (all 200 bookers within 5 s). |
| **Baseline** | `BROWSERS=50 BOOKERS=20`; compare `GET /slots` and `POST /bookings` p95 with NFR-03 (200 / 300 ms). |
| **Stress (report only)** | `BROWSERS=1000 BOOKERS=400`: accounts are reused (500 exist), report where latency breaks. |

Thresholds (k6 exits non-zero when breached): `p(95)<500` for every tagged endpoint (and the
static file), zero 5xx, zero 429, every check true. `201` and `409` are expected for
`POST /bookings`.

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
