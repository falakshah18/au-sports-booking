# ADR-001: Adopt FastAPI + PostgreSQL + React Stack
- **Status:** Accepted (revised 2026-12-11 with exact versions and libraries)
- **Context:** Need fast mobile-friendly BookMyShow-style slot grid, PostgreSQL row locking, alignment with the backend developer's core Python expertise, and a setup that is cheap to run on AU's own VM.
- **Decision:**
  - **Backend:** Python 3.13, FastAPI + Uvicorn, SQLAlchemy 2.x async (`asyncpg`), Alembic, Pydantic v2, managed with `uv`.
  - **Database:** PostgreSQL 16.
  - **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS v4, TanStack Query, React Router, Recharts, managed with `pnpm`.
  - **Infra:** Docker Compose (Nginx, API, worker, PostgreSQL) on AU's VM.
  - **Testing & CI:** `pytest`, Vitest, Playwright, GitHub Actions.
- **Consequences:** Entirely free/open-source; one VM is enough; no Redis/Celery (PostgreSQL also backs the email queue and jobs — ADR-005).
