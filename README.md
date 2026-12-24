# Ahmedabad University Sports Booking

A zero-friction, same-day sports facility booking platform for Ahmedabad University students. It replaces manual registration desks and paper registers with real-time court availability and fair-usage limits.

## Overview

Students sign in with their `@ahduni.edu.in` Google account, accept the terms and conditions, get verified from their Ahmedabad University ID card (verification expires so graduates lose access), and book a whole court for their group. After booking they can share an invite card with their friends. Sports-office staff work in two roles — **Super admin** and **Admin** — to check IDs, run today's games, block courts, manage staff and review history; only a Super admin changes the booking rules ([ADR-014](docs/05-decisions/ADR-014-sports-office-feedback-dec-2026.md)).

## Core Features

- Google OAuth restricted to Ahmedabad University accounts
- Manual student verification with front and back University ID card uploads, a 6-month renewal, and approve several students at once (every rejection is one student at a time, with its own reason)
- Terms and conditions accepted before the ID photos, every time, renewals included (text edited by a Super admin)
- Auto-refreshing (15–30 s polling, paused in hidden tabs and while offline), BookMyShow-style courts × hours board with sport photo tiles and their available counts (one request for all sports)
- Same-day booking with configurable advance-window and operating hours
- Configurable daily quota per sport or court
- Whole-court bookings: one student books the court for their group, and shares a picture invite card with friends
- PostgreSQL venue row lock + partial unique indexes so a court can never be double-booked
- Two staff roles (Super admin, Admin) with a role-aware staff panel
- Staff cancellation with a reason; staff see the booker's ID card on Today's slot panel
- A privacy notice in the app that only Super admins edit (versioned and audited, ADR-019)
- The AU Native look across all three panels, with Ahmedabad University's official logo (ADR-018, ADR-020)
- Single and recurring (weekday + date range) court blocking with a clash preview and automatic booking preemption
- Email notifications for approval, revocation, upcoming expiry, and admin cancellations
- Optional student self-cancellation
- Mobile-first student app and a staff panel that works fully on phones and desktops
- Monthly usage analytics and booking history

