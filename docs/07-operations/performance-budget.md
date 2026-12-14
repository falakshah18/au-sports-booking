# Performance budget

Issue #93. Enforced in CI by `pnpm check:budget` (`frontend/scripts/check-budget.mjs`), which runs after `pnpm build` in the Frontend workflow. Budgets live in the `BUDGET` constant at the top of that script; raise one only with a recorded reason, not to turn CI green.

Sizes use decimal kilobytes (1 KB = 1000 bytes), gzip level 9. Brotli is printed for information only.

## Budgets

| Item | Budget | Enforced by |
| --- | --- | --- |
| JS on a first visit to `/login` | 200 KB gzipped | check-budget |
| JS on a first visit to `/book` | 200 KB gzipped | check-budget |
| JS on a first visit to `/admin` | 250 KB gzipped | check-budget |
| CSS | 35 KB gzipped | check-budget |
| Fonts | at most 5 woff2 files, latin subset only (ADR-010 weights) | check-budget |
| `heic2any`, `browser-image-compression`, Recharts, MSW not in any first-visit graph | none | check-budget |
| Lighthouse mobile, slow 4G, `/login` and `/book`: Performance 90+, LCP 2.5 s or less, CLS 0.1 or less, TBT 200 ms or less | see left | manual, PENDING |
| `GET /slots` p95 under 200 ms, `POST /bookings` p95 under 300 ms (NFR-03) | see left | load test (#102), PENDING |

"First visit to a route" = the entry chunk, the modulepreloads in `index.html`, the route's lazy chunk and everything those import statically. `/login` also counts the `GoogleSignInButton` chunk it loads on render.

## Measured sizes (14 Dec 2026, `VITE_USE_MOCKS=false`)

Sizes are deterministic and valid on any machine.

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

- Lighthouse and throttled-network timings. The measuring machine was heavily loaded by other jobs, so any timing taken on it would be meaningless. Run Lighthouse (mobile preset, simulated slow 4G) on `/login` and `/book` against the compose stack on an idle machine, then record Performance, LCP, CLS and TBT here.
- Bundle visualiser report. Issue #93 asks for a `rollup-plugin-visualizer` report in the PR; it needs a new dev dependency and was not added. `check-budget` already fails if any of the lazy-only libraries lands in an initial chunk.
- API timing (`GET /slots`, `POST /bookings`, 10 virtual users). The k6 rush test is #102 (PR #248); run its slots and booking scenarios on an idle stack.
- nginx headers on the running stack. Static reading of `deploy/nginx/conf.d/default.conf` and `nginx.conf` shows hashed assets get `public, max-age=31536000, immutable`, `index.html` gets `no-cache`, and gzip is on for static text types and off for the API. Confirm with `curl -I` against the compose stack.

## Deviation from the issue

The issue names `size-limit` with `frontend/.size-limit.json`. Measuring "entry + vendor + route chunk" per route needs the chunk graph, which `size-limit` cannot derive from hashed file names without extra plugins and a lockfile change, so a 100-line script using only Node's `zlib` does it instead. If the team prefers `size-limit`, the budgets above carry over unchanged.
