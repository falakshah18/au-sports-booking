# syntax=docker/dockerfile:1
# --- builder: resolve and install locked dependencies with uv -----------------
FROM ghcr.io/astral-sh/uv:python3.13-bookworm-slim AS builder
ENV UV_COMPILE_BYTECODE=0 UV_LINK_MODE=copy
WORKDIR /app

# Dependency layer: only re-runs when pyproject.toml / uv.lock change.
COPY pyproject.toml uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev --no-install-project

# Project layer.
COPY README.md ./
COPY app ./app
COPY alembic ./alembic
COPY alembic.ini ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked --no-dev

# --- runtime ------------------------------------------------------------------
FROM python:3.13-slim-bookworm AS runtime
ENV PATH=/app/.venv/bin:$PATH \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Kolkata
# Two glibc malloc arenas, not 8 per CPU: repeated photo uploads held 369 MiB, 275 MiB with 2.
ENV MALLOC_ARENA_MAX=2
WORKDIR /app

# Debian security fixes published since the base image was built, and no system pip: the app runs
# from /app/.venv, so pip and the packages it vendors would only be attack surface (Trivy, #108).
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade --with-new-pkgs -y \
    && rm -rf /var/lib/apt/lists/* \
    && python -m pip uninstall --yes --root-user-action=ignore pip

RUN groupadd --gid 10001 app \
    && useradd --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin app \
    && mkdir -p /data/id-cards \
    && chown app:app /data/id-cards \
    && chmod 700 /data/id-cards

COPY --from=builder --chown=app:app /app/.venv /app/.venv
COPY --chown=app:app app ./app
COPY --chown=app:app scripts ./scripts
COPY --chown=app:app alembic ./alembic
COPY --chown=app:app alembic.ini ./

# No entrypoint: migrations and the seed run in the one-shot `migrate` service
# (docker-compose.yml) as the owner role, before `api` and `worker` start.
USER app
EXPOSE 8000
# Safe by default (H-05, 25 Dec 2026): no --forwarded-allow-ips, so Uvicorn trusts proxy headers
# only from $FORWARDED_ALLOW_IPS, else loopback. Anyone who runs this image directly therefore
# gets the real socket peer as the client, never an X-Forwarded-For a caller wrote. A deployment
# behind its own proxy names that proxy (Compose: docker-compose.yml's api command); Cloud Run
# sets its own command without --proxy-headers (deploy/gcp/deploy.sh).
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers", "--no-access-log"]
