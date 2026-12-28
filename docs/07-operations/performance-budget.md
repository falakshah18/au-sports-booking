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
| Fonts | at most 5 woff2 files (6 from 21 to 23 Dec 2026, while the reading pages used Roboto 400), latin subset only: Source Sans 3 400/600/700 (UI) and Playfair Display 400/700 (titles); the terms and privacy pages and the privacy editor use the body font (`--font-au-body`) since 23 Dec 2026; Source Sans 3 400 and 600 preloaded from `index.html`, each preload pointing at an emitted file | check-budget |
| `heic2any`, `browser-image-compression`, Recharts, MSW not in any first-visit graph; `@react-oauth/google` only in the `/login` one | none | check-budget (by chunk name and by a string from the library's code, so an inlined copy is caught too); MSW also by `check:dist` |
| Today board response (`GET /api/v1/admin/bookings/today`), V1 whole courts, 10 courts x 12 slots, full player objects | ~150 KB **raw JSON** (no gzip under `/api`; decision E5, #63); measured 77,295 bytes on main | backend test `test_a_v1_whole_court_board_meets_the_150_kb_target` (revisit if shared courts are used, #153) |
| Lighthouse mobile, slow 4G, `/login` and `/book`: Performance 90+, LCP 2.5 s or less, CLS 0.1 or less, TBT 200 ms or less | see left | manual — 28 Dec 2026: `/book` met; `/login` failed CLS (0.17) before the fix. 29 Dec 2026 live re-run after the fix deployed: `/login` met all four (CLS 0.0027) |
| `GET /slots` p95 under 200 ms, `POST /bookings` p95 under 300 ms (NFR-03) | see left | load test (#102), PENDING |

"First visit to a route" = the entry chunk, the modulepreloads in `index.html`, the route's lazy chunk and everything those import statically. `/login` also counts the `GoogleSignInButton` chunk it loads on render. A chunk reached only through `import()` (for example `browser-image-compression` from the photos step) is not counted. If a route's page chunk cannot be found, the check fails rather than passing quietly.

## Measured sizes (28 Dec 2026, `00d4ef9a` plus the `/login` CLS fix)

Run in a clean worktree at `00d4ef9ac9a35ad5e08e6e22f400aace72ff61e7` with the `/login` install-slot fix applied (production build, `VITE_USE_MOCKS=false`) with `pnpm build && pnpm check:budget` on Node 26.15.1. The script printed `Performance budget met.`:

| Item | Budget | Measured 28 Dec 2026 |
| --- | --- | --- |
| `/login` JS (gzip) | 200 KB | 161.9 KB (5 chunks; raw 503.6 KB, brotli 138.9 KB) |
| `/book` JS (gzip) | 200 KB | 182.4 KB (12 chunks; raw 558.6 KB, brotli 157.6 KB) |
| `/admin` JS (gzip) | 250 KB | 160.9 KB (10 chunks; raw 498.9 KB, brotli 138.1 KB) |
| CSS (gzip) | 35 KB | 18.0 KB (1 file) |
| woff2 files in `dist/` | 5 | 5 (92.0 KB) |

All size budgets are met; both font preloads resolve and no lazy-only library is in a first-visit graph (`check:budget` checks these).

## Lighthouse (28 Dec 2026)

Lighthouse 13.9.1 with headless Chrome 159.0.8154.113 on a Windows 11 laptop (AMD Ryzen 7 8840HS, 14 GB RAM) with no other jobs running. Mobile preset, simulated slow 4G (Lighthouse's default simulated mobile throttling), `--only-categories=performance`, a fresh browser profile per run. The live runs were against the deployed site `https://sportsbooking-ahduni.web.app` (`main` `5c9f5734`; no frontend source changed between it and `00d4ef9a`).

### Live site before the `/login` fix (21:12–21:15 IST)

**`/login`** (signed out):

| Run | Performance | LCP | CLS | TBT |
| --- | --- | --- | --- | --- |
| 1 | 90 | 2.23 s | 0.1703 | 80 ms |
| 2 | 91 | 2.13 s | 0.1703 | 77 ms |
| 3 | 90 | 2.08 s | 0.1703 | 98 ms |
| Target | 90+ | 2.5 s or less | 0.1 or less | 200 ms or less |
| Result | pass (at the limit) | pass | **FAIL** | pass |

The CLS failure was the same in every run. When the browser fires `beforeinstallprompt` (Chrome, Edge, Samsung Internet or Opera once the app can be installed), the sign-in page added the "Install the app" button to its footer after the first render. On a narrow phone the footer wrapped to one extra 44 px row, so the card and footer block shifted up 44 px (on 412 × 823: y 268 → 224, height 555 → 599) = 0.1703. The Google button's iframe growing from 4 px to 44 px adds 0.0025. Reproduced in a standalone Chrome probe: dispatching `beforeinstallprompt` after load produced exactly 0.1703; without it only the 0.0025 shift happened.

**Fixed 28 Dec 2026.** On browsers that fire `beforeinstallprompt`, the footer renders an invisible slot for "Install the app" (same text and classes, `aria-hidden`) from the first render; the real button fills that slot when the browser offers installation and leaves the slot in place after the prompt or once installed. No slot is reserved where installation is never offered that way (iOS written steps show at once; Firefox, desktop Safari, in-app browsers and the installed app). The footer keeps its height and the card does not move.

**`/book`** (signed in, 21:14–21:15 IST, before the fix):

Production has no test student, so the page was loaded with the existing test staff session (`falak.s1@ahduni.edu.in`, Super admin with booking access). Each run's own fresh profile held only that session cookie (no HTTP cache or service worker); all six API calls answered 200 (`/me`, `/slots/summary`, `/sports`, `/me/quota/today`, `/me/bookings`, `/slots?sport_id=1`) and the page stayed on `/book`. The runs were after today's booking hours had ended, so the grid showed no remaining times (the tiles, images and court grid still load).

| Run | Performance | LCP | CLS | TBT |
| --- | --- | --- | --- | --- |
| 1 | 97 | 1.93 s | 0.0433 | 88 ms |
| 2 | 97 | 2.01 s | 0.0669 | 94 ms |
| 3 | 93 | 2.21 s | 0.0817 | 140 ms |
| Target | 90+ | 2.5 s or less | 0.1 or less | 200 ms or less |
| Result | pass | pass | pass | pass |

### `/login` after the fix (local production build, 21:33 IST)

The production build with the fix, served with `pnpm preview` (`http://localhost:4173/login`), same Lighthouse command, three fresh profiles. The local build has no `VITE_GOOGLE_CLIENT_ID` (CI supplies it), so it showed the "Sign-in isn't available" banner instead of Google's button; its Performance and LCP are not comparable with the live-site run above. CLS is the measure that matters for the fix, and "Install the app" was visible in the final screenshot (the browser had fired `beforeinstallprompt`):

| Run | Performance | LCP | CLS | TBT |
| --- | --- | --- | --- | --- |
| 1 | 98 | 2.4 s | 0 | 40 ms |
| 2 | 98 | 2.4 s | 0 | 20 ms |
| 3 | 98 | 2.4 s | 0 | 40 ms |
| Target | 90+ | 2.5 s or less | 0.1 or less | 200 ms or less |
| Result | pass | pass | pass | pass |

A Chrome 159 probe that dispatched `beforeinstallprompt` after load at 412 × 823, 390 × 844, 360 × 800, 320 × 568, 1024 × 600 and 1366 × 768 measured the button taking the exact reserved slot (77.13 × 20 px, same x and y) with no layout-shift entry and no movement of the headline, card or footer. On 412 × 823 before the fix the synthetic event shifted the card and footer up 44 px; with the fix the footer stays at y 593 and the headline at y 254.73. The live-site `/login` re-run after the fix was deployed is recorded below.

### `/login` after the fix (live site, 29 Dec 2026, 00:40 IST)

The fix was merged as `a6634412` and its deploy workflow succeeded on 28 Dec 2026 (run started 18:47 UTC, finished 18:51 UTC); the live `/login` page loads `LoginPage-T9ayIMXx.js`, which contains `data-install-slot`. Three fresh headless profiles ran the same Lighthouse command against `https://sportsbooking-ahduni.web.app/login` (signed out) at 00:40 IST:

| Run | Performance | LCP | CLS | TBT |
| --- | --- | --- | --- | --- |
| 1 | 92 | 3.1 s | 0.0027 | 20 ms |
| 2 | 97 | 2.3 s | 0.0027 | 10 ms |
| 3 | 92 | 3.1 s | 0.0027 | 0 ms |
| Target | 90+ | 2.5 s or less | 0.1 or less | 200 ms or less |
| Result | pass | pass | pass | pass |

The remaining 0.0027 is the Google button iframe settling from 4 px to 44 px, the same small shift seen before the fix; the 0.1703 footer jump is gone in every run. API p95 and the real-device runs are still pending (see below and [real-device-testing.md](./real-device-testing.md)).

Raw results are not committed (one JSON per run, kept outside the repository).

## Measured sizes (14 Dec 2026, `VITE_USE_MOCKS=false`; historical)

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
- `heic2any` is a 345 KB gzipped chunk and `browser-image-compression` 20 KB gzipped, both loaded only from the photos step. Neither is in any first-visit graph. *Since #31 production builds have no `heic2any` at all (its worker needs `'unsafe-eval'`; `pnpm check:dist` fails if its worker is in the bundle): a HEIC is sent as it is and the server converts it, and only `pnpm dev` loads `heic2any`.*
- The app has no Recharts dependency yet; the guard still rejects it if added to an initial chunk.
- Fonts: five latin woff2 files (Playfair Display 500 and 700, Source Sans 3 400, 600 and 700). Source Sans 3 400 and 600 are preloaded from `index.html`. The `.woff` fallbacks Fontsource also emits are only fetched by browsers without woff2 support.

Findings fixed in this PR: before it, `main.tsx` imported every Fontsource subset, so `dist/` held 29 woff2 files (cyrillic, greek, vietnamese, latin-ext) and nothing was preloaded. Imports are now `latin-*.css` and the preloads were added.

No size budget is exceeded on main or on the integration build.

## Not measured yet

- Bundle visualiser report. Issue #93 asks for a `rollup-plugin-visualizer` report in the PR; it needs a new dev dependency and was not added. The `check-budget` output above is the recorded measurement, and it already fails if any of the lazy-only libraries lands in an initial chunk.
- API timing (`GET /slots`, `POST /bookings`, 10 virtual users). The k6 rush test is #102 (PR #248); run its slots and booking scenarios on an idle stack.
- nginx headers on the running stack (the same headers are set by `firebase.json` on Firebase Hosting, kept in step by `backend/tests/unit/test_firebase_config.py`). Static reading of `deploy/nginx/conf.d/default.conf` and `nginx.conf` shows hashed assets get `public, max-age=31536000, immutable`, `index.html` gets `no-cache`, and gzip is on for static text types and off for the API. Confirm with `curl -I` against the compose stack.

## Performance and cost (22 Dec 2026)

Done on `feat/au-native-final` to keep the redesigned pages fast on phones and the Cloud Run bill low. Every API request is a billed Cloud Run request ([ADR-016](../05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)), so fewer requests also means less cost.

**Images: all pictures are WebP.**

- Sport photos (the University's action photos, [credits](../02-design/au-native/README.md#photo-credits)) come in two widths: **480px** for the sport tiles and thumbnails, through `srcset` (`photoSrcSet` in `sportMeta.ts`), and **952px** for the confirm sheet, "You're in!" and the invite card canvas. Quality 78.
- The sign-in hero is **1800px** wide for desktop, plus a **790px portrait crop** of the same pixels for portrait phones, chosen by `<picture>` / `<source media>`; it loads with `fetchpriority="high"`.
- The official logos are lossless WebP; the small marks are inlined into the bundle by Vite.
- The app and PWA icons stay PNG and SVG, because Apple touch icons and the web manifest need PNG.
- Measured: the Book page's tile images went from **1.25 MB to 273 KB**; the phone sign-in hero from **298 KB to 99 KB**.
- `pnpm check:dist` (`frontend/scripts/check-dist.mjs`) now fails a build whose `dist/assets` holds a JPEG, GIF, BMP or TIFF, or any PNG other than the icons `index.html` and the manifest name. (It used to forbid a University logo file; that check went with [ADR-020](../05-decisions/ADR-020-official-logo-and-university-name.md).)
- The server's link-preview card (`GET /invite/card.jpg`) stays JPEG, because WhatsApp and Facebook previews need JPEG or PNG; the backend keeps JPEG copies of the photos in `backend/app/assets/invite/photos/`.

**Fewer API requests on the Book page.**

- New endpoint `GET /api/v1/slots/summary?date=` returns every sport's available count for one day in one request (three SQL queries), for the "N Avl" under each sport tile. It replaces one `GET /slots` per sport (ten in all) on every visit and every change of day. Any signed-in user may call it (`401` when signed out); a date outside the booking window is `400 INVALID_WINDOW` and a malformed date `422`; `Cache-Control: no-store`. Body: `{ "date", "server_time", "sports": [{ "sport_id", "free_slots" }] }`. The route itself is listed in [api-design.md](../03-architecture/api-design.md).
- The client keeps the summary for 60 s and never polls it; the selected sport's tile reads that sport's own board instead, which is polled every 15 s, so the tile and the board below it always agree.
- Result: opening the Book page makes about **5 API requests instead of about 13**, and changing the day about **2 instead of about 10**.

**Fonts.** Six latin woff2 files, 114 KB in all (was eight, 159 KB): Source Sans 3 400, 600 and 700; Playfair Display 400 and 700 (a Playfair 600 in the styles is drawn with the 700 file, so 600 is not shipped); Roboto 400 only, imported by the terms page, the privacy notice and its editor. The `woff2Files` budget in `check-budget.mjs` went from 5 to 6 for the owner's Roboto decision (ADR-018 amendment of 21–22 Dec 2026). Each file is fetched only by pages whose text uses it. *23 Dec 2026:* the reading pages and the privacy editor no longer import Roboto (`--font-au-body` is the body font), so the build has five woff2 files again and the budget is back to 5; the `@fontsource/roboto` dependency is unused and can be dropped from `package.json` with the next lockfile update.

**Link-preview card.** `GET /invite/card.jpg` draws on JPEG copies of the same action photos the app shows (`backend/app/assets/invite/photos/*.jpg`, 664 KB on disk), each pre-cropped to the card's 470 × 630 photo column around its focus point; the generic card uses the University Centre aerial. Rendered cards stay under the 300 KB limit (Badminton about 176 KB).

**Polling.** No query polls in a hidden tab or, since 23 Dec 2026, while the device is offline, and the staff views poll less often (Today 10 s → 15 s, Home and the ID checks count 15 s → 30 s). The full list of intervals is in [ADR-007](../05-decisions/ADR-007-polling-tanstack-query.md).

**Caching, checked on the live Firebase Hosting site (22 Dec 2026):**

| Path | `Cache-Control` |
| --- | --- |
| `/assets/**` (hashed files: JS, CSS, fonts, images) | `public, max-age=31536000, immutable` |
| `index.html`, `sw.js` | `no-cache` |
| `/api/**` | `no-store` |
| `/invite` (link preview page) | `max-age=3600`, served from the Hosting CDN (`X-Cache: HIT`) |
| `/invite/card.jpg` | `max-age=86400`, served from the Hosting CDN (`X-Cache: HIT`) |

The service worker keeps only the app shell on install ([ADR-016](../05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)); images are cached the first time they are used.

**Cost floor unchanged.** Cloud SQL (db-f1-micro, about ₹850 a month plus storage, about $10 in ADR-016) is still the only fixed cost; Cloud Run scales to zero and stays in its free tier at the University's scale. The changes above lower request counts and data sent, not the floor.

**Sign-in page LCP and requests (23 Dec 2026, cross-browser report).** Mobile LCP was 3.8 s: the campus photo was found only after three script files (`index` → `LoginPage` → `sportMeta`). `index.html` now preloads the photo for the screen it is on (`media` is LoginPage's `<source>` query: the 790 × 930 crop on portrait phones, the 1800 × 930 photo elsewhere, so each screen fetches one) and Playfair Display 700 (page titles); `pnpm check:budget` checks every font preload exists. The service worker does not keep the photos on install (`precacheList` skips image preloads; `check:dist` refuses them); the page keeps the one it used. Signed-in pages load the same `index.html`, so the photo is asked once per device and then comes from the cache (hashed file). `/robots.txt`, `/favicon.ico` (the 32 px tab icon as an ICO) and a 0.4 KB `/404.html` stop Firebase from sending its 21 KB default 404 page for files browsers and bots ask for, and a signed-out visit no longer calls `GET /me` ([auth.md](../03-architecture/auth.md)). Not done: splitting the main chunk (57 KB unused on `/login`: the eager student and staff layouts), left while other work changes those layouts.

## Deviation from the issue

The issue names `size-limit` with `frontend/.size-limit.json`. Measuring "entry + vendor + route chunk" per route needs the chunk graph, which `size-limit` cannot derive from hashed file names without extra plugins and a lockfile change, so a 100-line script using only Node's `zlib` does it instead. If the team prefers `size-limit`, the budgets above carry over unchanged.
