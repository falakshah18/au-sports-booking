# AU Sports Booking

A zero-friction, same-day sports facility booking platform for Ahmedabad University students. It replaces manual registration desks and paper registers with real-time court availability and fair-usage limits.

## Overview

Students sign in with their `@ahduni.edu.in` Google account, get verified from their AU ID card (verification expires so graduates lose access), and book available sports facilities. Administrators verify users, manage venues and sports, block slots, cancel or preempt bookings, and review utilization.

## Core Features

- Google OAuth restricted to Ahmedabad University accounts
- Manual student verification with front and back AU ID card uploads, program and admission year, and configurable expiry
- Auto-refreshing (10–15 s polling), BookMyShow-style availability grid
- Same-day booking with configurable advance-window and operating hours
- Configurable daily quota per sport or court
- PostgreSQL row locking to prevent double bookings
- Admin single and recurring (weekday + date range) slot blocking with automatic booking preemption
- Email notifications for approval, revocation, upcoming expiry, and admin cancellations
- Optional student self-cancellation
- Mobile-friendly student and reception/admin experiences
- Monthly usage analytics and booking history

## Planned Architecture

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, TanStack Query, React Router, Recharts (`pnpm`)
- **Backend:** Python 3.13, FastAPI, SQLAlchemy 2 (async, `asyncpg`), Uvicorn, Alembic (`uv`)
- **Database:** PostgreSQL 16
- **Auth:** Google sign-in via a GCP OAuth client (no Firebase)
- **Email:** AU Google Workspace SMTP through a PostgreSQL outbox + worker
- **Proxy:** Nginx
- **Deployment:** Docker Compose on Ahmedabad University's VM
- **Testing & CI:** pytest, Vitest, Playwright, GitHub Actions
- **Time zone:** `Asia/Kolkata` (IST)

```text
Browser
  ├── Nginx ── React SPA
  └── /api ── Nginx ── FastAPI ── PostgreSQL ── Worker ── SMTP (AU Workspace)
                         │
                         └── ID card storage (WebP)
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

### Architecture

- [System Architecture](docs/03-architecture/system-architecture.md)
- [Database](docs/03-architecture/database.md)
- [Booking Engine](docs/03-architecture/booking-engine.md)
- [Authentication](docs/03-architecture/auth.md)
- [API Design](docs/03-architecture/api-design.md)
- [Permissions](docs/03-architecture/permissions.md)

### Engineering

- [Coding Standards](docs/04-engineering/coding-standards.md)
- [Testing Strategy](docs/04-engineering/testing-strategy.md)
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

### Open Items

- [Pending Decisions](docs/06-open-items.md)

## Key Defaults

| Setting | Default |
|---|---|
| Booking window | Same-day only |
| Operating hours | 08:00–20:00 IST |
| Slot duration | 60 minutes |
| Daily quota | 1 booking per sport per student |
| Quota scope | Per sport |
| Walk-in cutoff | 15 minutes |
| Self-cancellation | Enabled |
| Verification expiry | Earliest of periodic re-verification / course end — values not yet set (admin enters date until configured) |
| Expiry reminder | 30 days before |
| Recurring block span | Max 183 days |

These values are intended to be configurable by administrators through system settings.

## Project Status

The repository currently contains the product, design, architecture, engineering, and decision documentation. Application source code and the Docker Compose setup are planned but not yet present in this repository.

## Contributing

Follow the repository documentation for product rules, architecture constraints, API conventions, security practices, and coding standards. Before changing the implementation, keep the documentation and ADRs in sync with the resulting technical decisions.