## Architecture

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, TanStack Query, React Router (`pnpm`); the History charts are drawn by the app itself, with no chart library
- **Backend:** Python 3.13, FastAPI, SQLAlchemy 2 (async, `asyncpg`), Uvicorn, Alembic (`uv`)
- **Database:** PostgreSQL 16
- **Auth:** Google sign-in via a GCP OAuth client (no Firebase)
- **Email:** SMTP through a PostgreSQL outbox. In production Cloud Scheduler calls `POST /api/v1/internal/tick` every minute and the `api` sends what is due ([ADR-016](docs/05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)); in Docker Compose a `worker` container does it. The sender is an `@ahduni.edu.in` mailbox with an app password kept in Secret Manager ([ADR-013](docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md)); whether mail is being delivered is tracked in [#297](https://github.com/falakshah18/au-sports-booking/issues/297)
- **Production:** Firebase Hosting (the SPA) + Cloud Run (`api`, scaled to zero, and a `migrate` job) + Cloud Scheduler (`worker-tick`) + Cloud SQL for PostgreSQL 16, in the Firebase project `sportsbooking-ahduni` (ADR-013, ADR-016; steps in [deploy/gcp/README.md](deploy/gcp/README.md))
- **Development, CI and e2e:** Docker Compose with Nginx in front (`docker-compose.yml`, `docker-compose.e2e.yml`)
- **Testing & CI:** pytest, Vitest, Playwright, GitHub Actions
- **Time zone:** `Asia/Kolkata` (IST)

```text
Production                                     Development / CI (Docker Compose)
Browser                                        Browser
  ├── Firebase Hosting ── React SPA              ├── Nginx ── React SPA
  └── /api ── Hosting rewrite ── Cloud Run api   └── /api ── Nginx ── FastAPI ── PostgreSQL
                    │                                                    │
                    ├── Cloud SQL (PostgreSQL)                           ├── Worker ── SMTP (Mailpit)
                    ├── ID card bucket (WebP)                            └── ID card storage (WebP)
                    └── Cloud Scheduler ── /internal/tick (every minute) ── SMTP
```

## Repository Documentation

### Product

- [Product Vision](docs/01-product/vision.md)
- [PRD](docs/01-product/prd.md)
- [Scope](docs/01-product/scope.md)
- [User Personas](docs/01-product/personas.md)
- [User Flows](docs/01-product/user-flows.md)
- [Business Rules](docs/01-product/business-rules.md)

### Design

- [Design System](docs/02-design/design-system.md)
- [Pages](docs/02-design/pages.md)
- [Components](docs/02-design/components.md)
- [Wireframes](docs/02-design/wireframes.md) — Penpot file, screen inventory and PNG exports (`docs/02-design/wireframes/`, native file in `design/penpot/`)
- [Brand assets](docs/02-design/assets/brand/README.md) — the official Ahmedabad University logo versions and the app icons (ADR-020; the text wordmark of #107 was dropped on 22 Dec 2026)

### Architecture

- [System Architecture](docs/03-architecture/system-architecture.md)
- [Database](docs/03-architecture/database.md)
- [Booking Engine](docs/03-architecture/booking-engine.md)
- [Authentication](docs/03-architecture/auth.md)
- [API Design](docs/03-architecture/api-design.md)
- [Permissions](docs/03-architecture/permissions.md)

### Engineering

- [Coding Standards](docs/04-engineering/coding-standards.md)
- [Testing Strategy](docs/04-engineering/testing-strategy.md) — test layers and how to run them, including the read-only live cross-browser suite
- [Error Handling](docs/04-engineering/error-handling.md)
- [Logging](docs/04-engineering/logging.md)
- [Security](docs/04-engineering/security.md)

### Architecture Decisions

- [ADR Index](docs/05-decisions/README.md)
- [FastAPI, PostgreSQL, and React Stack](docs/05-decisions/ADR-001-fastapi-react-stack.md)
- [Manual ID Card Verification](docs/05-decisions/ADR-002-first-time-manual-verification.md)
- [Verification Expiry](docs/05-decisions/ADR-003-verification-expiry.md)
- [Google Sign-In via GCP (No Firebase)](docs/05-decisions/ADR-004-google-oauth-gcp.md)
- [Email Outbox](docs/05-decisions/ADR-005-email-outbox.md)
- [ID Card Storage](docs/05-decisions/ADR-006-id-card-storage.md)
- [Polling via TanStack Query](docs/05-decisions/ADR-007-polling-tanstack-query.md)
- [Shared-Capacity Courts](docs/05-decisions/ADR-008-shared-capacity-courts.md) (superseded by ADR-014)
- [Three Staff Roles](docs/05-decisions/ADR-009-staff-roles.md) (superseded by ADR-014)
- [Brand Assets, Fonts and Icons](docs/05-decisions/ADR-010-brand-assets-fonts-icons.md)
- [Data Retention](docs/05-decisions/ADR-011-data-retention.md)
- [Six-Month Renewal](docs/05-decisions/ADR-012-six-month-renewal.md)
- [Firebase Hosting + Cloud Run + Cloud SQL](docs/05-decisions/ADR-013-firebase-hosting-cloud-run.md)
- [Sports Office Feedback, 14 Dec 2026 (amended 18 and 19 Dec)](docs/05-decisions/ADR-014-sports-office-feedback-dec-2026.md)
- [Installable App with a Service Worker](docs/05-decisions/ADR-015-installable-app-service-worker.md)
- [Scale to Zero with a Scheduler Tick](docs/05-decisions/ADR-016-scale-to-zero-scheduler-tick.md)
- [Staff Book for Themselves; Personal Gmail Only for Listed Super Admins](docs/05-decisions/ADR-017-staff-book-and-personal-super-admin.md)
- [AU Native Look for the Student Panel](docs/05-decisions/ADR-018-au-native-student-panel.md) (amended 21–22 Dec 2026: staff panels, sign-in, photos)
- [Super Admins Publish the Privacy Notice in the App; No Under-18 Handling](docs/05-decisions/ADR-019-privacy-notice-in-app.md)
- [Ahmedabad University's Official Logo, and Never "AU" in the Interface](docs/05-decisions/ADR-020-official-logo-and-university-name.md)
- [A Student May Book Only From Inside the Campus (Server-Checked Geofence)](docs/05-decisions/ADR-021-campus-geofence.md) (ships off until tested on a phone)

### Open Items

- [Pending Decisions](docs/06-open-items.md)

### Operations

- [Security Scanning](docs/07-operations/security-scanning.md) — dependency, secret and image scanning in CI, Dependabot, repository security settings
- [Security Policy](SECURITY.md) — how to report a vulnerability privately
- [Deploying to Firebase](deploy/gcp/README.md) — Hosting + Cloud Run + Cloud SQL: first-time setup, every release, rollback
- [Privacy and data handling](docs/07-operations/privacy-and-data.md) — what is stored, who can see what, retention, the in-app privacy notice, deleting a student's ID photos
- [User acceptance testing](docs/07-operations/uat/README.md) — scripts for students, Admins and Super admins
- [Cost model](docs/07-operations/cost-model.md) ([PDF](docs/07-operations/cost-model.pdf)) — what the live app costs: fixed vs variable, month by month for 2027, optimisations
- [Real-device test kit](docs/07-operations/real-device-testing.md), [Performance budget](docs/07-operations/performance-budget.md), [Load test](loadtest/README.md) and [its report](docs/07-operations/load-test-report.md), [Security review](docs/07-operations/security-review.md)
- [Contributing](CONTRIBUTING.md) — branches, commits, pull requests, branch protection

## Key Defaults

| Setting | Default |
|---|---|
| Booking window | Same-day only |
| Operating hours | 08:00–21:00 IST, every day |
| Slot duration | 60 minutes |
| Daily quota | 1 booking per sport per student |
| Quota scope | Per sport |
| Walk-in cutoff | 15 minutes |
| Self-cancellation | Enabled |
| Verification expiry | 6 months from approval for everyone (`verification_validity_months`, 1–60; ADR-012) — never from programme length or course end; an Admin or Super admin may pick a one-off date |
| Expiry reminder | 30 days before |
| Recurring block span | Ends at most 183 days after its first day |
| Court capacity | 1 for every court: one booking takes the whole court |
| Who approves IDs | Super admin and Admin (fixed) |
| Terms and conditions | Accepted before the ID photos, every time (first sign-in, after a rejection, every renewal); built-in text (version `2026-12-21`, following the Sports Handbook 2026-27) until a Super admin publishes the Sports Office's approved text (versioned) |

Super admins change these values on the Booking rules page. Sports and courts are loaded once by the production seed from the sports office's list (see Sample data below); after that only a Super admin changes them, on the Sports & courts page (More menu, Super admin only; ADR-014, decision of 18 Dec 2026). Every court is a whole court.

## Local development

Requires Docker (Docker Desktop with WSL2 on Windows) with Compose v2.

```bash
cp .env.example .env
docker compose up --build
```

| What | URL |
|---|---|
| App (nginx + built SPA) | http://localhost:8080 |
| API docs | http://localhost:8000/api/v1/docs |
| Mailpit (caught emails) | http://localhost:8025 |

`docker-compose.yml` is the production-like base (only nginx publishes a port); `docker-compose.override.yml` is loaded automatically in development and adds Mailpit, backend hot reload (`backend/app` is bind-mounted; restart the worker manually after changes), the development seed, and host ports for the API (`8000`) and database (`5432`), all bound to `127.0.0.1`. To run the base file alone: `docker compose -f docker-compose.yml up --build`.

Start-up order: `db` becomes healthy → the one-shot `migrate` service runs `alembic upgrade head` and the seed as the database **owner role**, then exits → `api` and `worker` start and connect as the least-privilege **app role** (rows only, no schema changes) → `nginx`. On a fresh volume, `db` first runs `deploy/postgres/init/01-roles.sh` to create those roles, plus an `au_sports_test` database that pytest from the host uses as the owner role (the database privilege tests run against `au_sports`; see [backend/README.md](backend/README.md#database-roles)). Each service gets only the `.env` variables it needs (a variable exported in your shell wins over `.env`); see [Database roles](docs/04-engineering/security.md#database-roles).

> **Existing dev volume from before the database roles?** `migrate` will fail because the roles do not exist. Run `docker compose down -v` once to re-create them — **this deletes local data** (the database and uploaded ID photos). The same applies after changing `POSTGRES_*`, `DB_OWNER_*` or `DB_APP_*` in `.env`: the init script only runs on an empty volume.
>
> **`migrate` fails with `password authentication failed` on a new volume?** The init script probably failed on the first boot (for example a missing `DB_*` variable). PostgreSQL runs it only while the data directory is empty, so the restarted `db` comes up healthy but without the roles. Check `docker compose logs db` for `01-roles.sh` errors, fix `.env`, then run `docker compose down -v` (deletes local data) and `docker compose up` again.

Useful commands:

```bash
docker compose logs -f api            # follow API logs
docker compose logs migrate           # migration and seed output of the last start
docker compose run --rm migrate alembic current
docker compose exec db psql -U postgres -c '\du'   # list the database roles
docker compose down                   # stop; keeps the database and ID photos
docker compose down -v                # stop and DELETE the database AND uploaded ID photos
./deploy/nginx/smoke-test.sh          # verify Nginx SPA routing, caching, upload limits, and rate limits against http://localhost:8080
```

Frontend-only work against the dockerised API (Vite proxies `/api` to `localhost:8000`):

```bash
cd frontend && VITE_USE_MOCKS=false pnpm dev
```

## Sample data

Every start runs the seed in the `migrate` service. `python -m app.seed` creates the booking-rules row with its defaults and, only while the database has no sports at all, the University's real sports and courts (9 sports, 18 whole courts, from the sports office's list, with lawn tennis and pickleball as one sport on their shared courts; open items 21 and 33, answered 19 Dec 2026); after that a Super admin changes them on the Sports & courts page. No programmes and no users (the first Super admin comes from `SUPER_ADMIN_EMAILS` at first sign-in). Re-runs never overwrite what a Super admin changed.

In development, `docker compose up` runs `python -m app.seed --dev` instead, which adds sample data (its own sample courts, not the University's) so every screen has something to show:

- Sports and courts, added only while there are no sports: Badminton Courts 1–3, Table Tennis Tables 1–2, and Tennis, Basketball, Football and Hockey, every one a whole court. They are samples, not the University's courts.
- Staff: `devseed.superadmin@` and `devseed.superadmin2@` (Super admins, the second added but never signed in), `devseed.admin@` and `devseed.admin2@` (Admins), all `@ahduni.edu.in`. No programmes: they are no longer collected.
- Students `devseed.student01@` … `devseed.student15@`: five waiting for an ID check (one re-uploaded after a rejection), seven approved (one expiring in 20 days), one rejected, one expired and one who has not started onboarding. Everyone who sent photos accepted the terms a minute before, so the rejected and expired ones must accept again before sending new photos. Their ID photos are generated grey cards saying "SAMPLE – NOT A REAL ID".
- Bookings around the current time (tomorrow's slots late in the evening): several booked courts in the next two slots, one game in progress, and cancellations, plus a week of history. Every student stays within the default limit of one booking per sport per day.
- Blocks: "WSP" on Badminton Court 3 today 16:00–17:30 and a "Team practice" series on Table 2 (Mon/Wed/Fri 08:00–09:30 for 4 weeks), with matching Activity log entries.

The `devseed.` accounts are data only: nobody can sign in as them with Google. Emails to them only ever reach Mailpit. The dev seed only adds what is missing, so it is safe on every start. It refuses to run when `APP_ENV=production`: it exits with code 2 and writes nothing. To start again from an empty database, run `docker compose down -v` (this deletes all local data, including uploaded ID photos), then `docker compose up --build` (an image built before the seed was added has no Pillow, so `migrate` would fail). To check the result:

```bash
docker compose exec db psql -U postgres -d au_sports -c 'SELECT s.name, v.name, v.capacity FROM venues v JOIN sports s ON s.id = v.sport_id ORDER BY 1, 2'
docker compose exec db psql -U postgres -d au_sports -c "SELECT email, verification_status FROM users WHERE role = 'student' ORDER BY email"
```

## Project Status

The repository contains the product, design, architecture, engineering and decision documentation, the Penpot wireframes, the backend in `backend/` (FastAPI, migrations up to 0028, the worker and the seeds), the frontend in `frontend/` (every screen, on the real API; `VITE_USE_MOCKS=true` runs it against a built-in mock backend), the Docker Compose development stack and the Firebase / Cloud Run deployment scripts in `deploy/gcp/`. V1 is live at https://sportsbooking-ahduni.web.app (since 18 Dec 2026). What is left is in [Open Items](docs/06-open-items.md) and [LAUNCH_CHECKLIST.md](docs/LAUNCH_CHECKLIST.md): the final terms text, AU legal's answers on the privacy notice, an email sender that delivers ([#297](https://github.com/falakshah18/au-sports-booking/issues/297)), real Super admins in place of the interim developer account, and moving the Google Cloud project and billing to AU. New to the project? Start with [handover/README.md](handover/README.md).

## Contributing

Follow the repository documentation for product rules, architecture constraints, API conventions, security practices, and coding standards. Before changing the implementation, keep the documentation and ADRs in sync with the resulting technical decisions.
