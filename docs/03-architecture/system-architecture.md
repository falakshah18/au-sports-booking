# System Architecture

## High-Level Flow
- **Docker Compose:** Orchestrates `nginx` (React SPA), `api` (FastAPI + Uvicorn), and `db` (PostgreSQL 16) with one-command startup, `depends_on: db: condition: service_healthy` (`pg_isready`) so migrations never race DB startup, and `json-file` log rotation (`max-size: "10m"`, `max-file: "3"`) on all services.
- **Nginx Reverse Proxy & HTTPS:** Serves compiled React SPA (`dist/`) on `/` and proxies `/api/*` to Uvicorn with `client_max_body_size 15M;` (required for `2 x 5 MB` ID card uploads) and `limit_req` rate limiting on API/upload endpoints. Production deployments terminate HTTPS (Nginx + Let's Encrypt, Caddy, or Cloudflare) as required by Google OAuth and `COOKIE_SECURE=true`.
- **FastAPI Backend (Python 3.12 + Uvicorn + Alembic):** Stateless REST API enforcing `@ahduni.edu.in` OAuth, IST business rules from `system_settings`, and RBAC, with `ID_CARD_STORAGE_DIR` mounted on a persistent Docker volume so uploaded ID cards survive container rebuilds. The API container entrypoint runs `alembic upgrade head && python -m app.seed` idempotently before starting Uvicorn.
- **PostgreSQL 16 & Backups:** Stores settings, users, sports, venues, bookings, and admin blocks with `SELECT FOR UPDATE` pessimistic locking and `btree_gist` exclusion constraints. Scheduled `pg_dump` backups (cron/volume snapshot) alongside `ID_CARD_STORAGE_DIR` volume backups protect student records and booking history.
- **SMTP Service (Non-Blocking):** Sends automated preemption emails via FastAPI `BackgroundTasks` with safe error logging when admin blocks cancel existing student bookings.

## Architecture Diagrams
- [Entity-Relationship Diagram](./assets/er-diagram.svg)
- [Sequence Diagram](./assets/sequence-diagram.svg)
- [Class & Service Diagram](./assets/class-diagram.svg)
