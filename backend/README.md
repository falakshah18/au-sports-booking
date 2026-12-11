# AU Sports Booking — Backend

FastAPI + SQLAlchemy 2 (async, `asyncpg`) + Alembic backend for the Ahmedabad University Sports Booking system.

## Prerequisites

- Install [`uv`](https://docs.astral.sh/uv/getting-started/installation/)
- Install Python 3.13 via `uv`:

```bash
uv python install 3.13
```

## Common Commands

Run all commands from `backend/`:

```bash
# Install / sync dependencies from uv.lock
uv sync

# Start the development API server (routes live under /api/v1)
uv run uvicorn app.main:app --reload --port 8000 --no-access-log

# Run tests
uv run pytest

# Lint & format checks
uv run ruff check .
uv run ruff format .

# Strict static type checking
uv run mypy

# Run Alembic database migrations (requires MIGRATION_DATABASE_URL or DATABASE_URL)
uv run alembic upgrade head
```

## Worker & Seed Entrypoints

```bash
uv run python -m app.worker
uv run python -m app.seed
```
