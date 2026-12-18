# Performance budget

Issue #93. Enforced in CI by `pnpm check:budget` (`frontend/scripts/check-budget.mjs`), which runs after `pnpm build` in the Frontend workflow. Budgets live in the `BUDGET` constant at the top of that script; raise one only with a recorded reason, not to turn CI green.

**Deterministic, never timed.** The CI check measures bytes of the production build only (no wall-clock timing, no network, no browser), so it gives the same answer on a slow or busy runner as on a laptop and cannot be flaky. JS and CSS are budgeted **gzipped** (gzip level 9, Node's zlib); the table also prints raw and brotli sizes for information. Fonts are budgeted by file count. Sizes use decimal kilobytes (1 KB = 1000 bytes). The timing targets below (Lighthouse, API p95) are measured by a person on an idle machine, never in CI.

Run it locally: `pnpm build && pnpm check:budget` (or `node scripts/check-budget.mjs <dist>`). A failure names the route, its gzipped size, the budget, how far over it is and the three largest chunks. `src/test/checkBudget.test.ts` runs the script against small fake builds (over budget, gzip versus raw, static versus lazy imports, inlined libraries, preloads, fonts) on every `pnpm test`.

## Budgets

| Item | Budget | Enforced by |
| --- | --- | --- |
| JS on a first visit to `/login` | 200 KB gzipped | check-budget |
| JS on a first visit to `/book` | 200 KB gzipped | check-budget |
| JS on a first visit to `/admin` | 250 KB gzipped | check-budget |
| CSS | 35 KB gzipped | check-budget |
| Fonts | at most 5 woff2 files, latin subset only (ADR-010 weights); Source Sans 3 400 and 600 preloaded from `index.html`, each preload pointing at an emitted file | check-budget |
| `heic2any`, `browser-image-compression`, Recharts, MSW not in any first-visit graph; `@react-oauth/google` only in the `/login` one | none | check-budget (by chunk name and by a string from the library's code, so an inlined copy is caught too); MSW also by `check:dist` |
| Today board response (`GET /api/v1/admin/bookings/today`), V1 whole courts, 10 courts x 12 slots, full player objects | ~150 KB **raw JSON** (no gzip under `/api`; decision E5, #63); measured 77,295 bytes on main | backend test `test_a_v1_whole_court_board_meets_the_150_kb_target` (revisit if shared courts are used, #153) |
| Lighthouse mobile, slow 4G, `/login` and `/book`: Performance 90+, LCP 2.5 s or less, CLS 0.1 or less, TBT 200 ms or less | see left | manual, PENDING |
| `GET /slots` p95 under 200 ms, `POST /bookings` p95 under 300 ms (NFR-03) | see left | load test (#102), PENDING |

"First visit to a route" = the entry chunk, the modulepreloads in `index.html`, the route's lazy chunk and everything those import statically. `/login` also counts the `GoogleSignInButton` chunk it loads on render. A chunk reached only through `import()` (for example `heic2any` from the photos step) is not counted. If a route's page chunk cannot be found, the check fails rather than passing quietly.

## Measured sizes (14 Dec 2026, `VITE_USE_MOCKS=false`)

Sizes are deterministic and valid on any machine.

Re-checked 15 Dec 2026 on main `a7fd288` (with #238's dependency bumps) plus this PR: `/login` 138.5 KB, `/book` 150.9 KB, `/admin` 141.4 KB gzipped, CSS 10.5 KB, 5 woff2 files (93.2 KB); both font preloads resolve to emitted files. Same as the column below.

| Item | Budget | origin/main as found | origin/main with this PR | Integration build |
| --- | --- | --- | --- | --- |
| `/login` JS (gzip) | 200 KB | 138.5 KB | 138.5 KB | 138.8 KB |
| `/book` JS (gzip) | 200 KB | 150.9 KB | 150.9 KB | 151.1 KB |
| `/admin` JS (gzip) | 250 KB | 141.4 KB | 141.4 KB | 141.7 KB |
| `/login` JS (brotli) | n/a | 119.5 KB | 119.6 KB | 119.9 KB |
| `/book` JS (brotli) | n/a | 130.8 KB | 130.8 KB | 131.1 KB |
| `/admin` JS (brotli) | n/a | 122.1 KB | 122.2 KB | 122.6 KB |
| CSS (gzip) | 35 KB | 11.6 KB | 10.5 KB | 10.6 KB |
| woff2 files in `dist/` | 5 | 29 (359.8 KB) | 5 (93.2 KB) | 5 (93.2 KB) |

The integration build is origin/main plus the open PRs #240 to #245 (help content, setup screens, staff Home and Today, History and Activity log, privacy notice, security headers) merged in a scratch branch that was never pushed; its conflicts were resolved by taking main's side, so it is a size estimate, not a working app.

Other measured facts (main with this PR):

- The entry chunk is one 137 KB gzipped file (React, router, TanStack Query, app shell). Every page is a separate lazy chunk; the largest are `VerificationsPage` 13.4 KB, `BlocksPage` 8.5 KB, `TodayPage` 8.1 KB gzipped.
- `heic2any` is a 345 KB gzipped chunk and `browser-image-compression` 20 KB gzipped, both loaded only from the photos step. Neither is in any first-visit graph.
- The app has no Recharts dependency yet; the guard still rejects it if added to an initial chunk.
- Fonts: five latin woff2 files (Playfair Display 500 and 700, Source Sans 3 400, 600 and 700). Source Sans 3 400 and 600 are preloaded from `index.html`. The `.woff` fallbacks Fontsource also emits are only fetched by browsers without woff2 support.

Findings fixed in this PR: before it, `main.tsx` imported every Fontsource subset, so `dist/` held 29 woff2 files (cyrillic, greek, vietnamese, latin-ext) and nothing was preloaded. Imports are now `latin-*.css` and the preloads were added.

No budget is exceeded on main or on the integration build.

## Not measured yet

- Lighthouse and throttled-network timings. The measuring machine was heavily loaded by other jobs, so any timing taken on it would be meaningless. Run Lighthouse (mobile preset, simulated slow 4G) on `/login` and `/book` against the compose stack on an idle machine (a local compose stack is enough; production is Firebase Hosting + Cloud Run since ADR-013, so repeat it against the deployed site after the first deploy), then record Performance, LCP, CLS and TBT here.
- Bundle visualiser report. Issue #93 asks for a `rollup-plugin-visualizer` report in the PR; it needs a new dev dependency and was not added. `check-budget` already fails if any of the lazy-only libraries lands in an initial chunk.
- API timing (`GET /slots`, `POST /bookings`, 10 virtual users). The k6 rush test is #102 (PR #248); run its slots and booking scenarios on an idle stack.
- nginx headers on the running stack (the same headers are set by `firebase.json` on Firebase Hosting, kept in step by `backend/tests/unit/test_firebase_config.py`). Static reading of `deploy/nginx/conf.d/default.conf` and `nginx.conf` shows hashed assets get `public, max-age=31536000, immutable`, `index.html` gets `no-cache`, and gzip is on for static text types and off for the API. Confirm with `curl -I` against the compose stack.

## Deviation from the issue

The issue names `size-limit` with `frontend/.size-limit.json`. Measuring "entry + vendor + route chunk" per route needs the chunk graph, which `size-limit` cannot derive from hashed file names without extra plugins and a lockfile change, so a 100-line script using only Node's `zlib` does it instead. If the team prefers `size-limit`, the budgets above carry over unchanged.
