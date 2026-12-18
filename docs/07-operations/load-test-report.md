# Load test report: the 8 AM booking rush (#102)

Status: **tooling done, smoke-tested locally; the real runs are PENDING** (they need a
production-like host: production is Firebase Hosting + Cloud Run + Cloud SQL since ADR-013 and live since 18 Dec 2026, but these runs use the Compose stack on a separate test host, never the live site; record the host's size and settings with each run). No p95 target is claimed as met here.

Tooling and runbook: `loadtest/README.md`. Run B needs the rate limits of #246, which are on `main`. Decided 17 Dec 2026 ([open items](../06-open-items.md#decisions-recorded-17-dec-2026), #102): the real runs wait for a host, and Run B keeps assuming one shared campus IP (F9); #106, the AU IT question it waited on, was closed on 12 Dec 2026 when the hosting question was put off, so there is nothing left to wait for.

## Findings on the base branch (`feat/30-rate-limiting`)

- `GET /me/quota/today` (#53) and `POST /bookings/{id}/cancel` (#52, #224) are on `main` now, so
  `rush.js` calls both by default (`QUOTA=0` / `CANCEL=0` turn them off). The cancel / re-book part
  of the `rush` scenario has not been run yet (no run recorded since they merged).
- The app-side limit `booking_create` (10 per minute per student, decision H9) is attached to
  `POST /bookings` since the #246 audit; a booker makes at most 3 attempts, so it must never answer
  `429` (checked with the seeded tokens in `tests/integration/test_loadtest_seed.py`). Run B
  exercises it and nginx `limit_req` (100 r/s per IP, burst 200, status 429). One-IP assumption (13 Dec 2026, Falak, F9):
  500 browsers polling every 15 s are about 33 r/s plus the page-open burst and the 200 bookers, so
  watch for 429 at the ramp and in the 5-second worst case.
- Local smoke run on this base found no 429 and no 5xx.

## Environment of the smoke runs (NOT the production VM)

Docker Desktop on a Windows 11 laptop (8 CPUs and 3.8 GB visible to Docker) running the whole
stack (nginx, 1 Uvicorn worker, Postgres 16, worker) and k6 as well, while many other agents were
using the same machine. The absolute latencies below are therefore **not meaningful** and say
nothing about the p95 < 500 ms target. `APP_VERSION`: not set on this base. Settings: defaults
(1 Uvicorn worker, SQLAlchemy `pool_size=5`, `max_overflow=10`, nginx `worker_connections 1024`); no tuning done.

## Results

| Run | Scale | Result |
|---|---|---|
| Smoke 1 | 50 browsers, 20 bookers over 10 s, ramp 15 s, hold 60 s | 20 x 201, 0 x 409, 0 x 429, 0 x 5xx, all thresholds passed; invariants 1-6 return 0 rows; local p95 66 ms `GET /slots`, 124 ms `POST /bookings`, 239 ms `GET /admin/bookings/today` |
| Smoke 2 | 100 browsers, 60 bookers within 5 s (20 court-slots), ramp 15 s, hold 45 s | 20 x 201, 45 x `SLOT_FULL`, 0 x 429, 0 x 5xx; invariants 1-6 return 0 rows, so **zero over-bookings, exactly 20 CONFIRMED**. p95 thresholds were **breached** locally (`POST /bookings` 3.7 s, `GET /slots` 1.6 s, `GET /admin/bookings/today` 1.3 s); expected on a saturated laptop with 1 worker, not a finding about the VM |

No container restarted or was OOM-killed (`RestartCount` 0, `OOMKilled` false for every container).
Not captured locally: CPU / RAM / DB connection peaks, `pg_stat_activity`, slow-query log.
The invariant script was also checked to fail: with a wrong expected count it printed the offending
row and exited non-zero.

## Acceptance status

| Item | Status |
|---|---|
| k6 scripts, seed / cleanup, runbook, thresholds, invariant SQL | done (#258) |
| pytest for `loadtest_seed.py` (guard, flag, real-student refusal, cleanup, tokens) | done |
| Run A (capacity, exempt IP) passes: p95 < 500 ms, 0 x 5xx, 0 x 429, invariants clean | **pending: needs the test host** (there is no production VM since ADR-013) |
| Run B (real limits, one IP) passes, same criteria | **pending: needs the test host** (#246 is merged) |
| Baseline vs NFR-03 (200 / 300 ms); stress breaking point | **pending: needs the test host** |
| No restart / OOM, peak CPU and memory recorded | pending (restart / OOM checked locally only) |
| Tuning (`UVICORN_WORKERS`, pool, nginx, Postgres) committed to `deploy/` | pending: nothing tuned yet |
| Cancel and quota paths exercised | pending: on by default now, no run recorded yet |
| Cleanup steps ticked off | pending: local data was removed (`--cleanup`, containers and volumes removed, `tokens.json` deleted); the VM steps (rotate `JWT_SECRET`, remove the Run A exemption) belong to the real runs |

## Verdict

None yet. Fill in per-endpoint p50 / p95 / p99, request rates, 409 / 429 / 5xx counts, CPU / RAM /
connection peaks, tuning changes and the baseline / stress numbers after the VM runs.
