# AU Sports Booking

A zero-friction, same-day sports facility booking platform for Ahmedabad University students. It replaces manual registration desks and paper registers with real-time court availability and fair-usage limits.

## Overview

Students sign in with their `@ahduni.edu.in` Google account, complete a one-time ID verification, and book available sports facilities. Administrators verify users, manage venues and sports, block slots, cancel or preempt bookings, and review utilization.

## Core Features

- Google OAuth restricted to Ahmedabad University accounts
- One-time manual student verification with front and back AU ID card uploads
- Real-time, BookMyShow-style availability grid
- Same-day booking with configurable advance-window and operating hours
- Configurable daily quota per sport or court
- PostgreSQL row locking to prevent double bookings
- Admin slot blocking with automatic booking preemption
- Optional student self-cancellation
- Mobile-friendly student and reception/admin experiences
- Monthly usage analytics and booking history

## Planned Architecture

- **Frontend:** React, TypeScript, and Vite
- **Backend:** Python 3.12, FastAPI, SQLAlchemy, Uvicorn, and Alembic
- **Database:** PostgreSQL 16
- **Proxy:** Nginx
- **Deployment:** Docker Compose
- **Time zone:** `Asia/Kolkata` (IST)

```text
Browser
  ├── Nginx ── React SPA
  └── /api ── Nginx ── FastAPI ── PostgreSQL
                                      │
                                      └── ID card storage / SMTP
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
- [First-Time Manual Verification](docs/05-decisions/ADR-002-first-time-manual-verification.md)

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
| Verification | One-time approval; no annual re-verification |

These values are intended to be configurable by administrators through system settings.

## Project Status

The repository currently contains the product, design, architecture, engineering, and decision documentation. Application source code and the Docker Compose setup are planned but not yet present in this repository.

## Contributing

Follow the repository documentation for product rules, architecture constraints, API conventions, security practices, and coding standards. Before changing the implementation, keep the documentation and ADRs in sync with the resulting technical decisions.
