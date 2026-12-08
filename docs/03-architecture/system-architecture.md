# System Architecture

## High-Level Flow
- **Nginx Reverse Proxy:** Serves compiled React SPA (`dist/`) on `/` and proxies `/api/*` to Uvicorn.
- **FastAPI Backend (Python 3.12 + Uvicorn):** Stateless REST API enforcing `@ahduni.edu.in` OAuth, IST business rules, and RBAC.
- **PostgreSQL 16:** Stores users, sports, venues, bookings, and admin blocks with `SELECT FOR UPDATE` pessimistic locking.
- **SMTP Service:** Sends automated preemption emails when admin blocks cancel existing student bookings.

## Architecture Diagrams
- [Entity-Relationship Diagram](./assets/er-diagram.svg)
- [Sequence Diagram](./assets/sequence-diagram.svg)
- [Class & Service Diagram](./assets/class-diagram.svg)
