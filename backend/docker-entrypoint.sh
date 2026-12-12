#!/bin/sh
# Start-up flow: migrate, seed (both idempotent), then run the container command.
# Issue #11 replaces this with a separate one-shot `migrate` service.
set -e

alembic upgrade head
python -m app.seed

exec "$@"
