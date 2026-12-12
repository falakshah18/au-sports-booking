#!/bin/sh
# Create the application database roles on first initialisation (issue #4).
# Only runs when the pgdata volume is empty; `docker compose down -v` re-runs it.
# Issue #11 replaces this with least-privilege roles and a one-shot migrate service.
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE ${DB_OWNER_USER} LOGIN PASSWORD '${DB_OWNER_PASSWORD}';
CREATE ROLE ${DB_APP_USER} LOGIN PASSWORD '${DB_APP_PASSWORD}';
GRANT ALL PRIVILEGES ON DATABASE ${POSTGRES_DB} TO ${DB_OWNER_USER};
GRANT ALL ON SCHEMA public TO ${DB_OWNER_USER};
GRANT USAGE ON SCHEMA public TO ${DB_APP_USER};
SQL

echo "init: created roles ${DB_OWNER_USER} and ${DB_APP_USER}"
