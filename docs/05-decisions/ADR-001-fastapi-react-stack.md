# ADR-001: Adopt FastAPI + PostgreSQL + React Stack
- **Status:** Accepted (revised 2026-12-11 with exact versions and libraries). **Infra amended 2026-12-17 ([ADR-013](./ADR-013-firebase-hosting-cloud-run.md)):** production runs on Firebase Hosting + Cloud Run + Cloud SQL, not on an AU VM; Docker Compose and nginx stay for development, CI and e2e.
- **Context:** Need fast mobile-friendly BookMyShow-style slot grid, PostgreSQL row locking, alignment with the backend developer's core Python expertise, and a setup that is cheap to run on AU's own VM.
- **Decision:**
  - **Backend:** Python 3.13, FastAPI + Uvicorn, SQLAlchemy 2.x async (`asyncpg`), Alembic, Pydantic v2, managed with `uv`.
  - **Database:** PostgreSQL 16.
  - **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4, TanStack Query, React Router, Recharts, managed with `pnpm`.
  - **Infra:** Docker Compose (Nginx, API, worker, PostgreSQL) on AU's VM.
  - **Testing & CI:** `pytest`, Vitest, Playwright, GitHub Actions.
- **Consequences:** Entirely free/open-source; one VM is enough; no Redis/Celery (PostgreSQL also backs the email queue and jobs — ADR-005).
