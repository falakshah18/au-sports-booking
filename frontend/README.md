# Ahmedabad University Sports Booking: frontend

The web app students and sports office staff use. React 19, TypeScript (strict), Vite 8,
Tailwind CSS 4, React Router 8 and TanStack Query 5. It talks to the FastAPI backend under
`/api/v1`.

The full developer reference (routes, permissions, API client, mocks, tests, PWA) is in
[`handover/code-reference/frontend.md`](../handover/code-reference/frontend.md).
The API contract is [`docs/03-architecture/api-design.md`](../docs/03-architecture/api-design.md).

## Requirements

| Tool    | Version                                                                       |
| ------- | ----------------------------------------------------------------------------- |
| Node.js | 24 or newer (`engines` in `package.json`; CI and the Docker build use 24)     |
| pnpm    | the version in `packageManager` in `package.json` (`corepack enable` gets it) |

There is no `.nvmrc`. Docker is only needed for the end-to-end tests.

## Install

```bash
cd frontend
pnpm install --frozen-lockfile
```

## Run

| Command          | What you get                                                                                                   |
| ---------------- | -------------------------------------------------------------------------------------------------------------- |
| `pnpm dev:mocks` | Dev server at http://localhost:5173 with the whole backend faked in the browser. No API needed. Start here.    |
| `pnpm dev:api`   | Dev server with no mocks. `/api` is proxied to `API_PROXY_TARGET` (default `http://localhost:8000`).           |
| `pnpm dev`       | Dev server using `.env.development`. As committed that file lists no mock areas, so it behaves like `dev:api`. |
| `pnpm build`     | `tsc -b`, then a production build into `dist/`.                                                                |
| `pnpm preview`   | Serves `dist/` at http://localhost:4173.                                                                       |

To run against the Docker stack from the repo root: `docker compose up`, then
`API_PROXY_TARGET=http://localhost:8080 pnpm dev:api`. The API checks the `Origin` header on every
write, so its `CORS_ORIGINS` setting must include `http://localhost:5173`.

## Check

| Command             | What it does                                                                                                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm lint`         | ESLint, zero warnings allowed.                                                                                                                                             |
| `pnpm typecheck`    | `tsc -b`.                                                                                                                                                                  |
| `pnpm test`         | Vitest, once (jsdom, mock backend in memory).                                                                                                                              |
| `pnpm test:watch`   | Vitest in watch mode.                                                                                                                                                      |
| `pnpm format`       | Prettier, rewrites files.                                                                                                                                                  |
| `pnpm format:check` | Prettier, check only.                                                                                                                                                      |
| `pnpm check:dist`   | After `pnpm build`: no mock code in `dist/`, `sw.js` complete, no AU logo, bundle fits the CSP.                                                                            |
| `pnpm check:budget` | After `pnpm build`: gzipped JavaScript per route, CSS size and font file count against the limits.                                                                         |
| `pnpm e2e:up`       | Builds and starts the Docker stack for the browser tests (own Compose project, own database).                                                                              |
| `pnpm e2e`          | Playwright tests against that stack (`E2E_BASE_URL`, default `http://localhost:8080`).                                                                                     |
| `pnpm e2e:down`     | Stops the stack and deletes its volumes.                                                                                                                                   |
| `pnpm e2e:mocks`    | The `install-*`, `history-*`, `layout-*` and native date and time field specs on Android Chromium, iPhone WebKit and desktop Chromium, on `pnpm dev:mocks` (no Docker).    |
| `pnpm brand:build`  | Regenerates the app icons in `src/assets/brand/` from the official mark in `scripts/brand/ahmedabad-university-mark.png` (ADR-020). Run it only after replacing that file. |

CI (`.github/workflows/frontend.yml`) runs lint, typecheck, test, build, `check:dist` and
`check:budget` on every change under `frontend/`, and `pnpm e2e:mocks` (one job per project).
`.github/workflows/e2e.yml` runs the browser tests against the Docker stack. The read-only live suite
(`pnpm exec playwright test -c playwright.live.config.ts`, against `LIVE_URL`) is run by hand
([testing strategy](../docs/04-engineering/testing-strategy.md)).

## Environment variables

Set them in `.env.local` or `.env.development.local` (both git-ignored). All are read at build
time; the production Docker image bakes in the four it is given (`deploy/nginx/Dockerfile`).

| Variable                     | Default   | Effect                                                                                                                                                                                       |
| ---------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_API_BASE_URL`          | `/api/v1` | Prefix of every API call.                                                                                                                                                                    |
| `VITE_USE_MOCKS`             | unset     | `true` starts the in-browser mock backend. Dev server only; production builds ignore it.                                                                                                     |
| `VITE_MOCK_AREAS`            | all areas | Which parts of the API the mock serves (see the reference). Empty means none.                                                                                                                |
| `VITE_GOOGLE_CLIENT_ID`      | empty     | Google OAuth client ID for the sign-in button. Empty: /login says sign-in is not set up.                                                                                                     |
| `VITE_PRIVACY_CONTACT_EMAIL` | empty     | Still read and checked (`lib/env.ts`), but since 21 Dec 2026 `/privacy` no longer shows it: the notice names the University's contacts (ADR-019). Whether to drop it is open (open item 40). |
| `VITE_DEV_LOGIN`             | `false`   | `true` shows a developer sign-in form on /login. Dev server only; needs `AUTH_TEST_MODE=true` on the API.                                                                                    |

## Folder map

```
src/            application code (see the reference for each folder)
public/         mockServiceWorker.js (dev only, removed from dist/ by the build)
scripts/        check-dist.mjs, check-budget.mjs, build-brand-assets.mjs
e2e/            Playwright specs, helpers and fixtures
e2e-live/       read-only Playwright checks of the live site (see docs/04-engineering/testing-strategy.md)
```

## Known mismatch

`.env.development` sets `VITE_USE_MOCKS=true` with an empty `VITE_MOCK_AREAS`, which means no mock
area is served, so plain `pnpm dev` talks to the real API. Use `pnpm dev:mocks` for the offline demo.
